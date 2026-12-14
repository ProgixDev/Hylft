"use client";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Modal } from "@/components/ui/modal";
import { Skeleton } from "@/components/ui/skeleton";
import { useAuth } from "@/contexts/auth-context";
import { adminApi } from "@/lib/api";
import { supabase } from "@/lib/supabase";
import {
  ChevronLeft,
  ChevronRight,
  KeyRound,
  RefreshCw,
  Search,
  ShieldAlert,
  Trash2,
  UserCheck,
  UserX,
  Users,
} from "lucide-react";
import { useCallback, useEffect, useState } from "react";

type AppUser = {
  id: string;
  email: string | null;
  created_at: string;
  last_sign_in_at: string | null;
  banned_until: string | null;
  username: string | null;
  display_name: string | null;
  avatar_url: string | null;
  workout_count: number;
  is_admin: boolean;
  total_count: number;
};

type UsersResult = {
  rows: AppUser[];
  total: number;
  error: string | null;
};

type Query = { term: string; page: number; nonce: number };

const PAGE_SIZE = 25;

// Plain async fetch with no state updates (React Compiler lint friendly)
async function fetchUsers(term: string, page: number): Promise<UsersResult> {
  const { data, error } = await supabase.rpc("admin_list_users", {
    p_search: term || null,
    p_limit: PAGE_SIZE,
    p_offset: page * PAGE_SIZE,
  });
  if (error) {
    return {
      rows: [],
      total: 0,
      error:
        error.code === "42501"
          ? "Votre compte n'est pas autorisé à consulter les utilisateurs."
          : `Erreur de chargement : ${error.message}`,
    };
  }
  const rows = (data ?? []) as AppUser[];
  return { rows, total: Number(rows[0]?.total_count ?? 0), error: null };
}

const isBanned = (u: AppUser) =>
  !!u.banned_until && new Date(u.banned_until).getTime() > Date.now();

const formatDate = (value: string | null, withTime = false) => {
  if (!value) return "—";
  const d = new Date(value);
  return withTime
    ? d.toLocaleString("fr-FR", { dateStyle: "medium", timeStyle: "short" })
    : d.toLocaleDateString("fr-FR", {
        day: "2-digit",
        month: "short",
        year: "numeric",
      });
};

const displayName = (u: AppUser) =>
  u.display_name || u.username || u.email?.split("@")[0] || "Sans nom";

const initials = (u: AppUser) => {
  const parts = displayName(u).trim().split(/\s+/);
  return (
    parts.length >= 2 ? `${parts[0][0]}${parts[1][0]}` : parts[0].slice(0, 2)
  ).toUpperCase();
};

function Avatar({ user, size = "sm" }: { user: AppUser; size?: "sm" | "lg" }) {
  const cls = size === "lg" ? "h-16 w-16 text-lg" : "h-9 w-9 text-xs";
  return user.avatar_url ? (
    // Remote avatars from storage: plain <img> avoids next/image domain config
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={user.avatar_url}
      alt=""
      className={`${cls} shrink-0 rounded-full bg-muted-foreground/15 object-cover`}
    />
  ) : (
    <div
      className={`${cls} flex shrink-0 items-center justify-center rounded-full bg-lime/20 font-semibold text-lime`}
    >
      {initials(user)}
    </div>
  );
}

function StatusBadge({ user }: { user: AppUser }) {
  if (user.is_admin) {
    return (
      <span className="rounded-full bg-amber/15 px-2 py-0.5 text-xs font-medium text-amber">
        Admin
      </span>
    );
  }
  return isBanned(user) ? (
    <span className="rounded-full bg-danger/15 px-2 py-0.5 text-xs font-medium text-danger">
      Suspendu
    </span>
  ) : (
    <span className="rounded-full bg-lime/15 px-2 py-0.5 text-xs font-medium text-lime">
      Actif
    </span>
  );
}

function DetailRow({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="min-w-0">
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className="break-all text-sm font-medium text-foreground">{value}</p>
    </div>
  );
}

