"use client";

import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Modal } from "@/components/ui/modal";
import { useAuth } from "@/contexts/auth-context";
import { ALL_PERMISSIONS, PERMISSION_SECTIONS } from "@/lib/permissions";
import { supabase } from "@/lib/supabase";
import { Lock, Pencil, Plus, Trash2 } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { FeedbackBanner, type Feedback } from "./feedback";

type Role = {
  id: string;
  name: string;
  description: string | null;
  permissions: string[];
  is_system: boolean;
};

type Draft = { id: string | null; name: string; description: string; permissions: string[] };

const EMPTY_DRAFT: Draft = { id: null, name: "", description: "", permissions: [] };

const loadRoles = async () => {
  const { data, error } = await supabase
    .from("admin_roles")
    .select("id, name, description, permissions, is_system")
    .order("is_system", { ascending: false })
    .order("name");
  return { roles: (data ?? []) as Role[], error: error?.message ?? null };
};

const permissionCount = (role: Role) =>
  role.permissions.includes(ALL_PERMISSIONS)
    ? "Toutes les permissions"
    : `${role.permissions.length} permission${role.permissions.length > 1 ? "s" : ""}`;

export function RolesTab() {
  const { can, refresh } = useAuth();
  const canManage = can("team.manage");
  const [roles, setRoles] = useState<Role[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<Feedback>(null);
  const [draft, setDraft] = useState<Draft | null>(null);

  const apply = useCallback((res: Awaited<ReturnType<typeof loadRoles>>) => {
    setRoles(res.roles);
    if (res.error) setFeedback({ ok: false, text: res.error });
    setIsLoading(false);
  }, []);

  useEffect(() => {
    let active = true;
    loadRoles().then((res) => active && apply(res));
    return () => {
      active = false;
    };
  }, [apply]);

  const togglePermission = (key: string) =>
    setDraft((d) =>
      d && {
        ...d,
        permissions: d.permissions.includes(key)
          ? d.permissions.filter((p) => p !== key)
          : [...d.permissions, key],
      },
    );

  const save = async () => {
    if (!draft) return;
    setBusy(true);
    setFeedback(null);
    const row = {
      name: draft.name.trim(),
      description: draft.description.trim() || null,
      permissions: draft.permissions,
      updated_at: new Date().toISOString(),
    };
    const { error } = draft.id
      ? await supabase.from("admin_roles").update(row).eq("id", draft.id)
      : await supabase.from("admin_roles").insert(row);
    if (error) {
      setFeedback({
        ok: false,
        text: error.code === "23505" ? "Un rôle porte déjà ce nom." : error.message,
      });
    } else {
      setDraft(null);
      setFeedback({ ok: true, text: "Rôle enregistré." });
      apply(await loadRoles());
      // Editing a role may change the current user's own permissions
      await refresh();
    }
    setBusy(false);
  };

  const remove = async (role: Role) => {
    if (!window.confirm(`Supprimer le rôle « ${role.name} » ?`)) return;
    setBusy(true);
    setFeedback(null);
    const { error } = await supabase.from("admin_roles").delete().eq("id", role.id);
    setFeedback(
      error
        ? {
            ok: false,
            text:
              error.code === "23503"
                ? "Ce rôle est attribué à des membres. Changez leur rôle avant de le supprimer."
                : error.message,
          }
        : { ok: true, text: "Rôle supprimé." },
    );
    if (!error) apply(await loadRoles());
    setBusy(false);
  };

  return (
    <div className="space-y-6">
      <FeedbackBanner feedback={feedback} />

      <div className="rounded-2xl border border-border/60 bg-card p-5">
        <div className="mb-4 flex items-center justify-between">
          <h2 className="font-semibold text-foreground">Rôles ({roles.length})</h2>
          {canManage && (
            <Button size="sm" className="gap-1" onClick={() => setDraft(EMPTY_DRAFT)}>
              <Plus className="h-4 w-4" /> Nouveau rôle
            </Button>
          )}
        </div>

        {isLoading ? (
          <p className="text-sm text-muted-foreground">Chargement…</p>
        ) : (
          <ul className="space-y-2">
            {roles.map((role) => (
              <li
                key={role.id}
                className="flex items-center gap-3 rounded-xl border border-border/60 bg-background p-3"
              >
                <div className="min-w-0 flex-1">
                  <p className="font-medium text-foreground flex items-center gap-2">
                    {role.name}
                    {role.is_system && <Lock className="h-3.5 w-3.5 text-muted-foreground" />}
                  </p>
                  <p className="truncate text-xs text-muted-foreground">
                    {role.description ? `${role.description} · ` : ""}
                    {permissionCount(role)}
                  </p>
                </div>
                {canManage && !role.is_system && (
                  <>
                    <Button
                      variant="ghost"
                      size="icon"
                      aria-label="Modifier"
                      onClick={() =>
                        setDraft({
                          id: role.id,
                          name: role.name,
                          description: role.description ?? "",
                          permissions: role.permissions,
                        })
                      }
                    >
                      <Pencil className="h-4 w-4" />
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon"
                      aria-label="Supprimer"
                      disabled={busy}
                      onClick={() => remove(role)}
                    >
                      <Trash2 className="h-4 w-4 text-danger" />
                    </Button>
                  </>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>

      <Modal
        open={draft !== null}
        onOpenChange={(open) => !open && setDraft(null)}
        type="form"
        size="lg"
        title={draft?.id ? "Modifier le rôle" : "Nouveau rôle"}
        description="Cochez ce que ce rôle peut voir et faire dans le back office."
        actions={{
          primary: {
            label: "Enregistrer",
            onClick: save,
            loading: busy,
            disabled: busy || !draft?.name.trim(),
          },
          secondary: { label: "Annuler", onClick: () => setDraft(null), variant: "outline" },
        }}
      >
        {draft && (
          <div className="space-y-4">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="space-y-2">
                <Label htmlFor="role-name">Nom</Label>
                <Input
                  id="role-name"
                  value={draft.name}
                  placeholder="ex. Modérateur"
                  onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="role-description">Description</Label>
                <Input
                  id="role-description"
                  value={draft.description}
                  onChange={(e) => setDraft({ ...draft, description: e.target.value })}
                />
              </div>
            </div>

            <div className="divide-y divide-border/60 rounded-xl border border-border/60">
              {PERMISSION_SECTIONS.map(({ section, permissions }) => (
                <div
                  key={section}
                  className="flex flex-col gap-2 p-3 sm:flex-row sm:items-center"
                >
                  <span className="w-48 shrink-0 text-sm font-medium text-foreground">
                    {section}
                  </span>
                  <div className="flex flex-wrap gap-x-5 gap-y-2">
                    {permissions.map(({ key, label }) => (
                      <label
                        key={key}
                        className="flex cursor-pointer items-center gap-2 text-sm text-muted-foreground"
                      >
                        <Checkbox
                          checked={draft.permissions.includes(key)}
                          onCheckedChange={() => togglePermission(key)}
                        />
                        {label}
                      </label>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}
