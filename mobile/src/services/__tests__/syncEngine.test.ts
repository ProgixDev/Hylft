import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { api } from "../api";
import { HttpError, NetworkError } from "../network";
import { outbox } from "../outbox";
import { backoffDelay, kickSync, onItemSynced, startSync, stopSync } from "../syncEngine";

jest.mock("@react-native-async-storage/async-storage", () =>
  require("@react-native-async-storage/async-storage/jest/async-storage-mock"),
);
jest.mock("@react-native-community/netinfo", () => ({
  addEventListener: jest.fn(() => jest.fn()),
}));
jest.mock("../api", () => ({
  api: { addWorkout: jest.fn(), addMeal: jest.fn(), upsertAlimentationDaily: jest.fn() },
}));

const addWorkout = api.addWorkout as jest.MockedFunction<typeof api.addWorkout>;
const upsertDaily = api.upsertAlimentationDaily as jest.MockedFunction<
  typeof api.upsertAlimentationDaily
>;
const U = "user-1";
const workout = (id: string) => ({
  id,
  type: "workout.create" as const,
  payload: { id, name: id },
});

/** Let the engine finish its current run (it chains several awaits). */
async function settle() {
  for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r));
}

beforeEach(async () => {
  await AsyncStorage.clear();
  addWorkout.mockReset();
  upsertDaily.mockReset();
});

afterEach(() => {
  stopSync();
});

describe("backoffDelay", () => {
  it("doubles from 2 s and caps at 5 min", () => {
    const mid = () => 0.5; // no jitter
    expect(backoffDelay(1, mid)).toBe(2_000);
    expect(backoffDelay(2, mid)).toBe(4_000);
    expect(backoffDelay(5, mid)).toBe(32_000);
    expect(backoffDelay(30, mid)).toBe(300_000);
  });

  it("stays within ±20 %", () => {
    expect(backoffDelay(1, () => 0)).toBe(1_600);
    expect(backoffDelay(1, () => 1)).toBe(2_400);
  });
});

