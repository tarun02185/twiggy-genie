import { parseArgs } from "node:util";
import { strict as assert } from "node:assert";
import { openDiscoveryClient } from "../src/mcp/client";

async function smoke() {
  const { values } = parseArgs({ options: { phase: { type: "string" }, "base-url": { type: "string" } } });
  const supplied = values["base-url"] ?? process.env.BASE_URL;
  const base = supplied ? URL.parse(supplied) : null;
  const loopback = base && ["localhost", "127.0.0.1", "[::1]"].includes(base.hostname);
  if (values.phase !== "discovery" || !base || (supplied !== base.origin && supplied !== `${base.origin}/`) || !(base.protocol === "https:" || (loopback && base.protocol === "http:"))) {
    throw new Error("Use --phase discovery --base-url with the application origin.");
  }
  const endpoint = new URL("/mcp", base);
  for (const mode of ["legacy", "auto"] as const) {
    const issued: Response = await fetch(new URL("/api/eval/token", base), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ city: "Bengaluru", diet: "veg", allergens: ["peanuts"], budget: 500 }),
      redirect: "error",
      signal: AbortSignal.timeout(8_000),
    });
    assert.equal(issued.status, 200, "The evaluation endpoint must issue a token.");
    const payload = await issued.json() as { token?: unknown };
    assert.equal(typeof payload.token, "string");
    const client = await openDiscoveryClient(endpoint, payload.token as string, { mode });
    try {
      assert.equal(client.era, mode === "legacy" ? "legacy" : "modern");
      const menu = await client.call("get_menu", {
        restaurant_id: "R001", filters: { query: "Mysore Masala Dosa" }, limit: 25,
      });
      assert(menu.ok && menu.data?.dishes.some((dish) => dish.dish_id === "D0001" && dish.price === 343));
      const search = await client.call("search_restaurants", { filters: { query: "Sweet Corner 85" } });
      assert(search.ok && search.data?.matches.some((match) => match.restaurant.restaurant_id === "R085"));
      const cart = await client.call("view_cart", {});
      assert(cart.ok && cart.data?.version === 0 && cart.data.total === 0);
      console.log(`${client.era}: verified tool discovery, R001/D0001, R085 search, and empty cart.`);
    } finally {
      await client.close();
    }
  }
  const unauthorized = await fetch(endpoint, { redirect: "error" });
  assert.equal(unauthorized.status, 401);
  assert.match(unauthorized.headers.get("www-authenticate") ?? "", /^Bearer/);
  console.log("Verified the unauthenticated bearer challenge.");
}

smoke().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : "Discovery smoke test failed.");
  process.exitCode = 1;
});
