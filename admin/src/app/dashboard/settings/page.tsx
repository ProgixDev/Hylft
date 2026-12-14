"use client";

import { AccountTab } from "@/components/settings/account-tab";
import { AuditTab } from "@/components/settings/audit-tab";
import { RolesTab } from "@/components/settings/roles-tab";
import { TeamTab } from "@/components/settings/team-tab";
import { useAuth } from "@/contexts/auth-context";
import type { Permission } from "@/lib/permissions";
import { History, KeyRound, Settings, ShieldCheck, UserCog } from "lucide-react";
import { useState } from "react";

const TABS: {
  key: string;
  label: string;
  icon: typeof Settings;
  permission: Permission | null;
}[] = [
  { key: "account", label: "Mon compte", icon: UserCog, permission: null },
  { key: "team", label: "Équipe", icon: ShieldCheck, permission: "team.view" },
  { key: "roles", label: "Rôles & permissions", icon: KeyRound, permission: "team.view" },
  { key: "audit", label: "Journal d'audit", icon: History, permission: "audit.view" },
];

export default function SettingsPage() {
  const { can } = useAuth();
  const tabs = TABS.filter((t) => t.permission === null || can(t.permission));
  const [active, setActive] = useState("account");

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight text-foreground flex items-center gap-2">
          <Settings className="h-7 w-7 text-lime" />
          Paramètres
        </h1>
        <p className="text-sm text-muted-foreground mt-1">
          Votre compte, l&apos;équipe du back office, les rôles et l&apos;historique des actions.
        </p>
      </div>

      <div className="flex flex-wrap gap-2 border-b border-border/60 pb-3">
        {tabs.map((tab) => (
          <button
            key={tab.key}
            type="button"
            onClick={() => setActive(tab.key)}
            className={`flex items-center gap-2 rounded-xl px-3 py-2 text-sm font-medium transition-colors ${
              active === tab.key
                ? "bg-lime/15 text-lime"
                : "text-muted-foreground hover:text-foreground"
            }`}
          >
            <tab.icon className="h-4 w-4" />
            {tab.label}
          </button>
        ))}
      </div>

      {active === "account" && <AccountTab />}
      {active === "team" && <TeamTab />}
      {active === "roles" && <RolesTab />}
      {active === "audit" && <AuditTab />}
    </div>
  );
}
