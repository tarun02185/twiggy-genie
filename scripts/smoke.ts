import { parseArgs } from "node:util";
import { strict as assert } from "node:assert";
import { openDiscoveryClient } from "../src/mcp/client";

async function smoke() {
  const { values } = parseArgs({ options: { phase: { type: "string" }, "base-url": { type: "string" } } });
  const supplied = values["base-url"] ?? process.env.BASE_URL;
  const base = supplied ? URL.parse(supplied) : null;
  const loopback = base && ["localhost", "127.0.0.1", "[::1]"].includes(base.hostname);
  if (!["discovery", "checkout"].includes(values.phase ?? "") || !base || (supplied !== base.origin && supplied !== `${base.origin}/`) || !(base.protocol === "https:" || (loopback && base.protocol === "http:"))) {
    throw new Error("Use --phase discovery or --phase checkout with the application origin in --base-url.");
  }
  const endpoint = new URL("/mcp", base);
  for (const mode of ["legacy", "auto"] as const) {
    const issued: Response = await fetch(new URL("/api/eval/token", base), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ city: "Bengaluru", diet: "veg", allergens: ["peanuts"], budget: 700 }),
      redirect: "error",
      signal: AbortSignal.timeout(25_000),
    });
    assert.equal(issued.status, 200, "The evaluation endpoint must issue a token.");
    const payload = await issued.json() as { token?: unknown };
    assert.equal(typeof payload.token, "string");
    const client = await openDiscoveryClient(endpoint, payload.token as string, { mode, timeoutMs: 25_000 });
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
      if (values.phase === "checkout") await checkout(client);
    } finally {
      await client.close();
    }
  }
  const unauthorized = await fetch(endpoint, { redirect: "error" });
  assert.equal(unauthorized.status, 401);
  assert.match(unauthorized.headers.get("www-authenticate") ?? "", /^Bearer/);
  console.log("Verified the unauthenticated bearer challenge.");
}

async function checkout(client: Awaited<ReturnType<typeof openDiscoveryClient>>) {
  const menu = await client.call("get_menu", { restaurant_id: "R085", filters: { query: "Mysore Masala Dosa" } });
  assert(menu.data?.dishes.some((dish) => dish.dish_id === "D2114"));
  const added = await client.call("add_to_cart", { dish_id: "D2114", expected_version: 0, request_id: crypto.randomUUID() });
  assert.equal(added.data?.total, 272);
  const updated = await client.call("update_cart_item", { dish_id: "D2114", quantity: 2, expected_version: 1 });
  assert.equal(updated.data?.total, 544);
  const swapped = await client.call("swap_cart_item", { dish_id: "D2114", replacement_id: "D2101", expected_version: 2 });
  assert.equal(swapped.data?.items[0]?.dish_id, "D2101");
  const preview = await client.call("preview_order", { expected_version: 3 });
  assert(preview.data && preview.data.mode === "eval" && preview.data.approvals_required === 1);
  const missing = await client.call("place_order", { confirmation_id: crypto.randomUUID() });
  assert.equal(missing.error?.code, "CONFIRMATION_INVALID");
  // The scripted evaluator explicitly approves the returned total and exact items.
  assert.equal(preview.data.cart.total, 544);
  assert.equal(preview.data.cart.items[0].quantity, 2);
  const input = { confirmation_id: preview.data.confirmation_id };
  const placed = await client.call("place_order", input);
  assert(placed.data && "order" in placed.data);
  const order_id = placed.data.order.order_id;
  const track = await client.call("track_order", { order_id });
  assert(track.data?.cancellable);
  const cancelled = await client.call("cancel_order", { order_id });
  assert.equal(cancelled.data?.status, "CANCELLED");
  const replay = await client.call("place_order", input);
  assert.equal(replay.error?.code, "ALREADY_PLACED");
  const secondCart = await client.call("add_to_cart", { dish_id: "D2114", expected_version: 4 });
  assert(secondCart.data);
  const empty = await client.call("remove_from_cart", { dish_id: "D2114", expected_version: secondCart.data.version });
  assert.equal(empty.data?.total, 0);
  console.log(`${client.era}: verified add, quantity, swap, preview, placement, tracking, cancellation, replay and removal.`);
}

smoke().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : "Discovery smoke test failed.");
  process.exitCode = 1;
});
