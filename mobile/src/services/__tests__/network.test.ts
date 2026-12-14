import { afterEach, describe, expect, it, jest } from "@jest/globals";
import {
  AuthMissingError,
  getNetworkStatus,
  HttpError,
  isRetryableError,
  NetworkError,
  onReconnect,
  reportOffline,
  reportOnline,
} from "../network";

jest.mock("@react-native-community/netinfo", () => ({
  addEventListener: jest.fn(() => jest.fn()),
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
});
