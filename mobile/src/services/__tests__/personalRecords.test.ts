import { describe, expect, it } from "@jest/globals";
import { mergePRs, prsFromWorkoutPayloads } from "../../utils/personalRecords";

const workout = (name: string, sets: object[]) => ({ exercises: [{ name, sets }] });

describe("prsFromWorkoutPayloads", () => {
  it("takes the best weight and best reps of completed, non-warm-up sets", () => {
    const prs = prsFromWorkoutPayloads(
      [
        workout("Bench Press", [
          { kg: "60", reps: "8", completed: true },
          { kg: "80", reps: "3", completed: true },
          { kg: "100", reps: "1", completed: false }, // not done
          { kg: "120", reps: "20", completed: true, is_warmup: true }, // warm-up
        ]),
        workout("bench press", [{ kg: "70", reps: "12", completed: true }]),
      ],
      ["bench press"],
    );
    expect(prs).toEqual({ "bench press": { bestWeight: 80, bestReps: 12 } });
  });

  it("ignores other exercises and malformed payloads", () => {
    const prs = prsFromWorkoutPayloads(
      [
        workout("squat", [{ kg: "100", reps: "5", completed: true }]),
        null,
        {},
        { exercises: "nope" },
        { exercises: [{ name: "bench press", sets: null }] },
        workout("bench press", [{ kg: "abc", reps: "", completed: true }]),
      ],
      ["bench press"],
    );
    expect(prs).toEqual({ "bench press": { bestWeight: 0, bestReps: 0 } });
  });
});

describe("mergePRs", () => {
  it("keeps the highest value of each record across sources", () => {
    expect(
      mergePRs(
        { bench: { bestWeight: 100, bestReps: 8 }, squat: { bestWeight: 140, bestReps: 5 } },
        { bench: { bestWeight: 90, bestReps: 12 } },
        undefined,
        { bench: { bestWeight: 105, bestReps: 0 } },
      ),
    ).toEqual({
      bench: { bestWeight: 105, bestReps: 12 },
      squat: { bestWeight: 140, bestReps: 5 },
    });
  });

  it("does not modify its inputs", () => {
    const server = { bench: { bestWeight: 100, bestReps: 8 } };
    mergePRs(server, { bench: { bestWeight: 120, bestReps: 0 } });
    expect(server.bench.bestWeight).toBe(100);
  });
});
