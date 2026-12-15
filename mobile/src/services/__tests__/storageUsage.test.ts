import { describe, expect, it } from "@jest/globals";
import { formatBytes, summarizeStorage } from "../../utils/storageUsage";

describe("summarizeStorage", () => {
  it("groups keys by purpose and sorts the biggest first", () => {
    const summary = summarizeStorage([
      ["@hylift_exercise_catalog_v1:chunk:a:0", "x".repeat(110_000)],
      ["@hylift_exercise_catalog_v1:chunk:a:1", "x".repeat(90_000)],
      ["@hylift_copy_v1:u1:/users/me", "x".repeat(2_000)],
      ["@hylift_outbox_v1:u1", "[]"],
      ["@hylift_height", "180"],
      ["sb-abc-auth-token", "x".repeat(3_000)],
      ["@hylift_empty", null],
    ]);

    expect(summary.totalKeys).toBe(7);
    expect(summary.groups[0]).toMatchObject({ label: "Exercise catalog", keys: 2 });
    expect(summary.groups[0].largestBytes).toBeGreaterThan(110_000);
    expect(summary.groups.map((g) => g.label)).toContain("Settings and other");
    expect(summary.groups.find((g) => g.label === "Settings and other")?.keys).toBe(2);
    expect(summary.totalBytes).toBe(summary.groups.reduce((s, g) => s + g.bytes, 0));
  });

  it("is empty for an empty phone", () => {
    expect(summarizeStorage([])).toEqual({ groups: [], totalBytes: 0, totalKeys: 0 });
  });
});

describe("formatBytes", () => {
  it("uses KB below 1 MB and MB above", () => {
    expect(formatBytes(420_000)).toBe("420 KB");
    expect(formatBytes(1_340_000)).toBe("1.34 MB");
  });
});
