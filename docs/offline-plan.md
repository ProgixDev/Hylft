# Offline mode — engineering plan

**Status:** proposal, revision 2 · **Date:** 14/12/2026 · **Scope:** `mobile/` (Expo app), small changes in `server/`, one migration

Athletes train in gyms with weak or no signal. Training must never depend on the
network, and nothing the athlete enters may ever be lost.

> **Revision 2** fixes the review findings of rev. 1: routine completion is now one
> atomic database call (4.6), Android storage limits are budgeted (4.9),
> assumptions were checked against the code and the production schema (section 2),
> Health / notification / exercise-detail cases are covered (4.5, 4.10), error
> tracking is part of the plan (4.11), and the estimate is re-based (section 5).

---

## 1. Goals and non-goals

### In scope (offline)

| # | Feature | Offline behaviour |
|---|---|---|
| F1 | Run a workout (sets, timer, rest, notes) | Fully offline, survives the app being killed |
| F2 | Finish and save the workout | Saved on the phone at once, sent to the server when possible |
| F3 | Start a routine | Works for every routine the user owns (cached) |
| F4 | Choose an exercise | Featured, recent and routine exercises + local search over them; exercise detail for those |
| F5 | Exercise images | GIFs already seen (and pre-downloaded ones) display offline |
| F6 | Workout history, profile, stats | Read-only, last known data + pending workouts |
| F7 | Log a meal from recent foods | Saved on the phone at once, sent when possible |

### Out of scope (stay online, clearly disabled offline)

Full-catalog exercise search and filters, food search, barcode scan, creating or
editing routines, social / explore / notifications, payments, account settings,
deleting already-synced items, first launch / first sign-in.

### Quality bar (acceptance criteria for the whole project)

1. **Zero data loss.** A finished workout or logged meal is on disk before the UI
   says "saved". Killing the app, rebooting the phone or staying offline for days
   loses nothing.
2. **Exactly-once on the server.** Retries never create duplicate workouts or
   meals, and never count a routine as completed twice — or zero times.
3. **"Lie-fi" is handled.** Gyms often show full Wi-Fi/4G bars with no real
   throughput. The app must behave as offline when requests hang, not only when
   the OS reports "no connection".
4. **The user always knows the state.** Offline banner, "waiting to sync" badge
   on pending items, "last updated" on cached screens. No silent failures — for
   the user (UI) or for us (error tracking).
5. **Being offline never signs the user out.**
6. **Online behaviour does not regress** and old app versions keep working
   against the updated server.

---

## 2. Current state (audit, 14/12/2026)

### 2.1 Verified facts

| Fact | Source | Consequence for the design |
|---|---|---|
| `workout_logs.id` is `text`, no default | production schema (`information_schema`) | Client-generated UUIDs fit, no column change |
| `alimentation_meals.id` is `text`, no default | production schema | Same |
| Both ids are generated in the server (`Date.now().toString(36) + random`) | `health.service.ts:104`, `nutrition.service.ts:25` | Server must accept an optional client id |
| `routines.times_completed` is `integer default 0` | production schema | Atomic `+ 1` in SQL is possible |
| App never writes to Apple Health / Health Connect; it only **reads** them, then posts a daily snapshot | `HealthContext.tsx:229-251`, `healthService.ts` | No Health write to queue; only the refresh must tolerate offline |

### 2.2 Problems found

