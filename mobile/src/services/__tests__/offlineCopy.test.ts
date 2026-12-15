import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { HttpError, NetworkError, reportOffline, reportOnline } from "../network";
import {
  clearOfflineCopies,
  loadCopy,
  resetOfflineCopyMemory,
  saveCopy,
  setOfflineCopyUser,
  withOfflineCopy,
} from "../offlineCopy";

jest.mock("@react-native-async-storage/async-storage", () =>
  require("@react-native-async-storage/async-storage/jest/async-storage-mock"),
);
jest.mock("@react-native-community/netinfo", () => ({
  addEventListener: jest.fn(() => jest.fn()),
}));

const PATH = "/health/workouts/history?limit=20";
const flush = () => new Promise((r) => setTimeout(r, 5));

beforeEach(async () => {
  await AsyncStorage.clear();
  resetOfflineCopyMemory();
  setOfflineCopyUser("user-1");
  reportOnline();
});

afterEach(() => {
  reportOnline();
  jest.restoreAllMocks();
});

describe("withOfflineCopy", () => {
  it("returns the server answer and keeps a copy of it", async () => {
    const data = await withOfflineCopy(PATH, async () => ({ items: [1, 2] }));
    await flush();
    expect(data).toEqual({ items: [1, 2] });
    expect((await loadCopy(PATH))?.data).toEqual({ items: [1, 2] });
  });

  it("answers from the phone when the server cannot be reached", async () => {
    await withOfflineCopy(PATH, async () => ({ items: [1] }));
    await flush();

    const offline = await withOfflineCopy(PATH, async () => {
      throw new NetworkError();
    });
    expect(offline).toEqual({ items: [1] });

    const serverDown = await withOfflineCopy(PATH, async () => {
      throw new HttpError(503, "down");
    });
    expect(serverDown).toEqual({ items: [1] });
  });

  it("does not hide a real refusal behind an old copy", async () => {
    await withOfflineCopy(PATH, async () => ({ items: [1] }));
    await flush();
    await expect(
      withOfflineCopy(PATH, async () => {
        throw new HttpError(403, "forbidden");
      }),
    ).rejects.toThrow("forbidden");
  });

  it("fails as before when there is no copy", async () => {
    await expect(
      withOfflineCopy(PATH, async () => {
        throw new NetworkError("offline");
      }),
    ).rejects.toThrow("offline");
  });

  it("answers at once from the phone when already known offline", async () => {
    await withOfflineCopy(PATH, async () => "fresh");
    await flush();
    reportOffline();
    const fetcher = jest.fn(async () => "never");
    expect(await withOfflineCopy(PATH, fetcher)).toBe("fresh");
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("still tries the server when known offline but nothing is saved", async () => {
    reportOffline();
    const fetcher = jest.fn(async () => "from server");
    expect(await withOfflineCopy(PATH, fetcher)).toBe("from server");
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("keeps copies apart per user and does nothing when signed out", async () => {
    await withOfflineCopy(PATH, async () => "mine");
    await flush();

    setOfflineCopyUser("user-2");
    await expect(
      withOfflineCopy(PATH, async () => {
        throw new NetworkError();
      }),
    ).rejects.toThrow();

    setOfflineCopyUser(null);
    await withOfflineCopy(PATH, async () => "anonymous");
    await flush();
    expect(await loadCopy(PATH)).toBeNull();
  });
});

describe("storage budget", () => {
  it("does not keep one oversized answer", async () => {
    await saveCopy(PATH, "x".repeat(250_000));
    expect(await loadCopy(PATH)).toBeNull();
  });

  it("drops the oldest copies when the total grows too large", async () => {
    const now = jest.spyOn(Date, "now");
    for (let n = 0; n < 12; n++) {
      now.mockReturnValue(1_000_000 + n * 1000);
      await saveCopy(`/day/${n}`, "x".repeat(150_000)); // 12 × 150 KB > 1.5 MB
    }
    now.mockReturnValue(1_000_000 + 12_000);
    expect(await loadCopy("/day/0")).toBeNull();
    expect(await loadCopy("/day/1")).toBeNull();
    expect(await loadCopy("/day/11")).not.toBeNull();

    const kept = (await AsyncStorage.getAllKeys()).filter((k) => k.includes("/day/"));
    expect(kept.length).toBeLessThanOrEqual(10);
  });

  it("forgets copies older than a week", async () => {
    const now = jest.spyOn(Date, "now");
    now.mockReturnValue(1_000_000);
    await saveCopy(PATH, "old");
    now.mockReturnValue(1_000_000 + 8 * 24 * 60 * 60 * 1000);
    expect(await loadCopy(PATH)).toBeNull();

    await saveCopy("/other", "new"); // saving also cleans up
    const keys = await AsyncStorage.getAllKeys();
    expect(keys.some((k) => k.endsWith(PATH))).toBe(false);
  });

  it("survives a restart and is wiped on sign-out", async () => {
    await saveCopy(PATH, { items: [1] });
    resetOfflineCopyMemory();
    setOfflineCopyUser("user-1");
    expect((await loadCopy(PATH))?.data).toEqual({ items: [1] });

    await AsyncStorage.setItem("@hylift_outbox_v1:user-1", "[]"); // must survive
    await clearOfflineCopies();
    expect(await AsyncStorage.getAllKeys()).toEqual(["@hylift_outbox_v1:user-1"]);
  });
});
