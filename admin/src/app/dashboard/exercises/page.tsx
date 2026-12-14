"use client";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useAuth } from "@/contexts/auth-context";
import { supabase } from "@/lib/supabase";
import {
  ArrowDown,
  ArrowUp,
  ImageOff,
  Plus,
  RefreshCw,
  Save,
  Search,
  Star,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";

type Exercise = {
  id: string;
  name: string;
  body_part: string | null;
  equipment: string | null;
  gif_url: string | null;
};

const COLUMNS = "id, name, body_part, equipment, gif_url";

const capitalize = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

type FeaturedResult = {
  data: unknown[] | null;
  error: { message: string } | null;
};

const fetchFeatured = (): PromiseLike<FeaturedResult> =>
  supabase
    .from("exercises")
    .select(COLUMNS)
    .not("featured_rank", "is", null)
    .order("featured_rank", { ascending: true });

// Route GIFs through the admin's own /api/exercise-gif proxy (see route.ts)
const proxied = (url: string) => {
  const match = url.match(/^https:\/\/static\.exercisedb\.dev\/media\/([^/?#]+)$/);
  return match ? `/api/exercise-gif/${match[1]}` : url;
};

function Thumb({ src }: { src: string | null }) {
  const [failed, setFailed] = useState(false);
  return src && !failed ? (
    // Plain <img>: next/image would re-encode the animated GIF
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={proxied(src)}
      alt=""
      loading="lazy"
      onError={() => setFailed(true)}
      className="h-12 w-12 shrink-0 rounded-lg bg-white object-cover"
    />
  ) : (
    <div
      title={src ? "Image indisponible" : "Pas d'image"}
      className="flex h-12 w-12 shrink-0 items-center justify-center rounded-lg bg-muted-foreground/15"
    >
      <ImageOff className="h-4 w-4 text-muted-foreground" />
    </div>
  );
}

export default function ExercisesPage() {
  const canEdit = useAuth().can("exercises.edit");
  const [featured, setFeatured] = useState<Exercise[]>([]);
  const [savedIds, setSavedIds] = useState<string[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [isSaving, setIsSaving] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(
    null,
  );

  const [search, setSearch] = useState("");
  const [results, setResults] = useState<Exercise[]>([]);
  const [isSearching, setIsSearching] = useState(false);

  const applyFeatured = useCallback(
    ({ data, error }: FeaturedResult) => {
      if (error) {
        setMessage({ ok: false, text: `Erreur de chargement : ${error.message}` });
      } else {
        const rows = (data ?? []) as Exercise[];
        setFeatured(rows);
        setSavedIds(rows.map((e) => e.id));
      }
      setIsLoading(false);
    },
    [],
  );

  useEffect(() => {
    let active = true;
    fetchFeatured().then((res) => active && applyFeatured(res));
    return () => {
      active = false;
    };
  }, [applyFeatured]);

  const refresh = () => {
    setIsLoading(true);
    setMessage(null);
    fetchFeatured().then(applyFeatured);
  };

  const term = search.trim().replace(/[%_,()]/g, " ");

  const onSearchChange = (value: string) => {
    setSearch(value);
    setIsSearching(value.trim().length >= 2);
  };

  // Debounced name search across the whole catalog
  useEffect(() => {
    if (term.length < 2) return;
    const timer = setTimeout(async () => {
      const { data } = await supabase
        .from("exercises")
        .select(COLUMNS)
        .ilike("name", `%${term}%`)
        .not("gif_url", "is", null)
        .order("name", { ascending: true })
        .limit(30);
      setResults((data ?? []) as Exercise[]);
      setIsSearching(false);
    }, 300);
    return () => clearTimeout(timer);
  }, [term]);

  const featuredIds = useMemo(() => new Set(featured.map((e) => e.id)), [featured]);
  const isDirty =
    featured.length !== savedIds.length ||
    featured.some((e, i) => e.id !== savedIds[i]);

  const move = (index: number, delta: number) => {
    setFeatured((prev) => {
      const target = index + delta;
      if (target < 0 || target >= prev.length) return prev;
      const next = [...prev];
      [next[index], next[target]] = [next[target], next[index]];
      return next;
    });
  };

  const remove = (id: string) =>
    setFeatured((prev) => prev.filter((e) => e.id !== id));

  const add = (exercise: Exercise) =>
    setFeatured((prev) =>
      prev.some((e) => e.id === exercise.id) ? prev : [...prev, exercise],
    );

  const save = async () => {
    setIsSaving(true);
    setMessage(null);
    const { error } = await supabase.rpc("set_featured_exercises", {
      p_ids: featured.map((e) => e.id),
    });
    if (error) {
      setMessage({
        ok: false,
        text:
          error.code === "42501"
            ? "Votre compte n'est pas autorisé à modifier les exercices."
            : `Erreur d'enregistrement : ${error.message}`,
      });
    } else {
      setSavedIds(featured.map((e) => e.id));
      setMessage({ ok: true, text: "Liste enregistrée. Visible dans l'app." });
    }
    setIsSaving(false);
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-foreground flex items-center gap-2">
            <Star className="h-7 w-7 text-lime" />
            Exercices mis en avant
          </h1>
          <p className="text-sm text-muted-foreground mt-1">
            Ces exercices apparaissent en premier dans l&apos;app, dans cet ordre,
            quand l&apos;utilisateur ajoute un exercice.
          </p>
        </div>
        <div className="flex gap-2 self-start sm:self-auto">
          <Button
            variant="outline"
            onClick={refresh}
            disabled={isLoading || isSaving}
            className="gap-2"
          >
            <RefreshCw className={`h-4 w-4 ${isLoading ? "animate-spin" : ""}`} />
            {isDirty ? "Annuler" : "Actualiser"}
          </Button>
          <Button
            onClick={save}
            disabled={!canEdit || !isDirty || isSaving}
            className="gap-2"
          >
            <Save className="h-4 w-4" />
            {isSaving ? "Enregistrement…" : "Enregistrer"}
          </Button>
        </div>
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

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        {/* Featured list */}
        <div className="rounded-2xl border border-border/60 bg-card p-5">
          <div className="mb-4 flex items-center justify-between">
            <h2 className="font-semibold text-foreground">
              Liste actuelle ({featured.length})
            </h2>
            {isDirty && (
              <span className="rounded-full border border-amber/30 bg-amber/15 px-2.5 py-0.5 text-xs text-amber">
                Non enregistré
              </span>
            )}
          </div>

          {isLoading ? (
            <p className="text-sm text-muted-foreground">Chargement…</p>
          ) : featured.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              Aucun exercice mis en avant. Ajoutez-en depuis la recherche.
            </p>
          ) : (
            <ol className="space-y-2">
              {featured.map((exercise, index) => (
                <li
                  key={exercise.id}
                  className="flex items-center gap-3 rounded-xl border border-border/60 bg-background p-2"
                >
                  <span className="w-6 text-center text-sm font-bold text-muted-foreground">
                    {index + 1}
                  </span>
                  <Thumb src={exercise.gif_url} />
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-medium text-foreground">
                      {capitalize(exercise.name)}
                    </p>
                    <p className="truncate text-xs text-muted-foreground">
                      {[exercise.body_part, exercise.equipment]
                        .filter(Boolean)
                        .join(" · ")}
                    </p>
                  </div>
                  <Button
                    variant="ghost"
                    size="icon"
                    aria-label="Monter"
                    disabled={index === 0}
                    onClick={() => move(index, -1)}
                  >
                    <ArrowUp className="h-4 w-4" />
                  </Button>
                  <Button
                    variant="ghost"
                    size="icon"
                    aria-label="Descendre"
                    disabled={index === featured.length - 1}
                    onClick={() => move(index, 1)}
                  >
                    <ArrowDown className="h-4 w-4" />
                  </Button>
                  <Button
                    variant="ghost"
                    size="icon"
                    aria-label="Retirer"
                    onClick={() => remove(exercise.id)}
                  >
                    <X className="h-4 w-4 text-danger" />
                  </Button>
                </li>
              ))}
            </ol>
          )}
        </div>

        {/* Search to add */}
        <div className="rounded-2xl border border-border/60 bg-card p-5">
          <h2 className="mb-4 font-semibold text-foreground">Ajouter un exercice</h2>
          <div className="relative mb-4">
            <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={search}
              onChange={(e) => onSearchChange(e.target.value)}
              placeholder="Rechercher (en anglais) : bench press, squat, curl…"
              className="pl-9"
            />
          </div>

          {term.length < 2 ? (
            <p className="text-sm text-muted-foreground">
              Tapez au moins 2 lettres. Les noms sont en anglais dans la base.
            </p>
          ) : isSearching ? (
            <p className="text-sm text-muted-foreground">Recherche…</p>
          ) : results.length === 0 ? (
            <p className="text-sm text-muted-foreground">Aucun résultat.</p>
          ) : (
            <ul className="space-y-2">
              {results.map((exercise) => {
                const already = featuredIds.has(exercise.id);
                return (
                  <li
                    key={exercise.id}
                    className="flex items-center gap-3 rounded-xl border border-border/60 bg-background p-2"
                  >
                    <Thumb src={exercise.gif_url} />
                    <div className="min-w-0 flex-1">
                      <p className="truncate font-medium text-foreground">
                        {capitalize(exercise.name)}
                      </p>
                      <p className="truncate text-xs text-muted-foreground">
                        {[exercise.body_part, exercise.equipment]
                          .filter(Boolean)
                          .join(" · ")}
                      </p>
                    </div>
                    <Button
                      variant={already ? "ghost" : "outline"}
                      size="sm"
                      disabled={already}
                      onClick={() => add(exercise)}
                      className="gap-1"
                    >
                      {already ? (
                        <>
                          <Star className="h-4 w-4 text-lime" /> Déjà ajouté
                        </>
                      ) : (
                        <>
                          <Plus className="h-4 w-4" /> Ajouter
                        </>
                      )}
                    </Button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </div>
    </div>
  );
}