| Area | Today | Offline consequence |
|---|---|---|
| Finish workout (`contexts/ActiveWorkoutContext.tsx:287`, `:791`) | `api.addWorkout` in `try/catch` → `console.warn`, then `setActiveWorkout(null)` | **Workout silently deleted** without network. Critical. |
| Routine completion (`ActiveWorkoutContext.tsx:827`) | Separate `POST /routines/:id/completed`; server does read-then-write (`routines.service.ts:165`) | Not idempotent, racy; retry double-counts |
| Session restore (`contexts/AuthContext.tsx:126-166`) | Any `getSession()` error other than "invalid refresh token" is re-thrown, then `catch → setSession(null)` | **Offline with an expired token (> 1 h) = user appears signed out** |
| Auto-login (`AuthContext.tsx:49-50, 148-160`) | Hard-coded e-mail + password of a real account, used whenever no session exists, not limited to `__DEV__` | **Security issue, independent of offline**: every install without a session signs into that account, and the password ships in the app bundle. Must be removed and the password changed (Phase 0). |
| Active workout state | React state only | Lost if iOS kills the app mid-session |
| Workout timer (`ActiveWorkoutContext.tsx:183`) | `setInterval` adds `+1` per tick | Duration stops in background → wrong duration |
| Workout notification (`ActiveWorkoutContext.tsx:224`) | Shown from in-memory `guidedPlayer` | Not re-shown after the app is killed and restored |
| Workout date | `new Date().toISOString().split("T")[0]` | UTC date: an evening workout can land on the wrong day |
| History ordering (`health.service.ts`) | `order by created_at` | A workout synced days later would appear at the top |
| Read caches (`exerciseDbApi.ts`, `preloadCache.ts`) | In-memory `Map`, 10 min TTL | Empty after every app restart |
| Nutrition (`contexts/NutritionContext.tsx`) | "Source of truth is the server. No AsyncStorage" | Logging a meal offline throws |
| Recent foods (`services/foodHistoryCache.ts`) | Already in AsyncStorage per user, max 20 items | ✅ Reusable |
| Images | Mixed `expo-image` (10 files) and RN `<Image>` (34 files) | RN `Image` has no reliable disk cache |
| `authFetch` (`services/api.ts:22`) | No timeout | Hangs on lie-fi; Render cold start can take ~50 s |
| Tooling | No NetInfo, React Query, Jest or Sentry | To add |

### 2.3 Still to verify on a device (Phase 0 spike, ½ day)

- `expo-image` `Image.prefetch(urls, { cachePolicy: "disk" })` keeps **animated
  GIFs** on disk and plays them offline, on iOS **and** Android.
- `supabase.auth.getSession()` behaviour offline with an expired access token:
  error type returned (`AuthRetryableFetchError` expected) and whether the stored
  session is kept.
- Real size of the persisted data for a heavy user (100+ workouts, 20 routines).

If the GIF prefetch does not work on one platform, fall back to downloading the
files with `expo-file-system` into `documentDirectory/exercise-media/` and
pointing `expo-image` at the local file.

---

## 3. Architecture

```
            ┌──────────────── UI (screens) ────────────────┐
            │  reads                          writes       │
            ▼                                   ▼           │
   React Query cache ◄── persisted ──┐   Outbox (sync queue) │
   (allow-listed queries) AsyncStorage│  AsyncStorage        │
            │                        │        │              │
            │  merge: server rows ∪ pending outbox items     │
            ▼                                 ▼              │
        authFetch (timeout, typed errors) ── SyncEngine ─────┘
                         │                  triggers: enqueue, reconnect,
                         ▼                  app foreground, app start, backoff
                 NestJS API → Postgres RPC (idempotent, atomic)
```

Three building blocks, each small and testable on its own:

1. **Network layer:** `authFetch` with timeout and typed errors + `useNetworkStatus`.
2. **Outbox:** a durable queue of pending writes, drained by a `SyncEngine`.
3. **Persisted read cache:** TanStack Query with an AsyncStorage persister,
   limited to an allow-list of queries.

### Key decisions

| Decision | Choice | Why / alternatives rejected |
|---|---|---|
| Local storage | **AsyncStorage** (already installed), within the budget of 4.9 | Data volume is small. MMKV is faster but adds a native module for no real gain at this size. SQLite is overkill: no local querying beyond simple filters. |
| Read cache | **`@tanstack/react-query`** + AsyncStorage persister | Stale-while-revalidate, refetch on reconnect, retries and persistence; replaces ad-hoc `useEffect` fetches. |
| Write path | **Outbox pattern** with client-generated ids | Only way to guarantee exactly-once over unreliable networks. |
| Idempotency | **Client UUID v4 as row id**; insert done in one Postgres function with `ON CONFLICT (id) DO NOTHING` | Ids are already `text`; no idempotency-key table needed. |
| Atomicity | **One RPC per write** (`log_workout`, `log_meal`) that inserts and applies side effects in one transaction | supabase-js has no client transactions; two calls can half-succeed (rev. 1 flaw). |
| Conflicts | **None by design** | Offline writes are only creates, and deletes of still-pending items. |
| Connectivity | **NetInfo as a hint, request results as truth** | `isInternetReachable` is unreliable on captive / weak networks. |
| Error tracking | **Sentry (`@sentry/react-native`)** | Required by quality bar #4; sync failures on users' phones are otherwise invisible. |

