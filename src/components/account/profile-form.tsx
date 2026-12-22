"use client";

import { useState, type FormEvent } from "react";
import { allergens, cities, diets, profileInput, type Allergen, type BrowserProfile } from "../../contracts/identity";
import { Button } from "../ui/button";
import { Input } from "../ui/input";

const dietLabels = { veg: "Vegetarian", jain: "Jain", eggetarian: "Eggetarian", nonveg: "Non-vegetarian" };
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

  return (
    <form className="mt-5 space-y-5" onSubmit={submit}>
      <fieldset disabled={busy} className="space-y-4">
        <legend className="mb-2 font-semibold">Delivery information</legend>
        <div>
          <label className="mb-1 block text-sm font-semibold" htmlFor="profile-city">City</label>
          <select
            className="h-11 w-full rounded-lg border border-input bg-card px-3"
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
        </div>
        <div>
          <label className="mb-1 block text-sm font-semibold" htmlFor="profile-address">Street address</label>
          <Input className="h-11" id="profile-address" autoComplete="street-address" maxLength={240} required value={draft.address} onChange={(event) => change("address", event.target.value)} />
        </div>
        <details>
          <summary className="flex min-h-11 cursor-pointer items-center text-sm font-semibold">Optional coordinates</summary>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="text-sm font-semibold">
              Latitude
              <Input className="mt-1 h-11" type="number" min="-90" max="90" step="any" value={draft.lat} onChange={(event) => change("lat", event.target.value)} />
            </label>
            <label className="text-sm font-semibold">
              Longitude
              <Input className="mt-1 h-11" type="number" min="-180" max="180" step="any" value={draft.lng} onChange={(event) => change("lng", event.target.value)} />
            </label>
          </div>
        </details>
        <p className="text-sm text-muted-foreground">
          {Boolean(draft.lat) !== Boolean(draft.lng)
            ? "Enter both coordinates or leave both blank."
            : "Without coordinates, ETA uses a city estimate."}
        </p>
      </fieldset>

      <fieldset disabled={busy}>
        <legend className="font-semibold">Diet</legend>
        <div className="grid sm:grid-cols-2">
          {diets.map((diet) => (
            <label key={diet} className="flex min-h-11 items-center gap-2 text-sm">
              <input type="radio" name="diet" required checked={draft.diet === diet} onChange={() => change("diet", diet)} className="accent-primary" />
              {dietLabels[diet]}
            </label>
          ))}
        </div>
      </fieldset>

      <fieldset disabled={busy}>
        <legend className="font-semibold">Declared allergens</legend>
        <div className="grid sm:grid-cols-2">
          <label className="flex min-h-11 items-center gap-2 text-sm">
            <input type="checkbox" className="accent-primary" checked={draft.restrictions?.length === 0} onChange={(event) => change("restrictions", event.target.checked ? [] : null)} />
            None
          </label>
          {allergens.map((allergen) => (
            <label key={allergen} className="flex min-h-11 items-center gap-2 text-sm">
              <input type="checkbox" className="accent-primary" checked={draft.restrictions?.includes(allergen) ?? false} onChange={(event) => toggleAllergen(allergen, event.target.checked)} />
              {allergenLabels[allergen]}
            </label>
          ))}
        </div>
      </fieldset>

      <div>
        <label className="mb-1 block text-sm font-semibold" htmlFor="profile-budget">Default budget (₹, optional)</label>
        <Input className="h-11" id="profile-budget" type="number" min="0" max="10000000" step="1" disabled={busy} value={draft.budget} onChange={(event) => change("budget", event.target.value)} />
      </div>
      {message && (
        <p role={message.type === "saved" ? "status" : "alert"} className={message.type === "saved" ? "text-sm text-[#15633d]" : "text-sm text-destructive"}>
          {message.text}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-3">
        <Button className="h-11" type="submit" disabled={busy || !dirty || !input.success || message?.type === "stale"}>
          {busy ? "Saving…" : initial ? "Save changes" : "Save profile"}
        </Button>
        {initial && message?.type === "stale" && <Button className="h-11" type="button" variant="outline" onClick={() => window.location.reload()}>Reload profile</Button>}
        {initial && message?.type !== "stale" && (
          <Button className="h-11" type="button" variant="outline" disabled={busy || !dirty} onClick={() => { setDraft(baseline); setMessage(null); }}>
            Reset
          </Button>
        )}
      </div>
    </form>
  );
}
