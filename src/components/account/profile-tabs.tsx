"use client";

import { Tabs } from "radix-ui";
import type { BrowserProfile } from "../../contracts/identity";
import { PersonalTokens } from "./personal-tokens";
import { ProfileForm } from "./profile-form";

const trigger = "inline-flex min-h-12 flex-1 items-center justify-center rounded-[10px] px-4 text-base font-semibold text-foreground transition-colors "
  + "hover:bg-stone data-[state=active]:bg-primary data-[state=active]:text-primary-foreground focus-visible:ring-3 focus-visible:ring-ring/35";

/**
 * Preferences and Connections as sibling tabs. Both panels stay mounted so a one-time token
 * reveal or unsaved preference edits survive switching tabs; the inactive one is hidden.
 */
export function ProfileTabs({ profile, tab }: { profile: BrowserProfile; tab: "preferences" | "connections" }) {
  return (
    <Tabs.Root defaultValue={tab} className="mt-6">
      <Tabs.List aria-label="Profile sections" className="flex gap-1 rounded-xl border border-input bg-card p-1">
        <Tabs.Trigger value="preferences" className={trigger}>Preferences</Tabs.Trigger>
        <Tabs.Trigger value="connections" className={trigger}>Connections</Tabs.Trigger>
      </Tabs.List>
      <Tabs.Content value="preferences" forceMount className="outline-none data-[state=inactive]:hidden">
        <ProfileForm initial={profile} next={null} />
      </Tabs.Content>
      <Tabs.Content value="connections" forceMount className="outline-none data-[state=inactive]:hidden">
        <PersonalTokens />
      </Tabs.Content>
    </Tabs.Root>
  );
}