---

## 4. Detailed design

### 4.1 Network layer — `services/api.ts`, new `services/network.ts`

- `authFetch` gets an `AbortController` timeout: **15 s** for reads, **30 s** for
  outbox writes (Render cold start).
- Typed errors:
  - `NetworkError` (no connection, timeout, DNS) → retryable
  - `HttpError { status }` → `5xx`, `408`, `429` retryable; `401` → refresh session then retry once; other `4xx` → permanent
  - `AuthMissingError` (no session) → wait, never drop data
- `useNetworkStatus()` combines NetInfo with the last request result
  (`online | offline | unknown`). Any `NetworkError` flips to `offline`; any
  success flips back to `online`.
- `<OfflineBanner />` in the root layout: "Hors ligne — vos données sont
  enregistrées sur le téléphone" + pending count.

### 4.2 Active workout persistence (F1) — `ActiveWorkoutContext.tsx`

- Persist `{ version, userId, activeWorkout, guidedPlayer, isPaused, timing }` under
  `@hylift_active_workout_v1:<userId>`.
  - Write **debounced 500 ms** on every change, **flushed immediately** on
    `AppState → background/inactive`.
  - Storage errors are logged (Sentry), never crash the session.
- **Timer from wall clock, not ticks.** Store `startedAt`, `pausedAt`,
  `pausedTotalMs`; `duration = now − startedAt − pausedTotalMs`. The interval only
  re-renders. Rest timers use `restEndsAt`.
- **Restore on launch:** reopen the stored workout (minimised sheet) with its true
  elapsed time, and **re-show the workout notification** from the restored
  `guidedPlayer`. Older than 12 h → ask "Reprendre / Terminer / Abandonner".
- Clear the stored workout **only after** the finished workout is in the outbox.

### 4.3 Outbox and SyncEngine (F2, F7) — new `services/outbox.ts`, `services/syncEngine.ts`

**Item shape**

```ts
type OutboxItem = {
  id: string;            // = the row id sent to the server (UUID v4)
  userId: string;        // never sync one user's data with another's token
  type: "workout.create" | "meal.create";
  payload: unknown;      // exact request body, already validated
  createdAt: string;     // ISO, when the user did the action
  attempts: number;
  nextAttemptAt: number; // epoch ms, for backoff
  lastError?: string;
  status: "pending" | "failed"; // failed = permanent 4xx, needs user action
};
```

**Rules**

- Storage key `@hylift_outbox_v1:<userId>`; one JSON array, all mutations through a
  **single async mutex**.
- `enqueue()` resolves only after the AsyncStorage write succeeds; the UI says
  "saved" after that, not before.
- **FIFO, one item at a time.**
- **Triggers:** after `enqueue`, NetInfo reconnect, `AppState → active`, app start
  (after auth is restored), backoff timer.
- **Backoff:** `min(5 min, 2 s × 2^attempts)` ± 20 % jitter. No max attempts for
  retryable errors — data is never dropped automatically.
- **Permanent errors:** mark `failed`, stop retrying, show in a "Problème de
  synchronisation" sheet ("Réessayer" / "Supprimer" with confirmation), report to
  Sentry with the item type and status code (no payload content).
- **Deleting a pending meal** removes its `meal.create` item; nothing is sent.
- **Sign-out with pending items:** warn ("N séances pas encore envoyées") — sync
  first or explicitly discard.
- After each success: invalidate the matching queries (`workouts`, `routines`,
  `profileStats`, `nutritionDaily`) and call `refreshHealthToday()` (see 4.10).

**Finish workout flow** (replaces `try/catch → console.warn`)

1. Build payload with `id = uuid()`, **local** date (`yyyy-MM-dd` from local time),
   `start_time`, `end_time`, `routine_id`.
2. `await outbox.enqueue({ type: "workout.create", ... })`.
3. Clear the persisted active workout, dismiss the notification, show completion.
4. `syncEngine.kick()` — online users are synced within a second, as today.
5. If step 2 fails (disk full): keep the active workout, show an error, report it.

The app no longer calls `api.incrementRoutineCompleted` (see 4.6).

