"use client";

import { ArrowRight, Check, ChevronDown, Drumstick, Egg, Flower2, House, Leaf, MapPin } from "lucide-react";
import { useState, type FormEvent, type ReactNode } from "react";
import { allergens, cities, diets, profileInput, type Allergen, type BrowserProfile } from "../../contracts/identity";
import { Button } from "../ui/button";
import { Input } from "../ui/input";

const dietLabels = { veg: "Vegetarian", jain: "Jain", eggetarian: "Eggetarian", nonveg: "Non-veg" };
const dietIcons = { veg: Leaf, jain: Flower2, eggetarian: Egg, nonveg: Drumstick };

/** A selectable tile or chip: the real input covers it invisibly, so labels, clicks and keys all work. */
function Choice({ type, name, checked, onChange, children, tile = false }: {
  type: "radio" | "checkbox"; name?: string; checked: boolean; onChange: (checked: boolean) => void; children: ReactNode; tile?: boolean;
}) {
  return (
    <label className={"relative flex cursor-pointer items-center gap-2.5 border bg-card font-medium text-foreground transition-colors select-none "
      + "has-[:focus-visible]:ring-3 has-[:focus-visible]:ring-ring/35 has-[:disabled]:cursor-not-allowed has-[:disabled]:opacity-60 hover:border-primary/70 "
      + (checked ? "border-tomato-ink bg-peach " : "border-input ")
      + (tile ? "min-h-14 rounded-xl px-2 text-[15px] max-sm:gap-1 sm:px-4 sm:text-base" : "min-h-11 rounded-xl px-4 text-[15px]")}>
      <input type={type} name={name} checked={checked} required={type === "radio"} onChange={(event) => onChange(event.target.checked)}
        className="absolute inset-0 size-full cursor-pointer appearance-none rounded-xl opacity-0" />
      {children}
      {checked && <Check aria-hidden="true" className={"ml-auto size-5 text-tomato-ink" + (tile ? "" : " -order-1 ml-0")} />}
    </label>
  );
}
const allergenLabels: Record<Allergen, string> = {
  peanut: "Peanuts", tree_nut: "Tree nuts", dairy: "Dairy", egg: "Eggs",
  gluten: "Gluten", soy: "Soy", shellfish: "Shellfish",
};

function makeDraft(profile: BrowserProfile | null) {
  return {
    city: profile?.city ?? "",
    address: profile?.address ?? "",
    diet: profile?.diet ?? "",
    restrictions: profile?.allergens ?? null,
    budget: profile?.budget?.toString() ?? "",
    lat: profile?.lat?.toString() ?? "",
    lng: profile?.lng?.toString() ?? "",
    revision: profile?.revision,
  };
}

type Draft = ReturnType<typeof makeDraft>;

