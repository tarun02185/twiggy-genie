import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { once } from "node:events";

type Handler = (request: Request) => Response | Promise<Response>;

async function serve(incoming: IncomingMessage, outgoing: ServerResponse, origin: string, dispatch: Handler) {
  const headers = new Headers();
  for (const [key, value] of Object.entries(incoming.headers)) {
    if (Array.isArray(value)) for (const item of value) headers.append(key, item);
    else if (value !== undefined) headers.set(key, value);
  }
  const parts: Uint8Array[] = [];
  for await (const chunk of incoming) parts.push(chunk);
  const request = new Request(new URL(incoming.url ?? "/", origin), {
    method: incoming.method,
    headers,
    body: parts.length ? new Uint8Array(Buffer.concat(parts)) : undefined,
  });
  const response = await dispatch(request);
  outgoing.statusCode = response.status;
  for (const [key, value] of response.headers) {
    if (key !== "set-cookie") outgoing.setHeader(key, value);
  }
  if (response.headers.has("set-cookie")) outgoing.setHeader("set-cookie", response.headers.getSetCookie());
  outgoing.flushHeaders();
  if (response.body) {
    const reader = response.body.getReader();
    try {
      for (;;) {
        const chunk = await reader.read();
        if (chunk.done) break;
        if (!outgoing.write(chunk.value)) await once(outgoing, "drain");
      }
    } finally {
      reader.releaseLock();
    }
  }
  outgoing.end();
}

export async function startContractServer(dispatch: Handler) {
  let origin = "";
  const server = createServer((incoming, outgoing) => {
    void serve(incoming, outgoing, origin, dispatch).catch(() => {
      if (outgoing.headersSent) outgoing.destroy();
      else outgoing.writeHead(500).end();
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    origin,
    close: () => new Promise<void>((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
      server.closeAllConnections();
    }),
  };
}