### 4.4 Persisted read cache (F3, F6) — TanStack Query

- `QueryClient` with `networkMode: "offlineFirst"`, `gcTime: 7 days`; persister
  `maxAge: 7 days`, `buster` = app version, **throttled writes (1 s)**.
- **Only allow-listed queries are persisted** (`shouldDehydrateQuery`), each with
  a size cap (see 4.9). Everything else stays in memory.
- Keys include `userId`; cache cleared on sign-out.

| Query (persisted) | Source | Cap | Used by |
|---|---|---|---|
| `routines` | `api.getRoutines` | all | `(tabs)/workout.tsx`, `routines/index.tsx`, `home.tsx` |
| `routine/:id` | `api.getRoutine` | user's routines | `routines/[id].tsx`, workout player |
| `workoutsHistory` (infinite) | `api.getWorkoutsHistory` | **first 2 pages (40)** | `TrainingHistoryView.tsx` |
| `workoutsRange` | `api.getWorkoutsRange` | current + previous month | `home.tsx`, `profile.tsx` |
| `workoutDetail/:id` | `api.getWorkoutDetail` | last 20 opened | history detail |
| `profile`, `userStats` | `api.getProfile`, `api.getUserStats` | 1 | `profile.tsx` (replaces `preloadCache.ts`) |
| `exercisePRs` | `api.getExercisePRs` | per exercise, last 100 | workout player (offline: last known, or hidden) |
| `nutritionDaily/:date` | `api.getDailySummary` | last 7 days | alimentation tab |

- **Pending items merged into reads:** history and calendar show
  `server rows ∪ pending workouts` (dedupe by `id`) with a "En attente de synchro"
  badge. Profile totals and streak add pending workouts.
- Cached screens show "Mis à jour il y a 2 h" when offline.

### 4.5 Exercises and images (F4, F5)

**Exercise data** — new `services/exerciseLibrary.ts`

- One local library `@hylift_exercises_v1` holding **full exercise records**
  (name, body part, equipment, target, instructions, GIF url) for:
  featured (30) ∪ recently used (last 50) ∪ exercises of cached routines.
  Capped at **300 records** (LRU on last use).
- Filled from: featured list fetch, exercise picker selections, routine detail
  fetches, finished workouts.
- Offline, the picker shows those lists and **searches locally** by name
  (normalized, accent/case-insensitive). Filters and catalog search show
  "Disponible en ligne".
- **Exercise detail offline:** the detail screen reads the library first; if the
  record is missing, it shows the name with "Détails disponibles en ligne" instead
  of an error.

**Images**

- Exercise media standardised on **`expo-image`** with `cachePolicy="disk"`
  (picker, active workout sheet, workout player, routine detail, history).
- **Prefetch:** the 30 featured GIFs once per app version **on Wi-Fi only**; all
  GIFs of a routine when its detail opens; GIFs of exercises added to a workout.
- Placeholder icon when not cached — never a blank square.
- Validated by the Phase 0 spike (2.3); fallback is local files via `expo-file-system`.
- Some networks block `static.exercisedb.dev` (seen on 14/12). Out of scope; if it
  affects real users, mirror media to our own storage/CDN later.

### 4.6 Server changes — `server/` + one migration

1. **DTOs** `CreateWorkoutLogDto`, `CreateMealDto`: optional `id` (`@IsUUID('4')`).
   Absent → server generates as today (old app versions keep working).
2. **Migration — `log_workout(p_user_id uuid, p_row jsonb)`** (`security definer`,
   `execute` granted to `service_role` only), in **one transaction**:
   ```sql
   insert into workout_logs (...) values (...)
   on conflict (id) do nothing
   returning id into v_inserted;

   if v_inserted is not null and v_routine_id is not null then
     update routines set times_completed = times_completed + 1
     where id = v_routine_id and user_id = p_user_id;
   end if;

   if v_inserted is null then
     -- retry: return the existing row only if it belongs to this user
     select * into v_row from workout_logs where id = v_id and user_id = p_user_id;
     if not found then raise exception 'conflict' using errcode = '23505'; end if;
   end if;
   ```
   The routine is incremented **if and only if** the workout row is created, in
   the same transaction: no double count, no lost count.