export function ProfileForm({ initial, next }: { initial: BrowserProfile | null; next: string | null }) {
  const [baseline, setBaseline] = useState(() => makeDraft(initial));
  const [draft, setDraft] = useState(baseline);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ type: "saved" | "error" | "stale"; text: string } | null>(null);
  const dirty = JSON.stringify(draft) !== JSON.stringify(baseline);
  const input = profileInput.safeParse({
    city: draft.city,
    address: draft.address,
    diet: draft.diet,
    allergens: draft.restrictions,
    budget: draft.budget === "" ? null : Number(draft.budget),
    lat: draft.lat === "" ? null : Number(draft.lat),
    lng: draft.lng === "" ? null : Number(draft.lng),
    revision: draft.revision,
  });

  function change<K extends keyof Draft>(key: K, value: Draft[K]) {
    setDraft((previous) => ({ ...previous, [key]: value }));
    setMessage((previous) => previous?.type === "stale" ? previous : null);
  }

  function toggleAllergen(value: Allergen, checked: boolean) {
    const selected = draft.restrictions ?? [];
    const updated = checked ? [...selected, value] : selected.filter((entry) => entry !== value);
    change("restrictions", updated.length ? updated : null);
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || !input.success || !dirty || message?.type === "stale") return;
    setBusy(true);
    setMessage(null);
    try {
      const response = await fetch("/api/profile", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(input.data),
      });
      const result = await response.json();
      if (!response.ok) {
        setMessage({
          type: response.status === 409 ? "stale" : "error",
          text: result.error?.message ?? "Could not save your profile.",
        });
        return;
      }
      if (!initial) {
        window.location.replace(next ?? "/genie");
        return;
      }
      const saved = makeDraft(result);
      setBaseline(saved);
      setDraft(saved);
      setMessage({ type: "saved", text: "Profile saved." });
    } catch {
      setMessage({ type: "error", text: "Could not reach Twiggy Genie. Try again." });
    } finally {
      setBusy(false);
    }
  }

  const label = "mb-1.5 block text-base font-semibold";
  const coordinatesHint = Boolean(draft.lat) !== Boolean(draft.lng)
    ? "Enter both coordinates or leave both blank."
    : "Otherwise, ETA uses a city estimate.";
  return (
    <form className="mt-6 space-y-7" onSubmit={submit}>
      <fieldset disabled={busy} className="space-y-4">
        <legend className="sr-only">Delivery information</legend>
        <div>
          <label className={label} htmlFor="profile-city">City</label>
          <div className="relative">
            <MapPin aria-hidden="true" className="pointer-events-none absolute top-1/2 left-4 size-5 -translate-y-1/2 text-foreground" />
            <select
              className="h-12 w-full appearance-none rounded-xl border border-input bg-card pr-11 pl-12 text-base hover:border-primary/70 focus-visible:ring-3 focus-visible:ring-ring/20 disabled:opacity-60"
              id="profile-city"
              required
              value={draft.city}
              onChange={(event) => {
                const city = event.target.value as Draft["city"];
                setDraft((previous) => ({ ...previous, city, lat: "", lng: "" }));
                setMessage((previous) => previous?.type === "stale" ? previous : null);
              }}
            >
              <option value="">Select a city</option>
              {cities.map((city) => <option key={city}>{city}</option>)}
            </select>
            <ChevronDown aria-hidden="true" className="pointer-events-none absolute top-1/2 right-4 size-5 -translate-y-1/2" />
          </div>
        </div>
        <div>
          <label className={label} htmlFor="profile-address">Street address</label>
          <div className="relative">
            <House aria-hidden="true" className="pointer-events-none absolute top-1/2 left-4 size-5 -translate-y-1/2" />
            <Input className="pl-12" id="profile-address" autoComplete="street-address" maxLength={240} required value={draft.address} onChange={(event) => change("address", event.target.value)} />
          </div>
        </div>
        <div>
          <details className="group rounded-xl border border-input bg-card open:pb-4" open={Boolean(draft.lat || draft.lng) || undefined}>
            <summary aria-describedby="coordinates-hint" className="flex min-h-12 cursor-pointer list-none items-center gap-3 rounded-xl px-4 text-[15px] font-medium [&::-webkit-details-marker]:hidden">
              <MapPin aria-hidden="true" className="size-5" />Add coordinates (optional)
              <ChevronDown aria-hidden="true" className="ml-auto size-5 transition-transform group-open:rotate-180" />
            </summary>
            <div className="grid gap-3 px-4 sm:grid-cols-2">
              <label className="text-sm font-semibold">
                Latitude
                <Input className="mt-1" type="number" min="-90" max="90" step="any" value={draft.lat} onChange={(event) => change("lat", event.target.value)} />
              </label>
              <label className="text-sm font-semibold">
                Longitude
                <Input className="mt-1" type="number" min="-180" max="180" step="any" value={draft.lng} onChange={(event) => change("lng", event.target.value)} />
              </label>
            </div>
          </details>
          <p id="coordinates-hint" className={"mt-1.5 text-sm " + (Boolean(draft.lat) !== Boolean(draft.lng) ? "font-semibold text-danger" : "text-muted-foreground")}>{coordinatesHint}</p>
        </div>
      </fieldset>

      <fieldset disabled={busy}>
        <legend className="mb-2 text-base font-semibold">Diet</legend>
        <div className="grid grid-cols-2 gap-3">
          {diets.map((diet) => {
            const Icon = dietIcons[diet];
            return (
              <Choice key={diet} tile type="radio" name="diet" checked={draft.diet === diet} onChange={() => change("diet", diet)}>
                <Icon aria-hidden="true" className="size-5 shrink-0 text-success" />
                {dietLabels[diet]}
              </Choice>
            );
          })}
        </div>
      </fieldset>

      <fieldset disabled={busy}>
        <legend className="mb-2 text-base font-semibold">Allergens to avoid</legend>
        <div className="flex flex-wrap gap-2">
          {allergens.map((allergen) => (
            <Choice key={allergen} type="checkbox" checked={draft.restrictions?.includes(allergen) ?? false} onChange={(checked) => toggleAllergen(allergen, checked)}>
              {allergenLabels[allergen]}
            </Choice>
          ))}
          <Choice type="checkbox" checked={draft.restrictions?.length === 0} onChange={(checked) => change("restrictions", checked ? [] : null)}>
            None
          </Choice>
        </div>
        <p className="mt-1.5 text-sm text-muted-foreground">Choose every allergen you avoid, or None.</p>
      </fieldset>

      <div>
        <label className={label} htmlFor="profile-budget">Default budget per order <span className="font-normal text-muted-foreground">(optional)</span></label>
        <div className="relative">
          <span aria-hidden="true" className="pointer-events-none absolute top-1/2 left-4 -translate-y-1/2 text-base font-semibold">₹</span>
          <Input className="pl-9 tabular-nums" id="profile-budget" type="number" inputMode="numeric" min="0" max="10000000" step="1" disabled={busy} value={draft.budget} onChange={(event) => change("budget", event.target.value)} />
        </div>
        <p className="mt-1.5 text-sm text-muted-foreground">Leave blank for no saved limit. 0 is a real limit.</p>
      </div>
      <div className="space-y-3">
        {message && (
          <p role={message.type === "saved" ? "status" : "alert"} className={"rounded-xl px-4 py-3 text-sm " + (message.type === "saved" ? "bg-success-surface text-success" : "bg-danger-surface text-danger")}>
            {message.text}
          </p>
        )}
        <div className="flex flex-wrap items-center gap-3">
          <Button className={initial ? "min-w-40" : "w-full"} size="lg" type="submit" disabled={busy || !dirty || !input.success || message?.type === "stale"}>
            {busy ? "Saving…" : initial ? "Save changes" : <>Save and continue<ArrowRight aria-hidden="true" /></>}
          </Button>
          {initial && message?.type === "stale" && <Button size="lg" type="button" variant="outline" onClick={() => window.location.reload()}>Reload profile</Button>}
          {initial && message?.type !== "stale" && (
            <Button size="lg" type="button" variant="outline" disabled={busy || !dirty} onClick={() => { setDraft(baseline); setMessage(null); }}>
              Reset
            </Button>
          )}
        </div>
      </div>
    </form>
  );
}
