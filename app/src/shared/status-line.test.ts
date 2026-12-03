// The status line's words (status-line.ts), as the menu bar and the window show them.
import { describe, expect, it } from "vitest";
import { statusLine } from "./status-line.ts";

describe("the status line", () => {
  it("puts a waiting yes first, then what's working, else idle", () => {
    const running = { kind: "running" } as const;
    expect(statusLine(running, { kind: "waiting", cards: 2, alsoWorking: false })).toBe("Waiting for your yes (2)");
    expect(statusLine(running, { kind: "working", task: "Remind me to water…" })).toBe("Working: Remind me to water…");
    expect(statusLine(running, { kind: "idle" })).toBe("Idle");
  });

  it("says when hubnx Agent isn't running, whatever the last status was", () => {
    expect(statusLine({ kind: "starting" }, { kind: "working", task: "x" })).toBe("Starting…");
    expect(statusLine({ kind: "failed", reason: "No key" }, { kind: "idle" })).toBe("Not running: open hubnx Agent to see why");
  });
});