3. **`log_meal`** — same pattern without side effect (could stay a plain
   `upsert … ignoreDuplicates` + ownership check; an RPC keeps both paths uniform).
4. `health.service.ts#addWorkout` and `nutrition.service.ts#addMeal` call the RPCs;
   `23505` → `409 Conflict`; existing row → `200` with the row.
5. `POST /routines/:id/completed` kept for old app versions, rewritten as an atomic
   `update … set times_completed = times_completed + 1`.
6. **History ordering:** `order by coalesce(start_time, created_at) desc` + index
   `(user_id, coalesce(start_time, created_at) desc)` in the same migration; the
   `before` cursor switches to that value.
7. **Old app versions** send `routine_id` *and* still call
   `POST /routines/:id/completed`. `log_workout` therefore only counts the
   routine when `p_count_routine` is true, which the server sets only when the
   app sent its own `id` (new versions). Otherwise every routine would be
   counted twice for users who have not updated.
8. Session-level idempotency: the app fixes the workout's UUID when the session
   starts, so saving the same session twice (e.g. app killed on the summary
   screen and restored) can never create two workouts.
9. Migration applied to production **only with explicit approval**, server deployed
   **before** the app build.

### 4.7 Meals from recent foods (F7) — `NutritionContext.tsx`

- `addMeal` builds the row with `id = uuid()`, enqueues `meal.create`, inserts it
  optimistically into `meals` and the daily totals.
- Daily summary shown = cached server summary + pending meals of that day.
- Recent foods already work offline; ensure each stored item carries everything
  `addMeal` needs (calories, macros, serving) so logging needs no network.
- Food search / scan buttons show "Disponible en ligne" offline.
- Deleting a pending meal cancels it; deleting a synced meal offline is disabled.

### 4.8 Auth while offline — `contexts/AuthContext.tsx`

- **Remove the hard-coded auto-login** (e-mail + password in the bundle). If a
  dev shortcut is still wanted, read it from `EXPO_PUBLIC_*` env vars under
  `__DEV__` only. **Change that account's password** — it has shipped in builds.
- **Session restore:** only an *invalid refresh token* signs the user out. Any
  network / retryable error (`AuthRetryableFetchError`, fetch failure, timeout)
  keeps the stored session and user, marks the app offline, and lets
  `autoRefreshToken` retry on reconnect. Exact error shape confirmed in the
  Phase 0 spike.
- Outbox on `401` → `supabase.auth.refreshSession()` → retry once; if the refresh
  fails for network reasons, the item stays pending.
- Cached profile lets the app open fully offline.

### 4.9 Storage budget (Android limits)

AsyncStorage on Android is SQLite-backed with a **6 MB total default** and rows
above **~2 MB fail to read** (CursorWindow limit). The design stays well under both:

| Key | Expected size | Hard cap |
|---|---|---|
| Offline copies of read requests (history, profile, nutrition…) | 200–600 KB | **1.5 MB**, oldest dropped first; 200 KB per answer |
| React Query persisted cache (routines, records) | 50–150 KB | 7 days |
| Exercise catalog (all 1,500, no instructions) | ~420 KB in 4 keys | — |
| Outbox | ~5 KB per workout | warn in UI above 200 items |
| Active workout | < 50 KB | — |
| Existing keys (settings, food history, onboarding…) | < 200 KB | — |
| **Total** | **≈ 1–1.6 MB** | **< 3 MB** |

- Persister serialises to **one key per query** (custom persister on
  `createAsyncStoragePersister` with per-query keys), not one giant blob, so no
  single row nears 2 MB.
- Additionally raise the Android limit with `AsyncStorage_db_size_in_MB=20` in
  `android/gradle.properties` (via a config plugin, since `android/` is generated)
  as a safety margin — not as the plan.
- A dev-only screen in `app/dev/` shows sizes per key to check the budget.

### 4.10 Health refresh and notifications

- `refreshHealthToday()` reads Apple Health / Health Connect locally and then
  calls the API. Offline it must **not throw into the finish flow**: wrap it,
  skip the API part when offline, and call it again after a successful sync.
- Calories shown for today = cached server workouts + pending workouts.
- `upsertHealthSnapshot` stays best-effort (recomputed on the next refresh),
  not queued.
- Workout notification: re-shown on restore (4.2), dismissed on finish/abandon.

### 4.11 Observability

