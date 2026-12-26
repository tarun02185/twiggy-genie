import { describe, expect, it } from "vitest";
import type { Order } from "../../src/contracts/checkout";
import { advances } from "../../src/lib/order-stream";
import {
  eventId, expectedStatus, HEARTBEAT_MS, lastEventFor, nextCheck, streamOrder, type Snapshot,
} from "../../src/server/order-events";

const id = "0b5a4c2e-8f53-4c39-9a57-3d4b0c7f2a11";
const placed = Date.UTC(2026, 11, 25, 7, 30);
const at = (seconds: number) => placed + seconds * 1_000;
const snap = (status: Order["status"], cancellable = status === "PLACED" || status === "ACCEPTED"): Snapshot =>
  ({ order_id: id, status, cancellable, placed_at: new Date(placed).toISOString() });

/** A simulated server: the clock only moves when the stream sleeps, and each read follows the simulator. */
function simulate(startSeconds: number, options: { cancelAt?: number; failAt?: number; lastEventId?: string | null; abortAt?: number } = {}) {
  let now = at(startSeconds);
  const frames: string[] = [];
  const reads: number[] = [];
  const abort = new AbortController();
  const statusAt = (time: number): Snapshot => {
    if (options.cancelAt !== undefined && time >= at(options.cancelAt)) return snap("CANCELLED", false);
    return snap(expectedStatus(placed, time));
  };
  const run = streamOrder(statusAt(now), options.lastEventId ?? null, {
    now: () => now,
    sleep: async (ms) => {
      now += Math.max(0, ms);
      if (options.abortAt !== undefined && now >= at(options.abortAt)) abort.abort();
    },
    read: async () => {
      reads.push((now - placed) / 1_000);
      if (options.failAt !== undefined && now >= at(options.failAt)) throw new Error("offline");
      return statusAt(now);
    },
    send: (frame) => frames.push(frame),
    signal: abort.signal,
  });
  return { run, frames, reads, elapsed: () => (now - at(startSeconds)) / 1_000 };
}

const statuses = (frames: string[]) => frames.filter((frame) => frame.includes("event: status"))
  .map((frame) => JSON.parse(frame.split("data: ")[1]).status);

describe("P07.8 live tracking schedule", () => {
  it("follows the simulator at every exact boundary", () => {
    const table = [[0, "PLACED"], [14, "PLACED"], [15, "ACCEPTED"], [44, "ACCEPTED"], [45, "PREPARING"],
      [89, "PREPARING"], [90, "OUT_FOR_DELIVERY"], [149, "OUT_FOR_DELIVERY"], [150, "DELIVERED"]] as const;
    for (const [seconds, status] of table) expect(expectedStatus(placed, at(seconds))).toBe(status);
  });

  it("checks every five seconds while cancellable and only at the next transition afterwards", () => {
    expect(nextCheck(snap("PLACED"), at(0))).toBe(at(5));
    expect(nextCheck(snap("PLACED"), at(9))).toBe(at(14));
    // A boundary close to the five-second check replaces it, so one read covers both.
    expect(nextCheck(snap("PLACED"), at(10.5))).toBe(at(15.25));
    expect(nextCheck(snap("ACCEPTED"), at(41))).toBe(at(45.25));
    expect(nextCheck(snap("PREPARING"), at(46))).toBe(at(90.25));
    expect(nextCheck(snap("OUT_FOR_DELIVERY"), at(91))).toBe(at(150.25));
    expect(nextCheck(snap("DELIVERED"), at(151))).toBe(Infinity);
    expect(nextCheck(snap("CANCELLED", false), at(20))).toBe(Infinity);
    // A read that lands just before the server clock passes a boundary is retried a second later.
    expect(nextCheck(snap("PLACED"), at(15.4))).toBe(at(16.4));
  });

  it("accepts a Last-Event-ID only for the same order and a known status", () => {
    expect(lastEventFor(id, `${id}:ACCEPTED`)).toBe(`${id}:ACCEPTED`);
    expect(lastEventFor(id, `00000000-0000-4000-8000-000000000000:ACCEPTED`)).toBeNull();
    expect(lastEventFor(id, `${id}:SHIPPED`)).toBeNull();
    expect(lastEventFor(id, `${id}:ACCEPTED:x`)).toBeNull();
    expect(lastEventFor(id, null)).toBeNull();
  });
});

