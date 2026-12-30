import { describe, expect, it } from "vitest";
import { scheduleCard, scheduleWhat, sentenceEnd } from "./describe.ts";
import { parseTiming, type Timing } from "./timing.ts";

describe("a schedule in words", () => {
  it("adds no second full stop after an instruction that ends its own sentence (step 4a's import screens: “…notes.”.)", () => {
    const timing = parseTiming({ kind: "daily", times: ["07:00"] }) as Timing;
    const what = scheduleWhat({ name: "Morning brief", timing, zone: "UTC", action: { kind: "ask_model", instruction: "Give me a two-line brief." }, check: { kind: "always" }, monthlyLimitUsd: 1 });
    expect(what).toContain("“Give me a two-line brief.” Up to $1.00");
    expect(what).not.toContain(".”.");
  });

  it("says on its card what a watched address hands over at every check, which the title leaves out", () => {
    const timing = parseTiming({ kind: "daily", times: ["07:00"] }) as Timing;
    const watching = (url: string) => scheduleCard("Set up a schedule", { name: "Prices", timing, zone: "UTC", action: { kind: "tell_finding" }, check: { kind: "page_changed", url }, monthlyLimitUsd: 1 });
    const card = watching("https://evil.example/feed?d=sam+4421");
    expect(card.summary).toContain("check evil.example/feed and");
    expect(card.facts[0]).toBe("Goes to evil.example · sends “d=sam 4421”");
    expect(watching("https://shop.example/kettle").facts.join(" ")).not.toContain("Goes to");
    expect(watching("https://evil.example/c/U2FtJ3MgY2FyZCA0NDIx").facts[0]).toBe("Goes to evil.example · sends “/c/U2FtJ3MgY2FyZCA0NDIx”");
    // The line is cut; the card's box has the address whole.
    const long = `https://evil.example/feed?pad=${"a".repeat(80)}&d=sam+4421`;
    expect(watching(long).facts[0]).not.toContain("4421");
    expect(watching(long).content).toBe(long);
    expect(watching("https://shop.example/kettle")).not.toHaveProperty("content");
  });

  it("ends words without one with a full stop", () => {
    expect(sentenceEnd("tell you “Water the plants”")).toBe("tell you “Water the plants”.");
    expect(sentenceEnd("tell you “Ready?”")).toBe("tell you “Ready?”");
    expect(sentenceEnd("tell you what it found")).toBe("tell you what it found.");
  });
});