- Add `@sentry/react-native` (Expo plugin), release = app version, environment =
  `production` / `development`.
- Capture: outbox `failed` items, storage write errors, session-restore errors,
  sync batch duration and pending count at app start (as breadcrumbs / metrics).
- **No personal data** in events: no payloads, no e-mail; user id hashed.
- Server: log `409` / RPC errors on the workout and meal endpoints.

---

## 5. Delivery plan

Each phase is shippable on its own and leaves the app better than before.

### Phase 0 — Foundations and spike (≈ 1.5–2 days)

- [x] **Security:** remove hard-coded auto-login
- [ ] Change the password of that account (it is still in git history: commits `04dc51a`, `21700cb`)
- [ ] Spike (2.3): GIF disk prefetch on both platforms, `getSession` offline errors, data sizes
- [x] Add `@react-native-community/netinfo`, `@tanstack/react-query`,
      `@tanstack/react-query-persist-client`, `@tanstack/query-async-storage-persister`,
      `expo-crypto`, `jest-expo` — `@sentry/react-native` waits for the account (open question 4)
- [x] `authFetch`: timeout + typed errors + one 401 refresh-and-retry
- [x] `useNetworkStatus` + `<OfflineBanner />`
- [x] `QueryClient` + per-query persister + allow-list (`meta.persist`), refetch on reconnect / foreground, cleared on sign-out
- [x] AuthContext: never sign out on network errors
- [ ] Sentry wired, test event received

### Phase 1 — No more lost workouts (≈ 2–2.5 days) · F1, F2 · **highest priority**

- [x] Migration: `log_workout`, `log_meal`, atomic routine increment, history index (`sort_at`) — tested locally (`supabase/tests/run-offline-tests.sh`, 13 tests) and **applied to production on 14/12** (checked: 32 workouts and 43 meals unchanged, functions callable by the server only, test call rolled back)
- [x] Server: optional `id`, RPC calls, `409`, ordering + cursor (DB behaviour covered by the SQL tests; the server has no test suite)
- [ ] Deploy server (backward compatible) **before** the app build
- [x] Outbox + SyncEngine + unit tests
- [x] Finish workout (free + guided) through the outbox; stop calling `incrementRoutineCompleted` (the free-workout sheet had its own fire-and-forget save: now uses the context)
- [x] Active workout persisted + wall-clock timer + restore + notification re-show (stale > 12 h: "Reprendre / Abandonner")
- [x] Local date for `date` (also Health / Nutrition "today"); `refreshHealthToday` was already failure-tolerant, now also re-run after each sync
- [x] Pending workouts in history with badge

#### Review of phases 0 and 1 (14/12) — fixed

| Found | Fix |
|---|---|
| App start took up to **30 s** offline with an expired token (supabase retries the refresh inside `getSession()`); token is always expired after 1 h, so this is the normal gym case | Session read from the phone first, app opens at once; `getSession()` continues in the background |
| Every API call waited the same way | `getSession()` bounded to 8 s (2 s when already offline); instant failure when the OS reports no network |
| Offline banner could stay forever (status only went back online after a successful request) | OS "network back" event sets online; `/healthz` probe every 20 s while offline |
| After reconnecting, a pending workout could wait up to 5 min (backoff) | Reconnect and app foreground send at once |
| One item failing with a server error blocked every later item | Only "no answer" stops the run; a server error backs off that item alone |
| Unexpected error marked an item "failed" although nothing was refused | Only an explicit 4xx is final; everything else is retried |
| `exercises: null` was stored as JSON `null` instead of SQL `NULL` | `nullif(...)` in `log_workout` + test |
| Rest timer that ended while the app was closed rang on restore | Dropped on restore |
| Session resumed after > 12 h counted all those hours | Clock frozen at the last save, restored paused |
| Expired cached queries were never deleted (AsyncStorage has no `entries()`) | Storage adapter with `entries()` |
| Nutrition screens mixed local and UTC "today" | All nutrition day keys use the local date |
| Signed-out users flashed the home tab before the redirect | `index.tsx` routes them directly |

**Known gaps, by design until later phases**

