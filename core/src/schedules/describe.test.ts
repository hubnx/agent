import { describe, expect, it } from "vitest";
import { scheduleWhat, sentenceEnd } from "./describe.ts";
import { parseTiming, type Timing } from "./timing.ts";

describe("a schedule in words", () => {
  it("adds no second full stop after an instruction that ends its own sentence (step 4a's import screens: “…notes.”.)", () => {
    const timing = parseTiming({ kind: "daily", times: ["07:00"] }) as Timing;
    const what = scheduleWhat({ name: "Morning brief", timing, zone: "UTC", action: { kind: "ask_model", instruction: "Give me a two-line brief." }, check: { kind: "always" }, monthlyLimitUsd: 1 });
    expect(what).toContain("“Give me a two-line brief.” Up to $1.00");
    expect(what).not.toContain(".”.");
  });

  it("ends words without one with a full stop", () => {
    expect(sentenceEnd("tell you “Water the plants”")).toBe("tell you “Water the plants”.");
    expect(sentenceEnd("tell you “Ready?”")).toBe("tell you “Ready?”");
    expect(sentenceEnd("tell you what it found")).toBe("tell you what it found.");
  });
});
