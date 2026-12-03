// The app's Log (docs/decisions/v1-step3.md › 3a and its review): one row per request, the person's or a schedule's,
// newest first, with what all its AI calls cost together; under it only what was done or not (and how the person
// answered), what failed and the searches, never the AI's own steps, which are one click deeper; receipts' marks; a
// call with no result waiting, under way, or cut off, as it really is; nothing from another day.
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { SafeTool } from "../agent/guard.ts";
import { appendEvent, sessionLogPath, type LogEvent } from "../agent/session-log.ts";
import type { CallCost } from "../models/index.ts";
import { logRows, type LogOptions } from "./log.ts";

let folder: string;
beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), "surehand-log-"));
});
afterEach(async () => {
  await rm(folder, { recursive: true, force: true });
});

const tools: SafeTool[] = [
  { spec: { name: "send_email", description: "", inputSchema: { type: "object" } }, safety: { effect: "sends", describe: (input) => ({ summary: `Send an email to ${(input as { to: string }).to}`, object: `an email to ${(input as { to: string }).to}`, undoable: false }) }, run: async () => ({ output: "", outcome: "succeeded" }) },
  { spec: { name: "read_inbox", description: "", inputSchema: { type: "object" } }, safety: { effect: "reads", describe: () => ({ summary: "Read the inbox", undoable: true }), onlyLooks: () => true }, run: async () => ({ output: "", outcome: "succeeded" }) },
];
const usage = { inputTokens: 1, outputTokens: 1, cachedInputTokens: 0, cacheWriteInputTokens: 0, reportedCostUsd: null };
const cents = (usd: number): CallCost => ({ kind: "priced", usd, basis: "price_table" });
const start = (at: string): LogEvent => ({ type: "series_started", at, route: "anthropic", model: "m", systemPrompt: "s", tools: [], summary: null, quotes: [], outsideContentRead: null, memoryVersions: null });
const said = (at: string, text: string): LogEvent => ({ type: "user_message", at, content: [{ type: "text", text: `[Tuesday 17 November 2026 at 09:00, Europe/Lisbon]` }, { type: "text", text }] });
const called = (at: string, calls: [id: string, name: string, input: unknown][], cost: CallCost = cents(0.02), webSearches = 0): LogEvent => ({ type: "assistant_turn", at, text: "", toolCalls: calls.map(([id, name, input]) => ({ id, name, input })), heldBackCalls: [], replay: null, stopReason: "tool_calls", usage: { ...usage, webSearches }, cost });
const replied = (at: string, text: string, cost: CallCost = cents(0.01)): LogEvent => ({ type: "assistant_turn", at, text, toolCalls: [], heldBackCalls: [], replay: null, stopReason: "finished", usage, cost });
const result = (at: string, id: string, name: string): LogEvent => ({ type: "tool_result", at, toolCallId: id, toolName: name, output: "ok", outcome: "succeeded" });
const answered = (at: string, id: string, answer: Extract<LogEvent, { type: "approval" }>["answer"]): LogEvent => ({ type: "approval", at, toolCallId: id, tool: "send_email", summary: "Send an email to ann@example.com", cameAfter: null, answer, reason: null });

async function write(key: string, events: readonly LogEvent[]): Promise<void> {
  for (const event of events) await appendEvent(sessionLogPath(folder, key), event);
}

const options = (extra: Partial<LogOptions> = {}): LogOptions => ({
  dataFolder: folder,
  timeZone: "Europe/Lisbon",
  day: "2026-11-17",
  tools,
  turnUnderWay: null,
  schedule: async (id) => (id === "water-1" ? { name: "Water", runningSlot: null } : null),
  waitingCalls: new Set(),
  scheduleRecords: async () => [],
  ...extra,
});