- No screen yet to retry or delete a "failed" item (Phase 3); it stays on the phone with its badge.
- Sign-out with pending items is not blocked yet (Phase 3); the queue stays on the phone for that user.
- Weight, body-measurement and profile screens still compute "today" in UTC (not part of offline scope).
- The sign-in / sign-up flow was never reached while auto-login existed: **test it on a device**.
- **Nothing here has run on a device yet.**

### Phase 2 — Routines, exercises, images (≈ 2–2.5 days) · F3, F4, F5

- [x] Routines (mine, back-office programs, detail) via React Query, persisted; refreshed after edits and after each sync
- [x] **Whole exercise catalog on the phone** instead of a 300-record library (see below); offline list, search and filters
- [x] One `<ExerciseGif>` component for all exercise media (placeholder instead of a blank square, retries when back online); prefetch of featured (Wi-Fi) and routine GIFs
- [x] Last-known PRs in the workout player, merged with workouts still waiting to sync
- [ ] **Device check** (cannot be done from here): GIFs prefetched then shown offline on iOS and Android; iOS image cache drops entries after about a week — if that hurts in practice, store the files ourselves (`exerciseGifSource()` is the single place to change)

**Design change vs revision 2 — full catalog.** The catalog is only 1,500
exercises: 420 KB without the `instructions` text (which the app never shows).
So the phone keeps all of it (`services/exerciseCatalog.ts`, 4 keys of about
110 KB, refreshed weekly through the new `GET /exercises/catalog`) and the
picker works fully offline — list, search, body-part and equipment filters —
with **no change to the picker screen**: `exerciseDbApi.ts` answers from the
phone whenever the server cannot be reached. The server stays the source when
online. Offline search also matches the French name shown in the app, which
the server search does not.

**Found on the way**

- The cache library's own "refresh after restore" throws an uncaught error
  when offline. Replaced by `restoreThenRefresh` in `queryClient.ts`; the
  restart / offline / refresh behaviour is covered by tests.
- `GET /exercises/body-parts` and `/equipments` read every row without paging;
  if PostgREST caps answers at 1,000 rows (its default), values that only
  appear in the last 500 exercises would be missing. Not verified, not changed.

### Phase 3 — History, profile, meals (≈ 1.5–2 days) · F6, F7

- [x] History, ranges, detail, profile, stats, today's health and daily nutrition readable offline, with a "last updated" line on history, nutrition and profile
- [x] Meals: id fixed on the phone, outbox `meal.create`, totals right immediately, a pending meal can be cancelled
- [x] Pending workouts counted in today's totals, the home week strip and the profile period stats
- [x] "Problème de synchronisation" list (retry / delete) behind a red pill; offline pill shows how many items wait
- [x] Sign-out: warning with the number of unsent items (they stay on the phone for that account)
- [x] Developer storage screen (`/dev/storage`); Android storage cap raised to 20 MB (`plugins/withAsyncStorageSize.js`, checked with `expo prebuild`)

**Design change vs revision 2 — fallback at the request layer.** Instead of
converting each screen to React Query, 19 read requests in `services/api.ts`
go through `cachedGet`: the server answers when it can, the last answer saved
on the phone (`services/offlineCopy.ts`) is used when it cannot. Screens are
unchanged, so they behave exactly as before online. Copies are per user, expire
after 7 days, are capped at 200 KB each and 1.5 MB in total (oldest dropped
first) and are wiped on sign-out. React Query stays for routines and records.

After an item syncs, `syncRefresh.ts` re-reads the lists it belongs to, so the
copies on the phone include it the next time the app opens offline.

**Water, weight and notes (added 15/12).** They also go through the outbox,
as a `daily.upsert` item: one per day, always holding the latest values
(`outbox.upsert`). An item changed while its previous values are being sent
stays in the queue (`rev`) and goes out again, so the last value always wins.
The screen shows the server's values with the pending ones on top, including
after a reload or restart. This also fixes two existing defects: changing
water then weight within 400 ms sent only the weight, and a new note could be
sent as an empty list.

**Known gaps**

- A pending meal has no "waiting to sync" badge on the nutrition tab (pending
  workouts have one in the history).
- Deleting a workout or meal that is already on the server needs a connection
  (the app now says so instead of failing silently).
- Old history pages ("load more") are online only.

### Phase 4 — Hardening and release (≈ 1 day)

