import NetInfo from "@react-native-community/netinfo";
import { useSyncExternalStore } from "react";

// ─── Typed request errors ───────────────────────────────────────────────────
// Callers (and the offline outbox) decide what to do from the error type,
// never from the message text.

/** No connection, DNS failure or timeout: the request may be retried. */
export class NetworkError extends Error {
  constructor(message = "Network request failed") {
    super(message);
    this.name = "NetworkError";
  }
}

/** The server answered with a non-2xx status. */
export class HttpError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
    this.name = "HttpError";
  }
}

/** No signed-in session at all (not an offline problem). */
export class AuthMissingError extends Error {
  constructor() {
    super("Not authenticated");
    this.name = "AuthMissingError";
  }
}

/** True when trying the same request again later can succeed. */
export function isRetryableError(err: unknown): boolean {
  if (err instanceof NetworkError || err instanceof AuthMissingError) return true;
  if (err instanceof HttpError) {
    return err.status >= 500 || err.status === 401 || err.status === 408 || err.status === 429;
  }
  return false;
}

// ─── Connectivity status ────────────────────────────────────────────────────
// NetInfo is only a hint: gym Wi-Fi often reports "connected" with no real
// throughput. Request outcomes are the source of truth — any network failure
// flips to offline, any server answer flips back to online.

export type NetworkStatus = "online" | "offline";

let status: NetworkStatus = "online";
const statusListeners = new Set<() => void>();
const reconnectListeners = new Set<() => void>();
let netInfoUnsubscribe: (() => void) | null = null;

function setStatus(next: NetworkStatus) {
  if (next === status) return;
  const wasOffline = status === "offline";
  status = next;
  statusListeners.forEach((l) => l());
  if (wasOffline && next === "online") reconnectListeners.forEach((l) => l());
}

export const reportOnline = () => setStatus("online");
export const reportOffline = () => setStatus("offline");
export const getNetworkStatus = () => status;

/** Called when the app goes from offline back to online (e.g. to flush the outbox). */
export function onReconnect(listener: () => void) {
  reconnectListeners.add(listener);
  return () => {
    reconnectListeners.delete(listener);
  };
}

/** Start listening to OS connectivity changes. Safe to call more than once. */
export function startNetworkMonitoring() {
  if (netInfoUnsubscribe) return;
  netInfoUnsubscribe = NetInfo.addEventListener((state) => {
    if (state.isConnected === false) {
      reportOffline();
    } else if (state.isConnected && status === "offline") {
      // The OS sees a network again: notify so pending work is retried. The
      // next request result confirms (or reverts) the online status.
      reconnectListeners.forEach((l) => l());
    }
  });
}

function subscribe(listener: () => void) {
  statusListeners.add(listener);
  return () => {
    statusListeners.delete(listener);
  };
}

export function useNetworkStatus(): NetworkStatus {
  return useSyncExternalStore(subscribe, getNetworkStatus, getNetworkStatus);
}
