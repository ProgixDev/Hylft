import { supabase } from "@/lib/supabase";

// NestJS server: holds the Supabase service key for auth-admin actions
// (invites, bans, deletions) that must never run in the browser.
const API_BASE_URL =
  process.env.NEXT_PUBLIC_API_BASE_URL ?? "https://hylft.onrender.com/api";

export async function adminApi<T = unknown>(
  path: string,
  init: { method?: string; body?: unknown } = {},
): Promise<T> {
  const {
    data: { session },
  } = await supabase.auth.getSession();

  const res = await fetch(`${API_BASE_URL}${path}`, {
    method: init.method ?? "GET",
    headers: {
      "Content-Type": "application/json",
      ...(session ? { Authorization: `Bearer ${session.access_token}` } : {}),
    },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });

  const text = await res.text();
  const data = text ? JSON.parse(text) : null;
  if (!res.ok) {
    const message = Array.isArray(data?.message)
      ? data.message.join(", ")
      : (data?.message ?? `Erreur ${res.status}`);
    throw new Error(message);
  }
  return data as T;
}
