import NetInfo from "@react-native-community/netinfo";
import { useSyncExternalStore } from "react";
import { AppState } from "react-native";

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
// flips to offline, any server answer flips back to online. While offline, a
// small probe checks regularly whether the network is back, so the status
// never stays stuck on "offline" when no screen happens to make a request.

export type NetworkStatus = "online" | "offline";

const PROBE_INTERVAL_MS = 20_000;

let status: NetworkStatus = "online";
/** The OS reports no network at all (airplane mode, no Wi-Fi, no cellular). */
let deviceDisconnected = false;
const statusListeners = new Set<() => void>();
const reconnectListeners = new Set<() => void>();
let netInfoUnsubscribe: (() => void) | null = null;
let probe: (() => Promise<boolean>) | null = null;
let probeTimer: ReturnType<typeof setInterval> | null = null;

function runProbe() {
  // currentState can be null right after launch: only skip when surely in background
  if (!probe || AppState.currentState === "background") return;
  probe()
    .then((reachable) => reachable && reportOnline())
    .catch(() => {});
}

function setStatus(next: NetworkStatus) {
  if (next === status) return;
  status = next;
  if (probeTimer) clearInterval(probeTimer);
  probeTimer = next === "offline" && probe ? setInterval(runProbe, PROBE_INTERVAL_MS) : null;
  statusListeners.forEach((l) => l());
  if (next === "online") reconnectListeners.forEach((l) => l());
}

/** A request reached the server. */
export const reportOnline = () => {
  deviceDisconnected = false; // also heals a stale NetInfo "disconnected"
  setStatus("online");
};
/** A request failed for network reasons. */
export const reportOffline = () => setStatus("offline");
export const getNetworkStatus = () => status;
/** True when the OS itself says there is no network: fail at once, don't wait. */
export const isDeviceDisconnected = () => deviceDisconnected;

/** Called when the app goes from offline back to online (e.g. to flush the outbox). */
export function onReconnect(listener: () => void) {
  reconnectListeners.add(listener);
  return () => {
    reconnectListeners.delete(listener);
  };
}

/**
 * Start listening to OS connectivity changes. Safe to call more than once.
 * `reachabilityProbe` is a cheap request that resolves true when the server
 * answers; it runs only while the app believes it is offline.
 */
export function startNetworkMonitoring(reachabilityProbe?: () => Promise<boolean>) {
  if (reachabilityProbe) probe = reachabilityProbe;
  if (netInfoUnsubscribe) return;
  netInfoUnsubscribe = NetInfo.addEventListener((state) => {
    if (state.isConnected === false) {
      deviceDisconnected = true;
      reportOffline();
    } else if (state.isConnected && deviceDisconnected) {
      // A network is back: assume online so the banner clears and pending
      // work is retried at once. The next request confirms or reverts this.
      reportOnline();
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