describe("the log", () => {
  it("has one row per request, newest first, its AI calls' cost summed, under it what was done and how the person answered, no row for the AI's own steps", async () => {
    await write("main-1", [
      start("2026-11-16T22:00:00Z"),
      said("2026-11-16T22:30:00Z", "Yesterday's words"),
      replied("2026-11-16T22:31:00Z", "Good night."),
      said("2026-11-17T09:00:00Z", "Email Ann"),
      called("2026-11-17T09:00:30Z", [["r1", "read_inbox", {}]], cents(0.02), 2),
      called("2026-11-17T09:01:00Z", [["c1", "send_email", { to: "ann@example.com" }]], cents(0.03)),
      answered("2026-11-17T09:01:30Z", "c1", "yes_once"),
      result("2026-11-17T09:02:00Z", "c1", "send_email"),
      replied("2026-11-17T09:02:30Z", "Sent.", cents(0.01)),
    ]);
    await write("schedule/water-1/2026-11-17T10:00:00.000Z", [start("2026-11-17T10:00:00Z"), said("2026-11-17T10:00:00Z", "Check the forecast"), replied("2026-11-17T10:00:10Z", "Rain at noon.", { kind: "free" })]);

    const rows = await logRows(options());
    expect(rows.map((row) => `${row.time} ${row.mark} ${row.text} · ${row.cost}`)).toEqual([
      "10:00 AM done Your schedule “Water” asked: “Check the forecast” · free (on this computer)",
      "9:00 AM done You: “Email Ann” · 6¢",
    ]);
    // Only what the person cares about, in receipts' words: the action and their answer, the searches; the inbox read
    // and the AI's steps aren't listed.
    expect(rows[1]!.items).toEqual([
      { time: "9:02 AM", mark: "done", text: "Sent an email to ann@example.com · you said yes · can't be undone" },
      { time: "9:00 AM", mark: "done", text: "Searched the web 2 times" },
    ]);
    // Every step one click deeper, oldest first.
    expect(rows[1]!.details.map((line) => line.text)).toEqual([
      "You: “Email Ann”",
      "The AI chose 1 next step · 2¢",
      "The AI chose 1 next step · 3¢",
      "Asked you: Send an email to ann@example.com · you said yes",
      "Send an email to ann@example.com · done · can't be undone",
      "Replied: “Sent.” · 1¢",
    ]);
  });

  it("marks a card's no ✗, a failure ⚠, and says the AI call that failed", async () => {
    await write("main-1", [
      start("2026-11-17T08:00:00Z"),
      said("2026-11-17T09:00:00Z", "Email Ann"),
      called("2026-11-17T09:01:00Z", [["c1", "send_email", { to: "ann@example.com" }]]),
      answered("2026-11-17T09:01:30Z", "c1", "no"),
      { type: "tool_result", at: "2026-11-17T09:01:30Z", toolCallId: "c1", toolName: "send_email", output: "Not run: the person said no", outcome: "failed", ended: "not_run" },
      replied("2026-11-17T09:02:00Z", "Not sent."),
      said("2026-11-17T09:10:00Z", "Try again"),
      { type: "model_call_failed", at: "2026-11-17T09:10:05Z", kind: "overloaded", message: "busy", usage: null, cost: null },
    ]);
    const [failed, refused] = await logRows(options());
    expect(refused).toMatchObject({ mark: "not_done", items: [{ mark: "not_done", text: "Not sent: an email to ann@example.com · you said no" }] });
    expect(failed).toMatchObject({ mark: "may_have_happened", items: [{ mark: "may_have_happened", text: "The AI call failed: the AI service is busy or down" }] });
  });

  it("says a call with no result as it is: waiting for the person's answer, under way, or cut off", async () => {
    const asking: LogEvent[] = [start("2026-11-17T08:00:00Z"), said("2026-11-17T09:00:00Z", "Email Ann"), called("2026-11-17T09:01:00Z", [["c1", "send_email", { to: "ann@example.com" }]])];
    await write("main-2", asking);
    await write("schedule/water-1/2026-11-17T10:00:00.000Z", [start("2026-11-17T10:00:00Z"), said("2026-11-17T10:00:00Z", "Email Bo"), called("2026-11-17T10:00:05Z", [["c2", "send_email", { to: "bo@example.com" }]])]);

    const waiting = await logRows(options({ turnUnderWay: "main-2", waitingCalls: new Set(["c1"]) }));
    expect(waiting.find((row) => row.text.startsWith("You:"))).toMatchObject({ mark: "waiting", items: [{ mark: "waiting", text: "Waiting for your answer: an email to ann@example.com" }] });
    // The schedule's run isn't open any more: it was cut off (a crash), so it may have partly happened.
    expect(waiting.find((row) => row.text.startsWith("Your schedule"))).toMatchObject({ mark: "may_have_happened", items: [{ mark: "may_have_happened", text: "May have partly happened: an email to bo@example.com · check before trying again" }] });

    const running = await logRows(options({ turnUnderWay: "main-2", schedule: async () => ({ name: "Water", runningSlot: "2026-11-17T10:00:00.000Z" }) }));
    expect(running.find((row) => row.text.startsWith("Your schedule"))).toMatchObject({ mark: "waiting", items: [{ text: "Under way: an email to bo@example.com" }] });
    // An earlier conversation's call can't still be running.
    const earlier = await logRows(options({ turnUnderWay: null }));
    expect(earlier.find((row) => row.text.startsWith("You:"))).toMatchObject({ mark: "may_have_happened" });
  });

  it("gives what comes just before a request, a switch of AI, to that request", async () => {
    await write("main-1", [start("2026-11-17T08:00:00Z"), said("2026-11-17T09:00:00Z", "Hi"), replied("2026-11-17T09:00:05Z", "Hello."), { type: "model_changed", at: "2026-11-17T09:30:00Z", model: "claude-opus-5-5" }, said("2026-11-17T09:31:00Z", "Again"), replied("2026-11-17T09:31:05Z", "Hello again.")]);
    const [again, hi] = await logRows(options());
    expect(again!.details.map((line) => line.text)).toEqual(["Went on with claude-opus-5-5, the AI you chose", "You: “Again”", "Replied: “Hello again.” · 1¢"]);
    expect(hi!.details.map((line) => line.text)).toEqual(["You: “Hi”", "Replied: “Hello.” · 1¢"]);
  });

  it("has a row for each run of a schedule that doesn't use the AI, from its record, and for the runs it missed", async () => {
    const definition = { id: "water-1", name: "Water", timing: { kind: "daily", times: ["09:00"], weekdays: [1, 2, 3, 4, 5, 6, 7] }, zone: "Europe/Lisbon", check: { kind: "always" }, action: { kind: "tell", text: "Water the plants" }, monthlyLimitUsd: 1, setUpAt: "2026-11-10T12:00:00.000Z" } as const;
    const briefing = { ...definition, id: "brief-1", name: "Briefing", action: { kind: "ask_model", instruction: "Summarise my day" } } as const;
    const records = [
      {
        id: "water-1",
        events: [
          { type: "defined", at: definition.setUpAt, definition },
          { type: "missed", at: "2026-11-17T08:00:00.000Z", count: 2, from: "2026-11-15T09:00:00.000Z", to: "2026-11-16T09:00:00.000Z" },
          { type: "run_claimed", at: "2026-11-17T09:00:00.000Z", runId: "r1", slot: "2026-11-17T09:00:00.000Z", finding: null, outsideContent: null },
          { type: "run_ended", at: "2026-11-17T09:00:01.000Z", runId: "r1", outcome: "done", detail: null },
          { type: "run_claimed", at: "2026-11-17T10:00:00.000Z", runId: "r2", slot: "2026-11-17T10:00:00.000Z", finding: null, outsideContent: null },
          { type: "run_ended", at: "2026-11-17T10:00:01.000Z", runId: "r2", outcome: "failed", detail: "hubnx Agent couldn't finish it or send you the result." },
          { type: "run_claimed", at: "2026-11-16T09:00:00.000Z", runId: "r0", slot: "2026-11-16T09:00:00.000Z", finding: null, outsideContent: null },
          { type: "run_ended", at: "2026-11-16T09:00:01.000Z", runId: "r0", outcome: "done", detail: null },
        ],
      },
      // A run that used the AI is its session's row, not said again from the record.
      { id: "brief-1", events: [{ type: "defined", at: briefing.setUpAt, definition: briefing }, { type: "run_claimed", at: "2026-11-17T07:00:00.000Z", runId: "b1", slot: "2026-11-17T07:00:00.000Z", finding: null, outsideContent: null }, { type: "run_ended", at: "2026-11-17T07:00:30.000Z", runId: "b1", outcome: "done", detail: null }] },
    ] as unknown as Awaited<ReturnType<LogOptions["scheduleRecords"]>>;
    const rows = await logRows(options({ scheduleRecords: async () => records }));
    expect(rows.map((row) => `${row.time} ${row.mark} ${row.text}`)).toEqual([
      "10:00 AM may_have_happened Your schedule “Water” didn't work: hubnx Agent couldn't finish it or send you the result.",
      "9:00 AM done Your schedule “Water” told you: “Water the plants”",
      "8:00 AM not_done Your schedule “Water” missed 2 runs: this computer was off or asleep",
    ]);
  });

  it("says a step asked again and done as done, with no empty request row, and doesn't mark a request for an AI call it went on from (step 3's review, core 3 and 4)", async () => {
    await write("main-1", [
      start("2026-11-17T08:00:00Z"),
      said("2026-11-17T09:00:00Z", "Email Ann"),
      { type: "model_call_failed", at: "2026-11-17T09:00:10Z", kind: "overloaded", message: "busy", usage: null, cost: null },
      called("2026-11-17T09:01:00Z", [["c1", "send_email", { to: "ann@example.com" }]]),
      answered("2026-11-17T09:16:00Z", "c1", "no_answer_in_time"),
      { type: "tool_result", at: "2026-11-17T09:16:00Z", toolCallId: "c1", toolName: "send_email", output: "Not run: no answer", outcome: "failed", ended: "not_run" },
      replied("2026-11-17T09:16:05Z", "Nobody answered, so it wasn't sent."),
      answered("2026-11-17T09:20:00Z", "c1~1", "yes_once"),
      { type: "asked_again", at: "2026-11-17T09:20:01Z", toolCallId: "c1", askedAs: "c1~1", outcome: "succeeded", output: "sent" },
      { type: "user_message", at: "2026-11-17T09:20:01Z", fromSurehand: true, content: [{ type: "text", text: "[Tuesday 17 November 2026 at 09:20, Europe/Lisbon]" }, { type: "text", text: "[hubnx Agent: the person asked to be asked again …]" }] },
    ]);
    const rows = await logRows(options());
    expect(rows.map((row) => row.text)).toEqual(["You: “Email Ann”"]);
    expect(rows[0]).toMatchObject({ mark: "done", items: [{ mark: "done", text: "Sent an email to ann@example.com · you said yes · can't be undone" }] });
    expect(rows[0]!.details.map((line) => line.text)).toContain("Asked again: done");
  });
});

