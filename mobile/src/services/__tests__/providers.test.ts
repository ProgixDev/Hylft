import { describe, expect, it } from "@jest/globals";
import fs from "fs";
import path from "path";

/**
 * Guard for a crash that unit tests cannot see: the app-wide providers render
 * once before translations are loaded (I18nContext initialises them after
 * mount). Calling useTranslation() there throws and the app does not start.
 * It only shows on a cold start, never with hot reload — it reached the
 * branch that way once (found by launching the app, 15/12/2026).
 */
const CONTEXTS = path.join(__dirname, "..", "..", "contexts");

describe("app-wide providers", () => {
  const files = fs.readdirSync(CONTEXTS).filter((f) => f.endsWith(".tsx"));

  it("finds the provider files", () => {
    expect(files).toContain("ActiveWorkoutContext.tsx");
    expect(files).toContain("NutritionContext.tsx");
  });

  it.each(files)("%s does not use useTranslation() (use i18n.t at call time)", (file) => {
    const source = fs.readFileSync(path.join(CONTEXTS, file), "utf8");
    const code = source.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, ""); // ignore comments
    expect(code).not.toMatch(/\buseTranslation\s*\(/);
  });
});
