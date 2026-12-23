import { isDeepStrictEqual } from "node:util";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { z } from "zod";
import { discoveryTools } from "../contracts/discovery";
import { cartTools } from "../contracts/cart";
import { checkoutTools } from "../contracts/checkout";
import { orderTools } from "../contracts/orders";

const tools = { ...discoveryTools, ...cartTools, ...checkoutTools, ...orderTools };
export type ToolName = keyof typeof tools;
export type ToolInput<Name extends ToolName> = z.input<(typeof tools)[Name]["input"]>;
export type ToolOutput<Name extends ToolName> = z.output<(typeof tools)[Name]["output"]>;

function schemaBody(schema: object) {
  return Object.fromEntries(Object.entries(schema).filter(([key]) => key !== "$schema"));
}

// Tool discovery is verified against the checked-in contract once per process
// and endpoint. The server and this client ship in the same deployment, so a
// successful comparison holds until the process is replaced. Credentials and
// connections are never cached: each caller still opens its own session.
const verifiedEndpoints = new Map<string, number>();
const discoveryTtlMs = 10 * 60_000;

export function forgetVerifiedDiscovery() {
  verifiedEndpoints.clear();
}

export async function openDiscoveryClient(
  endpoint: URL,
  bearer: string,
  options: { mode?: "auto" | "legacy"; traceId?: string; signal?: AbortSignal; timeoutMs?: number; verifyDiscovery?: boolean } = {},
) {
  const headers: Record<string, string> = { Authorization: `Bearer ${bearer}` };
  if (options.traceId) headers["X-Twiggy-Trace"] = options.traceId;
  const transport = new StreamableHTTPClientTransport(endpoint, {
    requestInit: { headers, redirect: "error" },
    fetch: async (input, init) => {
      const url = input instanceof Request ? input.url : input.toString();
      if (url !== endpoint.href) throw new Error("Unexpected MCP destination.");
      const signal = options.signal && init?.signal ? AbortSignal.any([options.signal, init.signal]) : options.signal ?? init?.signal;
      return fetch(input, { ...init, signal, redirect: "error", cache: "no-store" });
    },
  });
  const client = new Client({ name: "twiggy-genie", version: "0.1.0" }, {
    versionNegotiation: { mode: options.mode ?? "auto", probe: { timeoutMs: options.timeoutMs ?? 5_000, maxRetries: 0 } },
  });
  try {
    await client.connect(transport);
    const verifiedAt = verifiedEndpoints.get(endpoint.href);
    if (options.verifyDiscovery !== true && verifiedAt !== undefined && Date.now() - verifiedAt < discoveryTtlMs) {
      return connected(client, options);
    }
    const discovery = await client.listTools(undefined, { timeout: options.timeoutMs ?? 5_000, signal: options.signal });
    for (const name of Object.keys(tools) as ToolName[]) {
      const advertised = discovery.tools.find((tool) => tool.name === name);
      const expectedInput = z.toJSONSchema(tools[name].input, { io: "input" });
      const expectedOutput = z.toJSONSchema(tools[name].output);
      if (
        !advertised?.outputSchema
        || !isDeepStrictEqual(schemaBody(advertised.inputSchema), schemaBody(expectedInput))
        || !isDeepStrictEqual(schemaBody(advertised.outputSchema), schemaBody(expectedOutput))
      ) {
        throw new Error("MCP discovery contract mismatch.");
      }
    }
    verifiedEndpoints.set(endpoint.href, Date.now());
  } catch (failure) {
    await client.close();
    throw failure;
  }
  return connected(client, options);
}

function connected(client: Client, options: { signal?: AbortSignal; timeoutMs?: number }) {
  async function detailed<Name extends ToolName>(name: Name, args: ToolInput<Name>) {
    const input = tools[name].input.parse(args);
    const result = await client.callTool({ name, arguments: input }, { timeout: options.timeoutMs ?? 7_000, signal: options.signal });
    // The top-level result metadata is returned separately and unvalidated; only a
    // trusted server-side adapter may read it, and it never reaches the model.
    const meta: unknown = result._meta;
    return { output: tools[name].output.parse(result.structuredContent) as ToolOutput<Name>, meta };
  }
  return {
    era: client.getProtocolEra(),
    async call<Name extends ToolName>(name: Name, args: ToolInput<Name>): Promise<ToolOutput<Name>> {
      return (await detailed(name, args)).output;
    },
    detailed,
    close: () => client.close(),
  };
}