describe("P07.8 bounded tracking stream", () => {
  it("sends a snapshot, then changes only, and closes within 45 seconds", async () => {
    const first = simulate(0);
    await expect(first.run).resolves.toBe("window");
    // The 45-second boundary falls just after this first window; the reconnect picks it up.
    expect(statuses(first.frames)).toEqual(["PLACED", "ACCEPTED"]);
    const stream = simulate(1);
    await expect(stream.run).resolves.toBe("window");
    expect(statuses(stream.frames)).toEqual(["PLACED", "ACCEPTED", "PREPARING"]);
    expect(stream.elapsed()).toBeLessThanOrEqual(45);
    expect(stream.frames.filter((frame) => frame.startsWith("id: "))).toHaveLength(3);
    expect(stream.frames.at(-1)).toContain('"reason":"window"');
    // Five-second checks while cancellable, merged with the 15 s and 45 s boundaries.
    expect(stream.reads.length).toBeLessThanOrEqual(10);
    expect(new Set(stream.reads).size).toBe(stream.reads.length);
  });

  it("keeps the connection alive with heartbeats and reads only at transitions after preparation", async () => {
    const stream = simulate(106);
    await expect(stream.run).resolves.toBe("terminal");
    expect(statuses(stream.frames)).toEqual(["OUT_FOR_DELIVERY", "DELIVERED"]);
    expect(stream.reads).toEqual([150.25]);
    expect(stream.frames.filter((frame) => frame === ": heartbeat\n\n")).toHaveLength(Math.floor((150.25 - 106) / (HEARTBEAT_MS / 1_000)));
  });

  it("ends at once for a terminal order", async () => {
    const stream = simulate(160);
    await expect(stream.run).resolves.toBe("terminal");
    expect(statuses(stream.frames)).toEqual(["DELIVERED"]);
    expect(stream.reads).toEqual([]);
  });

  it("confirms rather than repeats a state the browser already holds", async () => {
    const stream = simulate(160, { lastEventId: `${id}:DELIVERED` });
    await expect(stream.run).resolves.toBe("terminal");
    expect(statuses(stream.frames)).toEqual([]);
    expect(stream.frames[0]).toMatch(/^event: verified\n/);
  });

  it("keeps the original cancellation check when a timer wakes one millisecond early", async () => {
    let now = at(19);
    const reads: number[] = [];
    const result = await streamOrder(snap("ACCEPTED"), null, {
      now: () => now,
      sleep: async (ms) => { now += now === at(19) ? ms - 1 : ms; },
      read: async () => { reads.push(now); return snap("CANCELLED"); },
      send: () => {},
      signal: new AbortController().signal,
    });
    expect(result).toBe("terminal");
    expect(reads).toEqual([at(24)]);
  });

  it("catches a cancellation made through another client within five seconds", async () => {
    const stream = simulate(16, { cancelAt: 20 });
    await expect(stream.run).resolves.toBe("terminal");
    expect(statuses(stream.frames)).toEqual(["ACCEPTED", "CANCELLED"]);
    const caught = stream.reads.find((seconds) => seconds >= 20)!;
    expect(caught - 20).toBeLessThanOrEqual(5);
  });

  it("settles a cancellation that races the 45-second boundary on whichever state the server committed", async () => {
    const won = simulate(41, { cancelAt: 44.9 });
    await expect(won.run).resolves.toBe("terminal");
    expect(statuses(won.frames)).toEqual(["ACCEPTED", "CANCELLED"]);
    const lost = simulate(41);
    await expect(lost.run).resolves.toBe("window");
    expect(statuses(lost.frames)).toEqual(["ACCEPTED", "PREPARING"]);
  });

  it("reports a failed check so the browser can back off and keep the last verified state", async () => {
    const stream = simulate(0, { failAt: 5 });
    await expect(stream.run).resolves.toBe("unavailable");
    expect(statuses(stream.frames)).toEqual(["PLACED"]);
  });

  it("stops without further reads when the browser disconnects", async () => {
    const stream = simulate(0, { abortAt: 6 });
    await expect(stream.run).resolves.toBe("closed");
    expect(stream.reads.length).toBeLessThanOrEqual(1);
  });

  it("never lets an older or repeated update undo the card", () => {
    expect(advances("PLACED", "ACCEPTED")).toBe(true);
    expect(advances("ACCEPTED", "ACCEPTED")).toBe(false);
    expect(advances("PREPARING", "ACCEPTED")).toBe(false);
    expect(advances("ACCEPTED", "CANCELLED")).toBe(true);
    expect(advances("CANCELLED", "PREPARING")).toBe(false);
    expect(advances("DELIVERED", "CANCELLED")).toBe(false);
    expect(eventId(snap("PREPARING"))).toBe(`${id}:PREPARING`);
  });
});