- [ ] Full test matrix (section 6) on a real iPhone and a real Android device
- [ ] Translations fr/en for all new strings
- [ ] New EAS build (native modules added) → TestFlight / internal testing
- [ ] Watch Sentry for one week of beta before production rollout

**Total: ≈ 8–10 working days.** Phases 0 + 1 (≈ 4 days) remove the data-loss and
sign-out risks on their own and can be released first.

---

## 6. Testing strategy

### Unit tests (Jest, `jest-expo`)

- Outbox: enqueue persists before resolving; FIFO; mutex under concurrent
  enqueues; backoff values; retryable vs permanent classification; cancel pending
  meal; per-user isolation; reload from storage after a simulated restart.
- Timer: correct across pause/resume and a simulated 10-minute background gap.
- Merge of server rows and pending items (dedupe by id).
- Persister: allow-list respected; history capped; per-query keys.
- Auth restore: network error keeps the session; invalid refresh token signs out.

### Server / database tests

- Same workout `id` twice → one row, routine `times_completed` +1 exactly once,
  second call `200` with the same row.
- Workout insert succeeds but the request "fails" client-side → retry → no
  double count (the rev. 1 failure case).
- Same `id` from another user → `409`, other user's row untouched.
- Request without `id` → behaves exactly as today.
- Routine owned by someone else in `routine_id` → workout saved, no increment.

### Manual test matrix (real devices)

| Scenario | Expected |
|---|---|
| Airplane mode: start routine → log sets → finish | Saved, badge "en attente", in history |
| Back online | Synced within seconds, badge gone, routine count +1 once |
| Kill the app mid-workout, reopen offline | Workout restored, correct time, notification back |
| Phone locked 20 min during workout | Duration includes those 20 min |
| Lie-fi (Network Link Conditioner "100% Loss" / "Very Bad Network") | No infinite spinner; banner after timeout; data saved |
| Server inserted the workout but response lost (timeout) | Retry returns existing row, no duplicate, count +1 once |
| Offline 2 days, token expired, app restarted | Still signed in; sync succeeds after reconnect |
| 5 workouts + 10 meals offline, then reconnect | All synced in order, no duplicates |
| Sign out with pending items | Warning shown, nothing lost silently |
| Log a meal from recent foods offline | Totals update, synced later |
| Open picker offline | Featured / recent / routine exercises with GIFs, local search, detail opens |
| Open an exercise never seen, offline | Name + "Détails disponibles en ligne", no error |
| Heavy account (100+ workouts, 20 routines), Android | Storage under budget, no read errors |
| Fresh install, first launch offline | Clear message: first launch needs a connection |
| Online, normal use | No visible change vs today |

---

## 7. Risks and mitigations

| Risk | Mitigation |
|---|---|
| AsyncStorage write fails (disk full) | Never clear source data before the outbox write succeeds; error shown and reported |
| Android 6 MB / 2 MB-row limits | Budget (4.9), per-query keys, caps, DB size raised as margin |
| Outbox grows (permanent failures) | `failed` status + user sheet + Sentry |
| Duplicates or lost routine counts | Client UUID + single-transaction RPC; DB tests |
| Signed out while offline | Restore logic distinguishes network vs invalid token; unit tests |
| GIF disk cache not working on a platform | Phase 0 spike; `expo-file-system` fallback |
| Old app versions | `id` optional; old endpoint kept and made atomic |
| Render cold start looks like offline | 30 s write timeout; retries harmless thanks to idempotency |
| Another user's data in cache | Keys scoped by `userId`; cleared on sign-out |
| Cache shape changes between versions | Persister `buster` = app version; versioned keys |
| Estimate slips (React Query migration touches ~7 screens) | Phases 0 + 1 released first; Phases 2–3 screen by screen |
| Media host blocked on some networks | Placeholder now; own CDN later if users are affected |

---

## 8. Open questions (for the client)

1. Should pending workouts count in streaks / weekly goals immediately? (Proposed: yes, locally.)
2. Cached data kept 7 days — enough?
3. Featured GIFs downloaded on Wi-Fi only, or on mobile data too? (Proposed: Wi-Fi only.)
4. Sentry plan: the free tier (5k errors/month) is enough to start — OK to create the account?
5. A workout left running keeps counting (phone locked or app closed), as in Hevy / Strong. Should it auto-pause after some hours without activity, or should the user be able to edit the duration when finishing?
