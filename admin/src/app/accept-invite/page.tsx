"use client";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { supabase } from "@/lib/supabase";
import { Loader2 } from "lucide-react";
import Image from "next/image";
import { useState } from "react";

// Landing page of the invite email: Supabase signs the person in from the
// link (detectSessionInUrl), they choose a password, then become active.
export default function AcceptInvitePage() {
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (password.length < 8) {
      setError("Le mot de passe doit faire au moins 8 caractères.");
      return;
    }
    if (password !== confirm) {
      setError("Les deux mots de passe ne correspondent pas.");
      return;
    }
    setBusy(true);
    const {
      data: { session },
    } = await supabase.auth.getSession();
    if (!session) {
      setError("Lien d'invitation invalide ou expiré. Demandez une nouvelle invitation.");
      setBusy(false);
      return;
    }
    const { error: updateError } = await supabase.auth.updateUser({ password });
    if (updateError) {
      setError(updateError.message);
      setBusy(false);
      return;
    }
    await supabase.rpc("accept_admin_invite");
    // Full reload so the auth context picks up the now-active membership
    window.location.href = "/dashboard";
  };

  return (
    <div className="relative flex min-h-svh items-center justify-center overflow-hidden bg-background">
      <div className="pointer-events-none absolute -top-40 left-1/2 h-125 w-175 -translate-x-1/2 rounded-full bg-lime/5 blur-[120px]" />

      <div className="relative z-10 w-full max-w-md px-8">
        <div className="mb-12 flex flex-col items-center">
          <Image src="/Logo.png" alt="Hylift" width={96} height={96} className="mb-6" priority />
          <h1 className="text-3xl font-bold tracking-tight text-white">Bienvenue</h1>
          <p className="mt-2 text-base text-muted-foreground">
            Choisissez votre mot de passe pour accéder au back office.
          </p>
        </div>

        <form onSubmit={handleSubmit} className="space-y-6">
          <div className="space-y-2">
            <Label htmlFor="password">Mot de passe</Label>
            <Input
              id="password"
              type="password"
              autoComplete="new-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="confirm">Confirmer le mot de passe</Label>
            <Input
              id="confirm"
              type="password"
              autoComplete="new-password"
              value={confirm}
              onChange={(e) => setConfirm(e.target.value)}
            />
          </div>
          {error && <p className="text-sm text-danger">{error}</p>}
          <Button type="submit" className="w-full" disabled={busy || !password}>
            {busy && <Loader2 className="h-4 w-4 animate-spin" />}
            Activer mon compte
          </Button>
        </form>
      </div>
    </div>
  );
}
