"use client";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useAuth } from "@/contexts/auth-context";
import { supabase } from "@/lib/supabase";
import { useState } from "react";
import { FeedbackBanner, type Feedback } from "./feedback";

export function AccountTab() {
  const { user } = useAuth();
  const [email, setEmail] = useState(user?.email ?? "");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<Feedback>(null);

  const changeEmail = async () => {
    setBusy(true);
    setFeedback(null);
    const { error } = await supabase.auth.updateUser({ email: email.trim() });
    setFeedback(
      error
        ? { ok: false, text: error.message }
        : {
            ok: true,
            text: "Un email de confirmation a été envoyé aux deux adresses.",
          },
    );
    setBusy(false);
  };

  const changePassword = async () => {
    if (password.length < 8) {
      setFeedback({ ok: false, text: "Le mot de passe doit faire au moins 8 caractères." });
      return;
    }
    if (password !== confirm) {
      setFeedback({ ok: false, text: "Les deux mots de passe ne correspondent pas." });
      return;
    }
    setBusy(true);
    setFeedback(null);
    const { error } = await supabase.auth.updateUser({ password });
    if (error) {
      setFeedback({ ok: false, text: error.message });
    } else {
      setPassword("");
      setConfirm("");
      setFeedback({ ok: true, text: "Mot de passe modifié." });
    }
    setBusy(false);
  };

  return (
    <div className="space-y-6">
      <FeedbackBanner feedback={feedback} />

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <div className="rounded-2xl border border-border/60 bg-card p-5 space-y-4">
          <h2 className="font-semibold text-foreground">Profil</h2>
          <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-2 text-sm">
            <dt className="text-muted-foreground">Nom</dt>
            <dd className="text-foreground">{user?.name}</dd>
            <dt className="text-muted-foreground">Rôle</dt>
            <dd className="text-foreground">{user?.role}</dd>
          </dl>

          <div className="space-y-2 pt-2">
            <Label htmlFor="email">Email</Label>
            <div className="flex gap-2">
              <Input
                id="email"
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
              />
              <Button
                variant="outline"
                onClick={changeEmail}
                disabled={busy || !email.trim() || email.trim() === user?.email}
              >
                Modifier
              </Button>
            </div>
          </div>
        </div>

        <div className="rounded-2xl border border-border/60 bg-card p-5 space-y-4">
          <h2 className="font-semibold text-foreground">Mot de passe</h2>
          <div className="space-y-2">
            <Label htmlFor="password">Nouveau mot de passe</Label>
            <Input
              id="password"
              type="password"
              autoComplete="new-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="confirm">Confirmer</Label>
            <Input
              id="confirm"
              type="password"
              autoComplete="new-password"
              value={confirm}
              onChange={(e) => setConfirm(e.target.value)}
            />
          </div>
          <Button onClick={changePassword} disabled={busy || !password}>
            Changer le mot de passe
          </Button>
        </div>
      </div>
    </div>
  );
}
