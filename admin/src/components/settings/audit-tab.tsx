"use client";

import { Button } from "@/components/ui/button";
import { supabase } from "@/lib/supabase";
import { useCallback, useEffect, useState } from "react";
import { FeedbackBanner, formatDate, type Feedback } from "./feedback";

type Entry = {
  id: number;
  actor_email: string | null;
  action: string;
  target_type: string | null;
  target_id: string | null;
  details: Record<string, unknown>;
  created_at: string;
};

const PAGE_SIZE = 50;

const ACTION_LABELS: Record<string, string> = {
  "user.ban": "Utilisateur suspendu",
  "user.unban": "Utilisateur réactivé",
  "user.reset_password": "Réinitialisation du mot de passe envoyée",
  "user.delete": "Utilisateur supprimé",
  "team.invite": "Membre invité",
  "team.update": "Membre modifié",
  "team.remove": "Accès retiré",
  "role.insert": "Rôle créé",
  "role.update": "Rôle modifié",
  "role.delete": "Rôle supprimé",
  "exercises.featured.update": "Exercices mis en avant modifiés",
};

// Short human summary of the most useful detail fields
const summarize = (details: Record<string, unknown>) =>
  ["email", "target_email", "name", "role", "role_name", "count"]
    .filter((k) => details?.[k] !== undefined && details[k] !== null)
    .map((k) => `${k}: ${String(details[k])}`)
    .join(" · ");

const loadPage = async (before: number | null) => {
  let query = supabase
    .from("admin_audit_log")
    .select("id, actor_email, action, target_type, target_id, details, created_at")
    .order("id", { ascending: false })
    .limit(PAGE_SIZE);
  if (before !== null) query = query.lt("id", before);
  const { data, error } = await query;
  return { entries: (data ?? []) as Entry[], error: error?.message ?? null };
};

export function AuditTab() {
  const [entries, setEntries] = useState<Entry[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [isLoading, setIsLoading] = useState(true);
  const [feedback, setFeedback] = useState<Feedback>(null);

  const apply = useCallback(
    (res: Awaited<ReturnType<typeof loadPage>>, append: boolean) => {
      setEntries((prev) => (append ? [...prev, ...res.entries] : res.entries));
      setHasMore(res.entries.length === PAGE_SIZE);
      if (res.error) setFeedback({ ok: false, text: res.error });
      setIsLoading(false);
    },
    [],
  );

  useEffect(() => {
    let active = true;
    loadPage(null).then((res) => active && apply(res, false));
    return () => {
      active = false;
    };
  }, [apply]);

  const loadMore = () => {
    setIsLoading(true);
    loadPage(entries[entries.length - 1]?.id ?? null).then((res) => apply(res, true));
  };

  return (
    <div className="space-y-6">
      <FeedbackBanner feedback={feedback} />
      <div className="rounded-2xl border border-border/60 bg-card p-5">
        <h2 className="mb-4 font-semibold text-foreground">Dernières actions</h2>
        {entries.length === 0 && !isLoading ? (
          <p className="text-sm text-muted-foreground">Aucune action enregistrée.</p>
        ) : (
          <ul className="divide-y divide-border/60">
            {entries.map((entry) => (
              <li key={entry.id} className="flex flex-col gap-1 py-3 sm:flex-row sm:gap-4">
                <span className="w-44 shrink-0 text-xs text-muted-foreground">
                  {formatDate(entry.created_at)}
                </span>
                <div className="min-w-0 flex-1 text-sm">
                  <p className="text-foreground">
                    <span className="font-medium">{entry.actor_email ?? "Système"}</span>
                    {" — "}
                    {ACTION_LABELS[entry.action] ?? entry.action}
                  </p>
                  {summarize(entry.details) && (
                    <p className="truncate text-xs text-muted-foreground">
                      {summarize(entry.details)}
                    </p>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}
        {isLoading && <p className="text-sm text-muted-foreground">Chargement…</p>}
        {hasMore && !isLoading && (
          <Button variant="outline" className="mt-4" onClick={loadMore}>
            Charger plus
          </Button>
        )}
      </div>
    </div>
  );
}
