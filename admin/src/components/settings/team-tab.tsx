"use client";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useAuth } from "@/contexts/auth-context";
import { adminApi } from "@/lib/api";
import { supabase } from "@/lib/supabase";
import { MailPlus, Trash2 } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { FeedbackBanner, formatDate, type Feedback } from "./feedback";

type Role = { id: string; name: string };
type Member = {
  user_id: string;
  email: string | null;
  status: "invited" | "active" | "disabled";
  created_at: string;
  role_id: string;
};

const STATUS: Record<Member["status"], { label: string; className: string }> = {
  active: { label: "Actif", className: "bg-lime/15 text-lime border-lime/30" },
  invited: { label: "Invité", className: "bg-amber/15 text-amber border-amber/30" },
  disabled: { label: "Désactivé", className: "bg-danger/15 text-danger border-danger/30" },
};

const selectClass =
  "h-9 rounded-md border border-input bg-background px-2 text-sm text-foreground disabled:opacity-50";

// Plain loader (no setState) so it can be called from an effect
const loadTeam = async () => {
  const [members, roles] = await Promise.all([
    supabase
      .from("admins")
      .select("user_id, email, status, created_at, role_id")
      .order("created_at", { ascending: true }),
    supabase.from("admin_roles").select("id, name").order("name"),
  ]);
  return {
    members: (members.data ?? []) as Member[],
    roles: (roles.data ?? []) as Role[],
    error: members.error?.message ?? roles.error?.message ?? null,
  };
};

export function TeamTab() {
  const { user, can } = useAuth();
  const canManage = can("team.manage");
  const [members, setMembers] = useState<Member[]>([]);
  const [roles, setRoles] = useState<Role[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<Feedback>(null);
  const [inviteEmail, setInviteEmail] = useState("");
  const [inviteRole, setInviteRole] = useState("");

  const apply = useCallback((res: Awaited<ReturnType<typeof loadTeam>>) => {
    setMembers(res.members);
    setRoles(res.roles);
    if (res.error) setFeedback({ ok: false, text: res.error });
    setIsLoading(false);
  }, []);

  useEffect(() => {
    let active = true;
    loadTeam().then((res) => active && apply(res));
    return () => {
      active = false;
    };
  }, [apply]);

  const run = async (action: () => Promise<unknown>, success: string) => {
    setBusy(true);
    setFeedback(null);
    try {
      await action();
      setFeedback({ ok: true, text: success });
      apply(await loadTeam());
    } catch (err) {
      setFeedback({ ok: false, text: err instanceof Error ? err.message : String(err) });
    }
    setBusy(false);
  };

  const invite = () =>
    run(async () => {
      await adminApi("/admin/team/invite", {
        method: "POST",
        body: { email: inviteEmail.trim().toLowerCase(), role_id: inviteRole },
      });
      setInviteEmail("");
    }, "Invitation envoyée. Si le compte existait déjà, l'accès est actif immédiatement.");

  const update = (userId: string, body: { role_id?: string; status?: string }) =>
    run(
      () => adminApi(`/admin/team/${userId}`, { method: "PATCH", body }),
      "Membre mis à jour.",
    );

  const remove = (member: Member) => {
    if (!window.confirm(`Retirer l'accès au back office pour ${member.email} ?`)) return;
    run(
      () => adminApi(`/admin/team/${member.user_id}`, { method: "DELETE" }),
      "Accès retiré.",
    );
  };

  const roleName = (id: string) => roles.find((r) => r.id === id)?.name ?? "—";

  return (
    <div className="space-y-6">
      <FeedbackBanner feedback={feedback} />

      {canManage && (
        <div className="rounded-2xl border border-border/60 bg-card p-5 space-y-3">
          <h2 className="font-semibold text-foreground flex items-center gap-2">
            <MailPlus className="h-5 w-5 text-lime" />
            Inviter un membre
          </h2>
          <p className="text-sm text-muted-foreground">
            La personne reçoit un email pour choisir son mot de passe.
          </p>
          <div className="flex flex-col gap-2 sm:flex-row">
            <Input
              type="email"
              placeholder="email@exemple.com"
              value={inviteEmail}
              onChange={(e) => setInviteEmail(e.target.value)}
            />
            <select
              className={selectClass}
              value={inviteRole}
              onChange={(e) => setInviteRole(e.target.value)}
            >
              <option value="">Choisir un rôle…</option>
              {roles.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.name}
                </option>
              ))}
            </select>
            <Button
              onClick={invite}
              disabled={busy || !inviteEmail.includes("@") || !inviteRole}
            >
              Inviter
            </Button>
          </div>
        </div>
      )}

      <div className="rounded-2xl border border-border/60 bg-card p-5">
        <h2 className="mb-4 font-semibold text-foreground">
          Membres ({members.length})
        </h2>
        {isLoading ? (
          <p className="text-sm text-muted-foreground">Chargement…</p>
        ) : (
          <ul className="space-y-2">
            {members.map((member) => {
              const isSelf = member.user_id === user?.id;
              const status = STATUS[member.status];
              return (
                <li
                  key={member.user_id}
                  className="flex flex-col gap-3 rounded-xl border border-border/60 bg-background p-3 sm:flex-row sm:items-center"
                >
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-medium text-foreground">
                      {member.email ?? member.user_id}
                      {isSelf && (
                        <span className="ml-2 text-xs text-muted-foreground">(vous)</span>
                      )}
                    </p>
                    <p className="text-xs text-muted-foreground">
                      Ajouté le {formatDate(member.created_at)}
                    </p>
                  </div>
                  <span
                    className={`self-start rounded-full border px-2.5 py-0.5 text-xs sm:self-auto ${status.className}`}
                  >
                    {status.label}
                  </span>
                  {canManage && !isSelf ? (
                    <div className="flex items-center gap-2">
                      <select
                        className={selectClass}
                        value={member.role_id}
                        disabled={busy}
                        onChange={(e) => update(member.user_id, { role_id: e.target.value })}
                      >
                        {roles.map((r) => (
                          <option key={r.id} value={r.id}>
                            {r.name}
                          </option>
                        ))}
                      </select>
                      {member.status !== "invited" && (
                        <Button
                          variant="outline"
                          size="sm"
                          disabled={busy}
                          onClick={() =>
                            update(member.user_id, {
                              status: member.status === "active" ? "disabled" : "active",
                            })
                          }
                        >
                          {member.status === "active" ? "Désactiver" : "Réactiver"}
                        </Button>
                      )}
                      <Button
                        variant="ghost"
                        size="icon"
                        aria-label="Retirer l'accès"
                        disabled={busy}
                        onClick={() => remove(member)}
                      >
                        <Trash2 className="h-4 w-4 text-danger" />
                      </Button>
                    </div>
                  ) : (
                    <span className="text-sm text-muted-foreground">
                      {roleName(member.role_id)}
                    </span>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </div>
  );
}
