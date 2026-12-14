import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { outbox } from "../outbox";

jest.mock("@react-native-async-storage/async-storage", () =>
  require("@react-native-async-storage/async-storage/jest/async-storage-mock"),
);

const U1 = "user-1";
const U2 = "user-2";
const item = (id: string) => ({
  id,
  type: "workout.create" as const,
  payload: { id, name: `Workout ${id}` },
});

beforeEach(async () => {
  await AsyncStorage.clear();
});

describe("outbox", () => {
  it("persists before enqueue resolves", async () => {
    await outbox.enqueue(U1, item("a"));
    const raw = await AsyncStorage.getItem("@hylift_outbox_v1:user-1");
    expect(JSON.parse(raw!)).toHaveLength(1);
  });

  it("keeps FIFO order and ignores a duplicate id", async () => {
    await outbox.enqueue(U1, item("a"));
    await outbox.enqueue(U1, item("b"));
    await outbox.enqueue(U1, item("a"));
    const list = await outbox.list(U1);
    expect(list.map((i) => i.id)).toEqual(["a", "b"]);
    expect(list[0]).toMatchObject({ status: "pending", attempts: 0, userId: U1 });
  });

  it("does not lose writes made concurrently", async () => {
    await Promise.all(
      Array.from({ length: 20 }, (_, n) => outbox.enqueue(U1, item(`w${n}`))),
    );
    expect(await outbox.list(U1)).toHaveLength(20);
  });

  it("keeps users apart", async () => {
    await outbox.enqueue(U1, item("a"));
    await outbox.enqueue(U2, item("b"));
    expect((await outbox.list(U1)).map((i) => i.id)).toEqual(["a"]);
    expect((await outbox.list(U2)).map((i) => i.id)).toEqual(["b"]);
  });

  it("removes and updates items", async () => {
    await outbox.enqueue(U1, item("a"));
    await outbox.enqueue(U1, item("b"));
    await outbox.update(U1, "b", { attempts: 3, status: "failed", lastError: "x" });
    expect(await outbox.remove(U1, "a")).toBe(true);
    expect(await outbox.remove(U1, "a")).toBe(false);
    const list = await outbox.list(U1);
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ id: "b", attempts: 3, status: "failed" });
  });

  it("rejects enqueue when storage fails, so the caller keeps its data", async () => {
    // The storage mock is already a jest.fn: fail once, keep it working after
    (AsyncStorage.setItem as jest.Mock<typeof AsyncStorage.setItem>).mockImplementationOnce(
      () => Promise.reject(new Error("disk full")),
    );
    await expect(outbox.enqueue(U1, item("a"))).rejects.toThrow("disk full");
    expect(await outbox.list(U1)).toHaveLength(0);
  });

  it("keeps an unreadable queue aside instead of dropping it", async () => {
    await AsyncStorage.setItem("@hylift_outbox_v1:user-1", "{not json");
    expect(await outbox.list(U1)).toEqual([]);
    const keys = await AsyncStorage.getAllKeys();
    expect(keys.some((k) => k.startsWith("@hylift_outbox_v1:user-1:corrupt:"))).toBe(true);
  });

  it("notifies subscribers on change", async () => {
    const listener = jest.fn();
    const unsubscribe = outbox.subscribe(listener);
    await outbox.enqueue(U1, item("a"));
    expect(listener).toHaveBeenCalledWith(U1);
    unsubscribe();
  });
});
