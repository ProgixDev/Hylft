import { afterEach, describe, expect, it, jest } from "@jest/globals";
import {
  AuthMissingError,
  getNetworkStatus,
  HttpError,
  isDeviceDisconnected,
  isRetryableError,
  NetworkError,
  onReconnect,
  reportOffline,
  reportOnline,
  startNetworkMonitoring,
} from "../network";

type NetInfoListener = (state: { isConnected: boolean | null }) => void;
let emitNetInfo: NetInfoListener = () => {};

jest.mock("@react-native-community/netinfo", () => ({
  addEventListener: jest.fn((listener: NetInfoListener) => {
    emitNetInfo = listener;
    return jest.fn();
  }),
}));

describe("isRetryableError", () => {
  it("retries network and missing-session errors", () => {
    expect(isRetryableError(new NetworkError())).toBe(true);
    expect(isRetryableError(new AuthMissingError())).toBe(true);
  });

  it("retries 5xx, 401, 408 and 429", () => {
    for (const status of [500, 502, 503, 401, 408, 429]) {
      expect(isRetryableError(new HttpError(status, "x"))).toBe(true);
    }
  });

  it("does not retry other 4xx or unknown errors", () => {
    for (const status of [400, 403, 404, 409, 422]) {
      expect(isRetryableError(new HttpError(status, "x"))).toBe(false);
    }
    expect(isRetryableError(new Error("boom"))).toBe(false);
  });
});

describe("network status", () => {
  afterEach(() => reportOnline());

  it("flips offline and back online", () => {
    reportOffline();
    expect(getNetworkStatus()).toBe("offline");
    reportOnline();
    expect(getNetworkStatus()).toBe("online");
  });

  it("notifies reconnect only on an offline → online transition", () => {
    const listener = jest.fn();
    const unsubscribe = onReconnect(listener);

    reportOnline();
    expect(listener).not.toHaveBeenCalled();

    reportOffline();
    reportOnline();
    expect(listener).toHaveBeenCalledTimes(1);

    unsubscribe();
    reportOffline();
    reportOnline();
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("follows the OS: no network → offline, network back → online + reconnect", () => {
    startNetworkMonitoring();
    const listener = jest.fn();
    const unsubscribe = onReconnect(listener);

    emitNetInfo({ isConnected: false });
    expect(getNetworkStatus()).toBe("offline");
    expect(isDeviceDisconnected()).toBe(true);

    emitNetInfo({ isConnected: true });
    expect(getNetworkStatus()).toBe("online"); // banner must not stay stuck
    expect(isDeviceDisconnected()).toBe(false);
    expect(listener).toHaveBeenCalledTimes(1);
    unsubscribe();
  });

  it("does not trust a 'connected' event over a failed request (lie-fi)", () => {
    startNetworkMonitoring();
    reportOffline(); // a request just timed out
    emitNetInfo({ isConnected: true }); // Wi-Fi still shows connected
    expect(getNetworkStatus()).toBe("offline");
    expect(isDeviceDisconnected()).toBe(false);
  });

  it("probes while offline and comes back online when the server answers", async () => {
    jest.useFakeTimers();
    try {
      const probe = jest.fn<() => Promise<boolean>>().mockResolvedValueOnce(false).mockResolvedValue(true);
      startNetworkMonitoring(probe);
      reportOffline();

      await jest.advanceTimersByTimeAsync(20_000);
      expect(probe).toHaveBeenCalledTimes(1);
      expect(getNetworkStatus()).toBe("offline");

      await jest.advanceTimersByTimeAsync(20_000);
      expect(getNetworkStatus()).toBe("online");

      await jest.advanceTimersByTimeAsync(60_000);
      expect(probe).toHaveBeenCalledTimes(2); // stops once online
    } finally {
      jest.useRealTimers();
    }
  });
});