export default function UsersPage() {
  const { can, user: me } = useAuth();
  const canView = can("users.view");
  const canManage = can("users.manage");
  const canDelete = can("users.delete");

  const [search, setSearch] = useState("");
  const [query, setQuery] = useState<Query>({ term: "", page: 0, nonce: 0 });
  const [users, setUsers] = useState<AppUser[]>([]);
  const [total, setTotal] = useState(0);
  const [isLoading, setIsLoading] = useState(true);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(
    null,
  );

  const [selected, setSelected] = useState<AppUser | null>(null);
  const [busy, setBusy] = useState<null | "ban" | "reset" | "delete">(null);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [confirmEmail, setConfirmEmail] = useState("");

  const applyResult = useCallback((res: UsersResult) => {
    if (res.error) setMessage({ ok: false, text: res.error });
    setUsers(res.rows);
    setTotal(res.total);
    setIsLoading(false);
  }, []);

  // Load the current page whenever the query changes
  useEffect(() => {
    if (!canView) return;
    let active = true;
    fetchUsers(query.term, query.page).then((res) => active && applyResult(res));
    return () => {
      active = false;
    };
  }, [query, canView, applyResult]);

  // Debounce the search box into the query (resets to the first page)
  useEffect(() => {
    const term = search.trim();
    const timer = setTimeout(() => {
      setQuery((q) =>
        q.term === term ? q : { term, page: 0, nonce: q.nonce },
      );
    }, 300);
    return () => clearTimeout(timer);
  }, [search]);

  const onSearchChange = (value: string) => {
    setSearch(value);
    if (value.trim() !== query.term) setIsLoading(true);
  };

  const goToPage = (page: number) => {
    setIsLoading(true);
    setQuery((q) => ({ ...q, page }));
  };

  const reload = () => {
    setIsLoading(true);
    setQuery((q) => ({ ...q, nonce: q.nonce + 1 }));
  };

  const refresh = () => {
    setMessage(null);
    reload();
  };

  const pageCount = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const from = total === 0 ? 0 : query.page * PAGE_SIZE + 1;
  const to = Math.min(total, (query.page + 1) * PAGE_SIZE);

  const runAction = async (
    kind: "ban" | "reset" | "delete",
    action: () => Promise<unknown>,
    success: string,
  ) => {
    setBusy(kind);
    setMessage(null);
    try {
      await action();
      setMessage({ ok: true, text: success });
      setSelected(null);
      setDeleteOpen(false);
      setConfirmEmail("");
      reload();
    } catch (e) {
      setMessage({
        ok: false,
        text: e instanceof Error ? e.message : "Une erreur est survenue.",
      });
      setSelected(null);
      setDeleteOpen(false);
    } finally {
      setBusy(null);
    }
  };

  const toggleBan = (u: AppUser) => {
    const banned = !isBanned(u);
    runAction(
      "ban",
      () =>
        adminApi(`/admin/users/${u.id}/ban`, {
          method: "POST",
          body: { banned },
        }),
      banned
        ? `${displayName(u)} a été suspendu.`
        : `${displayName(u)} a été réactivé.`,
    );
  };

  const resetPassword = (u: AppUser) =>
    runAction(
      "reset",
      () =>
        adminApi(`/admin/users/${u.id}/reset-password`, { method: "POST" }),
      `E-mail de réinitialisation envoyé à ${u.email ?? displayName(u)}.`,
    );

  const deleteUser = (u: AppUser) =>
    runAction(
      "delete",
      () => adminApi(`/admin/users/${u.id}`, { method: "DELETE" }),
      `Le compte ${u.email ?? displayName(u)} a été supprimé.`,
    );

  if (!canView) {
    return (
      <div className="rounded-2xl border border-danger/30 bg-danger/5 p-6 text-sm text-danger flex items-center gap-3">
        <ShieldAlert className="h-5 w-5 shrink-0" />
        Accès refusé : votre rôle ne permet pas de consulter les utilisateurs.
      </div>
    );
  }

  const isSelf = !!selected && selected.id === me?.id;
  const deleteBlocked = !!selected && (selected.is_admin || isSelf);

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-foreground flex items-center gap-2">
            <Users className="h-7 w-7 text-lime" />
            Utilisateurs
          </h1>
          <p className="text-sm text-muted-foreground mt-1">
            Comptes de l&apos;application. Cliquez sur une ligne pour voir le
            détail et gérer le compte.
          </p>
        </div>
        <Button
          variant="outline"
          onClick={refresh}
          disabled={isLoading}
          className="gap-2 self-start sm:self-auto"
        >
          <RefreshCw className={`h-4 w-4 ${isLoading ? "animate-spin" : ""}`} />
          Actualiser
        </Button>
      </div>

      {message && (
        <div
          className={`rounded-2xl border p-4 text-sm ${
            message.ok
              ? "border-lime/30 bg-lime/5 text-lime"
              : "border-danger/30 bg-danger/5 text-danger"
          }`}
        >
          {message.text}
        </div>
      )}

      <div className="rounded-2xl border border-border/60 bg-card p-5">
        <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="relative w-full sm:max-w-sm">
            <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={search}
              onChange={(e) => onSearchChange(e.target.value)}
              placeholder="Rechercher par e-mail, pseudo ou nom…"
              className="pl-9"
            />
          </div>
          <p className="text-sm text-muted-foreground">
            {total.toLocaleString("fr-FR")} utilisateur{total > 1 ? "s" : ""}
          </p>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-border/60 text-left text-xs text-muted-foreground">
                <th className="px-3 py-2 font-medium">Utilisateur</th>
                <th className="px-3 py-2 font-medium">E-mail</th>
                <th className="px-3 py-2 font-medium">Inscription</th>
                <th className="px-3 py-2 font-medium">Dernière connexion</th>
                <th className="px-3 py-2 text-right font-medium">Séances</th>
                <th className="px-3 py-2 font-medium">Statut</th>
              </tr>
            </thead>
            <tbody>
              {isLoading && users.length === 0 ? (
                Array.from({ length: 6 }).map((_, i) => (
                  <tr key={i} className="border-b border-border/40">
                    <td className="px-3 py-3" colSpan={6}>
                      <Skeleton className="h-9 w-full" />
                    </td>
                  </tr>
                ))
              ) : users.length === 0 ? (
                <tr>
                  <td
                    colSpan={6}
                    className="px-3 py-10 text-center text-muted-foreground"
                  >
                    {query.term
                      ? "Aucun utilisateur ne correspond à cette recherche."
                      : "Aucun utilisateur."}
                  </td>
                </tr>
              ) : (
                users.map((u) => (
                  <tr
                    key={u.id}
                    onClick={() => setSelected(u)}
                    className={`cursor-pointer border-b border-border/40 transition-colors hover:bg-muted/40 ${
                      isLoading ? "opacity-60" : ""
                    }`}
                  >
                    <td className="px-3 py-2.5">
                      <div className="flex items-center gap-3">
                        <Avatar user={u} />
                        <div className="min-w-0">
                          <p className="truncate font-medium text-foreground">
                            {displayName(u)}
                          </p>
                          {u.username && (
                            <p className="truncate text-xs text-muted-foreground">
                              @{u.username}
                            </p>
                          )}
                        </div>
                      </div>
                    </td>
                    <td className="px-3 py-2.5 text-muted-foreground">
                      {u.email ?? "—"}
                    </td>
                    <td className="whitespace-nowrap px-3 py-2.5 text-muted-foreground">
                      {formatDate(u.created_at)}
                    </td>
                    <td className="whitespace-nowrap px-3 py-2.5 text-muted-foreground">
                      {formatDate(u.last_sign_in_at)}
                    </td>
                    <td className="px-3 py-2.5 text-right font-medium">
                      {u.workout_count}
                    </td>
                    <td className="px-3 py-2.5">
                      <StatusBadge user={u} />
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        {/* Pagination */}
        <div className="mt-4 flex items-center justify-between gap-3 text-sm text-muted-foreground">
          <span>
            {from}–{to} sur {total.toLocaleString("fr-FR")}
          </span>
          <div className="flex items-center gap-2">
            <Button
              variant="outline"
              size="sm"
              onClick={() => goToPage(query.page - 1)}
              disabled={isLoading || query.page === 0}
              className="gap-1"
            >
              <ChevronLeft className="h-4 w-4" /> Précédent
            </Button>
            <span>
              Page {query.page + 1} / {pageCount}
            </span>
            <Button
              variant="outline"
              size="sm"
              onClick={() => goToPage(query.page + 1)}
              disabled={isLoading || query.page + 1 >= pageCount}
              className="gap-1"
            >
              Suivant <ChevronRight className="h-4 w-4" />
            </Button>
          </div>
        </div>
      </div>

      {/* Details modal */}
      <Modal
        open={!!selected && !deleteOpen}
        onOpenChange={(open) => !open && setSelected(null)}
        type="details"
        icon={null}
        title={selected ? displayName(selected) : "Utilisateur"}
        description={selected?.email ?? undefined}
        footer={
          selected && (canManage || canDelete) ? (
            <div className="flex w-full flex-wrap justify-end gap-2">
              {canManage && (
                <>
                  <Button
                    variant="outline"
                    onClick={() => resetPassword(selected)}
                    disabled={busy !== null || !selected.email}
                    className="gap-2"
                  >
                    <KeyRound className="h-4 w-4" />
                    {busy === "reset"
                      ? "Envoi…"
                      : "Réinitialiser le mot de passe"}
                  </Button>
                  <Button
                    variant="outline"
                    onClick={() => toggleBan(selected)}
                    disabled={busy !== null || selected.is_admin || isSelf}
                    className="gap-2"
                  >
                    {isBanned(selected) ? (
                      <UserCheck className="h-4 w-4 text-lime" />
                    ) : (
                      <UserX className="h-4 w-4 text-amber" />
                    )}
                    {busy === "ban"
                      ? "En cours…"
                      : isBanned(selected)
                        ? "Réactiver"
                        : "Suspendre"}
                  </Button>
                </>
              )}
              {canDelete && (
                <Button
                  variant="destructive"
                  onClick={() => {
                    setConfirmEmail("");
                    setDeleteOpen(true);
                  }}
                  disabled={busy !== null || deleteBlocked}
                  className="gap-2"
                >
                  <Trash2 className="h-4 w-4" />
                  Supprimer
                </Button>
              )}
            </div>
          ) : undefined
        }
      >
        {selected && (
          <div className="space-y-5">
            <div className="flex items-center gap-4">
              <Avatar user={selected} size="lg" />
              <div className="min-w-0">
                <p className="truncate text-lg font-semibold">
                  {displayName(selected)}
                </p>
                {selected.username && (
                  <p className="text-sm text-muted-foreground">
                    @{selected.username}
                  </p>
                )}
                <div className="mt-1">
                  <StatusBadge user={selected} />
                </div>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-4">
              <DetailRow label="E-mail" value={selected.email ?? "—"} />
              <DetailRow label="Pseudo" value={selected.username ?? "—"} />
              <DetailRow
                label="Nom affiché"
                value={selected.display_name ?? "—"}
              />
              <DetailRow label="Séances" value={selected.workout_count} />
              <DetailRow
                label="Inscription"
                value={formatDate(selected.created_at, true)}
              />
              <DetailRow
                label="Dernière connexion"
                value={formatDate(selected.last_sign_in_at, true)}
              />
              <DetailRow
                label="Suspendu jusqu'au"
                value={
                  isBanned(selected)
                    ? formatDate(selected.banned_until, true)
                    : "—"
                }
              />
              <DetailRow
                label="Rôle"
                value={selected.is_admin ? "Membre du back office" : "Utilisateur"}
              />
              <div className="col-span-2">
                <DetailRow
                  label="Identifiant"
                  value={<span className="font-mono text-xs">{selected.id}</span>}
                />
              </div>
            </div>

            {(selected.is_admin || isSelf) && (canManage || canDelete) && (
              <p className="rounded-xl border border-amber/30 bg-amber/5 p-3 text-xs text-amber">
                {isSelf
                  ? "Il s'agit de votre propre compte : suspension et suppression désactivées."
                  : "Ce compte est membre du back office : suspension et suppression désactivées."}
              </p>
            )}
          </div>
        )}
      </Modal>

      {/* Delete confirmation */}
      <Modal
        open={deleteOpen && !!selected}
        onOpenChange={(open) => {
          if (!open && busy === null) setDeleteOpen(false);
        }}
        type="warning"
        closable={busy === null}
        title="Supprimer définitivement ce compte ?"
        description="Cette action est irréversible."
        actions={{
          secondary: {
            label: "Annuler",
            variant: "outline",
            onClick: () => setDeleteOpen(false),
            disabled: busy !== null,
          },
          primary: {
            label: busy === "delete" ? "Suppression…" : "Supprimer",
            variant: "destructive",
            icon: <Trash2 className="h-4 w-4" />,
            loading: busy === "delete",
            disabled:
              !selected ||
              !selected.email ||
              confirmEmail.trim().toLowerCase() !==
                selected.email.toLowerCase(),
            onClick: () => selected && deleteUser(selected),
          },
        }}
      >
        {selected && (
          <div className="space-y-3 text-sm">
            <p className="text-muted-foreground">
              Le compte de{" "}
              <span className="font-medium text-foreground">
                {displayName(selected)}
              </span>{" "}
              et <span className="font-medium text-danger">toutes ses données</span>{" "}
              (séances, programmes, publications, etc.) seront supprimés
              définitivement. Il est impossible de les récupérer.
            </p>
            <p className="text-muted-foreground">
              Pour confirmer, tapez l&apos;e-mail de l&apos;utilisateur :{" "}
              <span className="font-mono text-foreground">{selected.email}</span>
            </p>
            <Input
              value={confirmEmail}
              onChange={(e) => setConfirmEmail(e.target.value)}
              placeholder={selected.email ?? ""}
              autoComplete="off"
              disabled={busy !== null}
            />
          </div>
        )}
      </Modal>
    </div>
  );
}
