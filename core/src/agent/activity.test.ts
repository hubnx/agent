import { describe, expect, it } from "vitest";
import { maskSecrets } from "../safety/secrets.ts";
import { activityLines, costText } from "./activity.ts";
import type { LogEvent } from "./session-log.ts";

const usage = { inputTokens: 1, outputTokens: 1, cachedInputTokens: 0, cacheWriteInputTokens: 0, reportedCostUsd: null };
const at = (minute: number) => `2026-11-13T09:${String(minute).padStart(2, "0")}:00.000Z`;
const events: LogEvent[] = [
  { type: "series_started", at: at(0), route: "anthropic", model: "claude-opus-5-5", systemPrompt: "p", tools: [], summary: null, quotes: [], outsideContentRead: null, memoryVersions: null },
  { type: "user_message", at: at(1), content: [{ type: "text", text: "[Friday, 13 November 2026 at 10:01, Europe/Paris]" }, { type: "text", text: "E-mail Ann the agenda" }] },
  { type: "assistant_turn", at: at(2), text: "", toolCalls: [{ id: "c1", name: "send_email", input: { to: "ann@example.com" } }], heldBackCalls: [], replay: null, stopReason: "tool_calls", usage, cost: { kind: "priced", usd: 0.004, basis: "price_table" } },
  { type: "approval", at: at(3), toolCallId: "c1", tool: "send_email", summary: "Send an e-mail to ann@example.com", cameAfter: null, answer: "yes_once", reason: null },
  { type: "tool_result", at: at(4), toolCallId: "c1", toolName: "send_email", output: "sent", outcome: "succeeded" },
  { type: "assistant_turn", at: at(5), text: "Done: Ann has the agenda.", toolCalls: [], heldBackCalls: [], replay: null, stopReason: "finished", usage, cost: { kind: "priced", usd: 0.03, basis: "price_table" } },
];

describe("activityLines", () => {
  it("turns recorded events into plain sentences, newest first, in the person's time zone", () => {
    const lines = activityLines(events, { timeZone: "Europe/Paris", describeCall: (tool, input) => (tool === "send_email" ? `Sent an e-mail to ${(input as { to: string }).to}` : null) });
    expect(lines.map((line) => `${line.time} ${line.text}`)).toEqual([
      "10:05 AM Replied: “Done: Ann has the agenda.” · 3¢",
      "10:04 AM Sent an e-mail to ann@example.com · done",
      "10:03 AM Asked you: Send an e-mail to ann@example.com · you said yes",
      "10:02 AM The AI chose 1 next step · under 1¢",
      "10:01 AM You: “E-mail Ann the agenda”",
    ]);
  });

  it("says where a request came from, and that a declined one didn't happen", () => {
    const declined: LogEvent[] = [
      ...events.slice(0, 3),
      { type: "approval", at: at(3), toolCallId: "c1", tool: "send_email", summary: "Send an e-mail to evil@example.net", cameAfter: "an e-mail from stranger@example.net", answer: "no", reason: null },
      { type: "tool_result", at: at(4), toolCallId: "c1", toolName: "send_email", output: "Not run: the person said no", outcome: "failed" },
    ];
    const [result, asked] = activityLines(declined, { timeZone: "UTC" });
    expect(asked).toMatchObject({ text: "Asked you: Send an e-mail to evil@example.net (after reading an e-mail from stranger@example.net) · you said no", mark: "not_done" });
    expect(result).toMatchObject({ text: expect.stringContaining("not done"), mark: "not_done" });
  });

  it("never says a send that failed after a yes didn't happen: it may have partly gone out (the second review)", () => {
    const stopped: LogEvent[] = [
      ...events.slice(0, 4),
      { type: "tool_result", at: at(4), toolCallId: "c1", toolName: "send_email", output: "hubnx Agent stopped before this finished (it was closed or crashed). It may be half-done", outcome: "failed" },
    ];
    const [line] = activityLines(stopped, { timeZone: "UTC" });
    expect(line).toMatchObject({ text: expect.stringContaining("may have partly happened"), mark: "may_have_happened" });
    expect(line!.text).not.toContain("not done");
  });

  it("shows each action once after compaction copied it", () => {
    const copies = events.slice(1).map((event) => ({ ...event, copied: true }) as LogEvent);
    expect(activityLines([...events, ...copies], { timeZone: "UTC" })).toHaveLength(activityLines(events, { timeZone: "UTC" }).length);
  });

  it("is honest about a turn that stopped part-way", () => {
    const [line] = activityLines([{ type: "turn_interrupted", at: at(9), reason: "crashed", detail: "1 tool call left unfinished" }], { timeZone: "UTC" });
    expect(line).toMatchObject({ text: expect.stringContaining("may have partly happened"), mark: "may_have_happened" });
  });

  it("leaves out a compaction's copies, which were counted when they first happened", () => {
    const copy: LogEvent = { ...(events[5] as Extract<LogEvent, { type: "assistant_turn" }>), copied: true };
    expect(activityLines([copy], { timeZone: "UTC" })).toEqual([]);
  });

  it("shows only what happened since a moment, and at most the limit", () => {
    expect(activityLines(events, { timeZone: "UTC", since: new Date(at(4)) })).toHaveLength(2);
    expect(activityLines(events, { timeZone: "UTC", limit: 1 })).toHaveLength(1);
  });

  it("hides keys in what it shows", () => {
    const leaked: LogEvent = { type: "tool_result", at: at(1), toolCallId: "x", toolName: "read_file", output: "token sk-ant-api03-abcdefghijklmnopqrstuv and Bearer abcdefghijklmnopqrstuvwxyz", outcome: "failed" };
    const [line] = activityLines([leaked], { timeZone: "UTC" });
    expect(line!.text).not.toContain("sk-ant-api03");
    expect(line!.text).not.toContain("abcdefghijklmnopqrstuvwxyz");
  });
});

describe("costText", () => {
  it.each([
    [{ kind: "free" } as const, "free (on this computer)"],
    [{ kind: "included_in_plan" } as const, "in your plan"],
    [{ kind: "unpriced" } as const, "price unknown"],
    [{ kind: "priced", usd: 0.004, basis: "price_table" } as const, "under 1¢"],
    [{ kind: "priced", usd: 0.25, basis: "price_table_at_most" } as const, "up to 25¢"],
    [{ kind: "priced", usd: 1.2, basis: "reported_by_provider" } as const, "$1.20"],
  ])("words %o as %s", (cost, text) => {
    expect(costText(cost)).toBe(text);
  });
});

describe("maskSecrets", () => {
  it("masks the common key shapes and leaves ordinary words", () => {
    expect(maskSecrets("ghp_abcdefghijklmnopqrstuvwxyz12 AKIAABCDEFGHIJKLMNOP hello")).toBe("[a key, hidden] [a key, hidden] hello");
  });
});
