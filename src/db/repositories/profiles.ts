import { and, eq, gt, sql } from "drizzle-orm";
import { haversineKm } from "../../commerce/distance";
import { invalidatePreviews } from "../../commerce/preview-state";
import type { BrowserProfile, ProfileInput } from "../../contracts/identity";
import type { BrowserPrincipal } from "../../server/auth";
import type { Database } from "../client";
import { carts, profiles, restaurants, session, user } from "../schema";

function profileScope(principal: BrowserPrincipal) {
  return and(eq(profiles.authUserId, principal.authUserId), eq(profiles.kind, "web"));
}

function toBrowserProfile(row: typeof profiles.$inferSelect): BrowserProfile {
  if (!row.address) throw new Error("Expected an address on a web profile.");
  return {
    city: row.city,
    address: row.address,
    diet: row.diet,
    allergens: row.allergens,
    budget: row.budgetPaise === null ? null : row.budgetPaise / 100,
    lat: row.lat,
    lng: row.lng,
    revision: row.revision,
  };
}

export async function readProfile(db: Database, principal: BrowserPrincipal): Promise<BrowserProfile | null> {
  const [profile] = await db.select().from(profiles).where(profileScope(principal));
  return profile ? toBrowserProfile(profile) : null;
}

export async function saveProfile(db: Database, principal: BrowserPrincipal, input: ProfileInput) {
  const coordinates = { lat: input.lat ?? null, lng: input.lng ?? null };
  if (coordinates.lat !== null && coordinates.lng !== null) {
    const [centre] = await db.select({
      lat: sql<number | null>`avg(${restaurants.lat})::double precision`,
      lng: sql<number | null>`avg(${restaurants.lng})::double precision`,
    }).from(restaurants).where(eq(restaurants.city, input.city));
    if (centre.lat === null || centre.lng === null) return { status: "catalogue_unavailable" } as const;
    if (haversineKm({ lat: coordinates.lat, lng: coordinates.lng }, { lat: centre.lat, lng: centre.lng }) > 50) {
      return { status: "outside_city" } as const;
    }
  }

  const values = {
    ...coordinates,
    city: input.city,
    address: input.address,
    diet: input.diet,
    allergens: input.allergens,
    budgetPaise: input.budget == null ? null : input.budget * 100,
  };

  return db.transaction(async (transaction) => {
    // The auth row serializes first-time profile writes before there is a profile to lock.
    const [owner] = await transaction.select({ id: user.id }).from(user)
      .where(eq(user.id, principal.authUserId)).for("update");
    if (!owner) return { status: "unauthorized" } as const;

    const [existing] = await transaction.select().from(profiles)
      .where(profileScope(principal)).for("update");
    const [liveSession] = await transaction.select({ id: session.id }).from(session).where(and(
      eq(session.id, principal.sessionId),
      eq(session.userId, owner.id),
      gt(session.expiresAt, sql`clock_timestamp()`),
    )).for("share");
    if (!liveSession) return { status: "unauthorized" } as const;
    if (input.revision !== existing?.revision) {
      return { status: "stale" } as const;
    }

    const [saved] = existing
      ? await transaction.update(profiles).set({
          ...values,
          revision: existing.revision + 1,
          updatedAt: sql`clock_timestamp()`,
        }).where(and(profileScope(principal), eq(profiles.id, existing.id))).returning()
      : await transaction.insert(profiles).values({
          ...values,
          authUserId: owner.id,
          kind: "web",
        }).returning();

    await transaction.insert(carts).values({ ownerId: saved.id }).onConflictDoNothing();
    if (existing) await invalidatePreviews(transaction, saved.id);
    return { status: "saved", profile: toBrowserProfile(saved) } as const;
  });
}
