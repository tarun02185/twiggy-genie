"use client";

import { Ban, Clock, Flame, Leaf, MapPin, TriangleAlert, Wallet } from "lucide-react";
import type { ComponentType } from "react";
import { cn } from "cn";
import type { ConversationDetail } from "../../contracts/chat";
import type { Allergen, City, Diet } from "../../contracts/identity";
import { rupees } from "../../lib/format";
import { useMediaQuery } from "../../lib/use-media-query";

export type WorkspaceProfile = { city: City; diet: Diet; allergens: Allergen[]; budget: number | null };
type Origin = "profile" | "this chat" | "raised in chat" | "preference" | "allergy to confirm";
type Chip = { label: string; origin: Origin; icon: ComponentType<{ className?: string }> };

const dietNames: Record<Diet, string> = { jain: "Jain", veg: "Veg", eggetarian: "Eggetarian", nonveg: "Non-veg" };
const allergenNames: Record<Allergen, string> = { peanut: "peanuts", tree_nut: "tree nuts", dairy: "dairy", egg: "egg", gluten: "gluten", soy: "soy", shellfish: "shellfish" };
const order: Diet[] = ["jain", "veg", "eggetarian", "nonveg"];

function chipsFor(profile: WorkspaceProfile, detail: ConversationDetail | null): Chip[] {
  const hard = detail?.state.hard ?? {};
  const chips: Chip[] = [];
  if (profile.diet !== "nonveg") chips.push({ label: dietNames[profile.diet], origin: "profile", icon: Leaf });
  if (hard.diet && order.indexOf(hard.diet) < order.indexOf(profile.diet)) chips.push({ label: dietNames[hard.diet], origin: "this chat", icon: Leaf });
  for (const allergen of profile.allergens) chips.push({ label: "No " + allergenNames[allergen], origin: "profile", icon: Ban });
  for (const allergen of hard.avoid ?? []) if (!profile.allergens.includes(allergen)) chips.push({ label: "No " + allergenNames[allergen], origin: "this chat", icon: Ban });
  if (profile.budget !== null) chips.push({ label: rupees.format(profile.budget) + " budget", origin: "profile", icon: Wallet });
  if (hard.max_total !== undefined) chips.push({ label: "Up to " + rupees.format(hard.max_total), origin: detail?.state.budgetOrigin === "revision" ? "raised in chat" : "this chat", icon: Wallet });
  if (hard.max_price !== undefined) chips.push({ label: "Up to " + rupees.format(hard.max_price) + " a dish", origin: "this chat", icon: Wallet });
  if (hard.max_eta !== undefined) chips.push({ label: "≤ " + hard.max_eta + " min", origin: "this chat", icon: Clock });
  if (detail?.state.soft.spice) chips.push({ label: detail.state.soft.spice === "hot" ? "Prefers spicy" : "Prefers mild", origin: "preference", icon: Flame });
  return chips;
}

const tone: Record<Origin, string> = {
  profile: "border-input bg-card",
  "this chat": "border-tomato-ink/45 bg-blush",
  "raised in chat": "border-tomato-ink/45 bg-blush",
  preference: "border-dashed border-input bg-card",
  "allergy to confirm": "border-warning/60 bg-warning-surface text-warning",
};
const iconTone = (chip: Chip) => chip.icon === Ban ? "text-danger" : chip.icon === Leaf ? "text-success" : "";

/**
 * Active restrictions near the top of the conversation. Saved profile limits read plainly;
 * chat limits and preferences carry their origin in words. An unresolved allergy is always
 * shown, first on phones, where the chips form one row that scrolls sideways (and takes focus,
 * so it can be scrolled from the keyboard).
 */
export function ConstraintChips({ profile, detail, className }: { profile: WorkspaceProfile; detail: ConversationDetail | null; className?: string }) {
  const wraps = useMediaQuery("(min-width: 768px) and (min-height: 501px)", true);
  const chips = chipsFor(profile, detail);
  const caution = detail?.state.caution;
  return (
    <div className={cn("flex min-w-0 items-center gap-x-3 gap-y-2 md:flex-wrap", className)}>
      <p className="inline-flex min-h-9 shrink-0 items-center gap-1.5 text-[15px] font-semibold sm:text-base">
        <MapPin aria-hidden="true" className="size-5" />{profile.city}
      </p>
      {(chips.length > 0 || caution) && <span aria-hidden="true" className="h-6 w-px shrink-0 bg-border" />}
      {(chips.length > 0 || caution) && (
        <ul aria-label="Active restrictions and preferences" tabIndex={wraps ? undefined : 0}
          className="scrollbar-none -my-1 flex min-w-0 items-center gap-2 py-1 max-md:-mr-4 max-md:overflow-x-auto max-md:pr-4 md:flex-wrap">
          {chips.map((chip) => {
            const Icon = chip.icon;
            return (
              <li key={chip.label + chip.origin}
                className={cn("inline-flex min-h-9 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-xl border px-3 text-sm", tone[chip.origin])}>
                <Icon aria-hidden="true" className={cn("size-4 shrink-0", iconTone(chip))} />
                <span className="font-semibold">{chip.label}</span>{" "}
                {chip.origin === "profile" ? <span className="sr-only">· saved in profile</span> : <span className="text-muted-foreground">· {chip.origin}</span>}
              </li>
            );
          })}
          {/* An allergy mentioned but not yet confirmed: shown so the customer can see it is being handled. */}
          {caution && (
            <li className={cn("inline-flex min-h-9 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-xl border px-3 text-sm max-md:order-first", tone["allergy to confirm"])}>
              <TriangleAlert aria-hidden="true" className="size-4 shrink-0" />
              <span className="font-semibold">Leaving out {caution.avoid.map((allergen) => allergenNames[allergen]).join(" and ")}</span>{" "}
              <span>· allergy to confirm</span>
            </li>
          )}
        </ul>
      )}
    </div>
  );
}