describe("syncEngine", () => {
  it("sends items in order and removes them", async () => {
    const sent: string[] = [];
    addWorkout.mockImplementation(async (p) => {
      sent.push(p.id as string);
      return { id: p.id };
    });
    await outbox.enqueue(U, workout("a"));
    await outbox.enqueue(U, workout("b"));

    const synced = jest.fn();
    const off = onItemSynced(synced);
    startSync(U);
    await settle();
    off();

    expect(sent).toEqual(["a", "b"]);
    expect(await outbox.list(U)).toHaveLength(0);
    expect(synced).toHaveBeenCalledTimes(2);
  });

  it("keeps the item and stops on a network error", async () => {
    addWorkout.mockRejectedValue(new NetworkError());
    await outbox.enqueue(U, workout("a"));
    await outbox.enqueue(U, workout("b"));

    startSync(U);
    await settle();

    const list = await outbox.list(U);
    expect(list.map((i) => i.id)).toEqual(["a", "b"]);
    expect(list[0].attempts).toBe(1);
    expect(list[0].nextAttemptAt).toBeGreaterThan(Date.now());
    expect(list[1].attempts).toBe(0); // order kept: b waits for a
    expect(addWorkout).toHaveBeenCalledTimes(1);
  });

  it("retries 5xx later instead of dropping", async () => {
    addWorkout.mockRejectedValueOnce(new HttpError(503, "down"));
    await outbox.enqueue(U, workout("a"));
    startSync(U);
    await settle();
    expect((await outbox.list(U))[0]).toMatchObject({ status: "pending", attempts: 1 });
  });

  it("marks a permanent 4xx as failed and continues with the next item", async () => {
    addWorkout
      .mockRejectedValueOnce(new HttpError(400, "bad payload"))
      .mockResolvedValueOnce({ id: "b" });
    await outbox.enqueue(U, workout("a"));
    await outbox.enqueue(U, workout("b"));

    startSync(U);
    await settle();

    const list = await outbox.list(U);
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ id: "a", status: "failed", lastError: "bad payload" });
  });

  it("does not send an item before its backoff delay", async () => {
    await outbox.enqueue(U, workout("a"));
    await outbox.update(U, "a", { attempts: 1, nextAttemptAt: Date.now() + 60_000 });
    startSync(U);
    await settle();
    expect(addWorkout).not.toHaveBeenCalled();
  });

  it("sends at once when asked to skip the backoff (reconnect, foreground)", async () => {
    addWorkout.mockRejectedValueOnce(new NetworkError()).mockResolvedValue({});
    await outbox.enqueue(U, workout("a"));
    await outbox.update(U, "a", { attempts: 4, nextAttemptAt: Date.now() + 300_000 });

    startSync(U);
    await settle();
    expect(addWorkout).not.toHaveBeenCalled(); // still waiting

    kickSync(true); // network is back
    await settle();
    expect(addWorkout).toHaveBeenCalledTimes(1);
    expect((await outbox.list(U))[0].attempts).toBe(5); // failed again, new delay

    kickSync(true);
    await settle();
    expect(await outbox.list(U)).toHaveLength(0);
  });

  it("a server error on one item does not block the others", async () => {
    addWorkout.mockImplementation(async (p) => {
      if (p.id === "a") throw new HttpError(500, "boom");
      return { id: p.id };
    });
    await outbox.enqueue(U, workout("a"));
    await outbox.enqueue(U, workout("b"));
    await outbox.enqueue(U, workout("c"));

    startSync(U);
    await settle();

    const list = await outbox.list(U);
    expect(list.map((i) => i.id)).toEqual(["a"]);
    expect(list[0]).toMatchObject({ status: "pending", attempts: 1 });
  });

  it("retries an unexpected error instead of marking the item failed", async () => {
    addWorkout.mockRejectedValueOnce(new SyntaxError("Unexpected token <"));
    await outbox.enqueue(U, workout("a"));
    startSync(U);
    await settle();
    expect((await outbox.list(U))[0]).toMatchObject({ status: "pending", attempts: 1 });
  });

  it("tells listeners while the item is still in the outbox (no gap on screen)", async () => {
    addWorkout.mockResolvedValue({ id: "a", name: "from server" });
    await outbox.enqueue(U, workout("a"));

    let stillQueued: boolean | null = null;
    let received: unknown = null;
    const off = onItemSynced((item, response) => {
      stillQueued = (outbox.peek(U) ?? []).some((i) => i.id === item.id);
      received = response;
    });
    startSync(U);
    await settle();
    off();

    expect(stillQueued).toBe(true);
    expect(received).toEqual({ id: "a", name: "from server" });
    expect(await outbox.list(U)).toHaveLength(0); // removed right after
  });

  it("sends the latest values of a day once, however many times it changed", async () => {
    upsertDaily.mockResolvedValue({});
    const daily = (water_ml: number) => ({
      id: "daily:2026-12-15",
      type: "daily.upsert" as const,
      payload: { date: "2026-12-15", water_ml },
    });
    await outbox.upsert(U, daily(250));
    await outbox.upsert(U, daily(500));
    await outbox.upsert(U, daily(750));

    startSync(U);
    await settle();

    expect(upsertDaily).toHaveBeenCalledTimes(1);
    expect(upsertDaily).toHaveBeenCalledWith({ date: "2026-12-15", water_ml: 750 });
    expect(await outbox.list(U)).toHaveLength(0);
  });

  it("does not lose a change made while the previous value was being sent", async () => {
    let finishFirst: (v: unknown) => void = () => {};
    upsertDaily
      .mockImplementationOnce(() => new Promise((r) => (finishFirst = r)))
      .mockResolvedValue({});
    const daily = (water_ml: number) => ({
      id: "daily:2026-12-15",
      type: "daily.upsert" as const,
      payload: { date: "2026-12-15", water_ml },
    });
    await outbox.upsert(U, daily(250));

    startSync(U);
    await settle(); // 250 is on its way
    await outbox.upsert(U, daily(500)); // user taps again
    finishFirst({});
    await settle();

    expect(upsertDaily.mock.calls.map((c) => (c[0] as { water_ml: number }).water_ml)).toEqual([
      250, 500,
    ]);
    expect(await outbox.list(U)).toHaveLength(0);
  });

  it("a failing listener does not affect the queue", async () => {
    addWorkout.mockResolvedValue({});
    await outbox.enqueue(U, workout("a"));
    const off = onItemSynced(() => {
      throw new Error("listener bug");
    });
    startSync(U);
    await settle();
    off();
    expect(await outbox.list(U)).toHaveLength(0);
  });

  it("does nothing when nobody is signed in", async () => {
    await outbox.enqueue(U, workout("a"));
    kickSync();
    await settle();
    expect(addWorkout).not.toHaveBeenCalled();
  });

  it("does not run twice at the same time", async () => {
    let resolve: (v: unknown) => void = () => {};
    addWorkout.mockImplementationOnce(() => new Promise((r) => (resolve = r)));
    addWorkout.mockResolvedValue({});
    await outbox.enqueue(U, workout("a"));

    startSync(U);
    kickSync();
    kickSync();
    await settle();
    expect(addWorkout).toHaveBeenCalledTimes(1);
    resolve({});
    await settle();
    expect(addWorkout).toHaveBeenCalledTimes(1); // "a" sent exactly once
    expect(await outbox.list(U)).toHaveLength(0);
  });
});
