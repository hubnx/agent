// The person's log, as the app's Log shows it (docs/decisions/v1-step3.md › 3a and its review): one row per request,
// the person's message or a schedule's run, from every session the day touched, newest first. Each row says what all
// its AI calls cost together and, under it, only what the person cares about: what was done or not and how they
// answered, what failed, the searches. Every step is one click deeper (`details`). Built from the recorded events in
// fixed words (agent/activity.ts, agent/receipt.ts), never from the model's account of itself.
import { readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { activityLines, costsText, type ActivityLine } from "../agent/activity.ts";
import type { SafeTool } from "../agent/guard.ts";
import type { Mark } from "../agent/marks.ts";
import { actionOutcomes, type ActionOutcome } from "../agent/receipt.ts";
import { isPersonsOwn, readLog, type LogEvent } from "../agent/session-log.ts";
import type { CallCost } from "../models/index.ts";
import type { ScheduleDefinition, ScheduleEvent } from "../schedules/record.ts";
import { clockTime, instantOf } from "../schedules/zoned.ts";
import { readSandboxStarts, type SandboxStart } from "./sandbox-starts.ts";

/** A line under a request, or one of its steps: `time` as the person's clock shows it. */
export type LogItem = { readonly time: string; readonly mark: Mark | null; readonly text: string };

export type LogRow = {
  /** When it was asked, to find its place in the conversation. */
  readonly at: string;
  readonly time: string;
  /** How it went as a whole: waiting or under way, may have happened, done, or not done. */
  readonly mark: Mark;
  /** "You: “Email Ann”", "Your schedule “Water” asked: “Check the forecast”". */
  readonly text: string;
  /** What all its AI calls cost together; null when it made none. */
  readonly cost: string | null;
  readonly items: readonly LogItem[];
  /** Every step, oldest first. */
  readonly details: readonly LogItem[];
};

export type LogOptions = {
  readonly dataFolder: string;
  readonly timeZone: string;
  /** The person's calendar day, YYYY-MM-DD in their zone. */
  readonly day: string;
  readonly tools: readonly SafeTool[];
  /** The conversation's session key while a turn of it is under way now; null when none is (step 3's review, core 3). */
  readonly turnUnderWay: string | null;
  /** A schedule's name, and the slot of its run under way now (null: none); null for a schedule that's gone. */
  readonly schedule: (id: string) => Promise<{ readonly name: string; readonly runningSlot: string | null } | null>;
  /** The calls whose cards wait for the person now. */
  readonly waitingCalls: ReadonlySet<string>;
  /**
   * Every schedule's own record: a run that doesn't use the AI (a reminder) has no session, so its row comes from
   * here, as do the runs it missed.
   */
  readonly scheduleRecords: () => Promise<readonly { readonly id: string; readonly events: readonly ScheduleEvent[] }[]>;
  readonly limit?: number;
};

/** A day's rows, at most `limit`, newest first. */
export async function logRows(options: LogOptions): Promise<readonly LogRow[]> {
  const [year, month, date] = options.day.split("-").map(Number) as [number, number, number];
  const since = instantOf({ year, month, day: date, hour: 0, minute: 0 }, options.timeZone);
  const next = new Date(Date.UTC(year, month - 1, date + 1));
  const until = instantOf({ year: next.getUTCFullYear(), month: next.getUTCMonth() + 1, day: next.getUTCDate(), hour: 0, minute: 0 }, options.timeZone);
  const folder = join(options.dataFolder, "sessions");
  const files = await readdir(folder).catch(() => [] as string[]);
  const rows: LogRow[] = [];
  for (const file of files) {
    if (!file.endsWith(".jsonl")) continue;
    // Only a file written since the day began can hold its rows: the others aren't read at all.
    const changed = await stat(join(folder, file)).then((info) => info.mtimeMs, () => 0);
    if (changed < since.getTime()) continue;
    const key = decodeURIComponent(file.slice(0, -".jsonl".length));
    // A schedule's run after the day ends can hold none of its rows: not read (step 3's review, core 15).
    const slot = key.startsWith("schedule/") ? key.split("/")[2] ?? "" : "";
    if (slot !== "" && slot >= until.toISOString()) continue;
    const session = await sessionOf(key, options);
    if (session === null) continue;
    const { events } = await readLog(join(folder, file));
    for (const row of requestRows(events, session, options)) {
      const at = Date.parse(row.at);
      if (at >= since.getTime() && at < until.getTime()) rows.push(row);
    }
  }
  for (const record of await options.scheduleRecords()) {
    for (const row of scheduleRunRows(record.events, options.timeZone)) {
      const at = Date.parse(row.at);
      if (at >= since.getTime() && at < until.getTime()) rows.push(row);
    }
  }
  for (const start of await readSandboxStarts(options.dataFolder)) {
    const at = Date.parse(start.at);
    const row = sandboxStartRow(start, options.timeZone);
    if (row && at >= since.getTime() && at < until.getTime()) rows.push(row);
  }
  return rows.sort((a, b) => b.at.localeCompare(a.at)).slice(0, options.limit ?? 300);
}

/**
 * A start's sandbox as a row, when there's something to tell (v1-step7.md › Decided 8): commands off, or the
 * folders they may read, each under Details. A plain start on a Mac says nothing.
 */
export function sandboxStartRow(start: SandboxStart, timeZone: string): LogRow | null {
  const time = clockTime(start.at, timeZone);
  if (!start.ready) return { at: start.at, time, mark: "not_done", text: `hubnx Agent started; commands are off: ${start.reason}`, cost: null, items: [], details: [] };
  if (start.readOnly.length === 0) return null;
  const details = start.readOnly.map((folder) => ({ time, mark: null, text: `Commands can read, not change: ${folder}` }));
  return { at: start.at, time, mark: "done", text: `hubnx Agent started; commands can read, not change, ${start.readOnly.length === 1 ? "1 folder" : `${start.readOnly.length} folders`} of programs on your PATH`, cost: null, items: [], details };
}

type Session = {
  /** Who asks its requests: "You", or "Your schedule “Water” asked". */
  readonly askedBy: string;
  /** Its last request may still be under way: the current conversation, or a schedule's run still open. */
  readonly live: boolean;
};

async function sessionOf(key: string, options: LogOptions): Promise<Session | null> {
  if (key.startsWith("main-")) return { askedBy: "You", live: key === options.turnUnderWay };
  if (!key.startsWith("schedule/")) return null;
  const [, id = "", slot = ""] = key.split("/");
  const schedule = await options.schedule(id);
  return { askedBy: `Your schedule “${schedule?.name ?? "that's been deleted"}” asked`, live: schedule?.runningSlot === slot };
}

/**
 * What comes just before a request belongs to it: the AI the person switched to, a summary written to make room,
 * compaction's copies.
 */
const leadsIn = (event: LogEvent) => event.type === "series_started" || event.type === "model_changed" || event.type === "memory_changed" || ("copied" in event && event.copied === true);

function requestRows(events: readonly LogEvent[], session: Session, options: LogOptions): LogRow[] {
  const described = describer(options.tools);
  const lines = activityLines(events, { timeZone: options.timeZone, limit: Number.POSITIVE_INFINITY, askedBy: session.askedBy, describeCall: (tool, input) => described(tool, input)?.summary ?? null, undoable: (tool, input) => described(tool, input)?.undoable ?? null });
  const lineAt = new Map<number, ActivityLine>(lines.map((line) => [line.index, line]));
  // The person's requests, never hubnx Agent's own notes (an "Ask me again" result: step 3's review, core 4).
  const asks = events.flatMap((event, index) => (isPersonsOwn(event) && !event.copied ? [index] : []));
  const begins = asks.map((ask) => {
    let begin = ask;
    while (begin > 0 && leadsIn(events[begin - 1]!)) begin--;
    return begin;
  });
  return asks.map((ask, number) => {
    const from = number === 0 ? ask : begins[number]!;
    const to = begins[number + 1] ?? events.length;
    const group = events.slice(from, to);
    const last = number === asks.length - 1;
    // Under way only as the running hubnx Agent says: its turn, or a schedule's run still open (core 3).
    const underWay = session.live && last;
    const items = [
      ...actionOutcomes(group, options.tools, options.timeZone).map((outcome) => itemOf(outcome, { underWay, waiting: outcome.callId !== null && options.waitingCalls.has(outcome.callId) })),
      // What failed besides the actions: the AI's calls, the turn itself, the log.
      ...group.flatMap((event, offset) => {
        if (event.type !== "model_call_failed" && event.type !== "turn_interrupted" && event.type !== "log_repaired") return [];
        // A failed AI call the turn went on from (tried again, or the cap's yes) isn't a failure of the request (core 3).
        if (event.type === "model_call_failed" && group.slice(offset + 1).some((later) => later.type === "assistant_turn")) return [];
        const line = lineAt.get(from + offset);
        return line ? [{ time: line.time, mark: line.mark, text: line.text }] : [];
      }),
    ];
    const request = lineAt.get(ask)!;
    return {
      at: request.at,
      time: request.time,
      mark: markOf(items, underWay),
      text: request.text,
      cost: costsText(group.flatMap((event): CallCost[] => (event.type === "assistant_turn" && !event.copied ? [event.cost] : event.type === "summary_call" ? [event.cost] : event.type === "model_call_failed" && event.cost ? [event.cost] : []))),
      items,
      details: lines.filter((line) => line.index >= from && line.index < to).reverse().map((line) => ({ time: line.time, mark: line.mark, text: line.text })),
    };
  });
}

/**
 * A schedule's runs that didn't use the AI, from its record, and the runs it missed: "Your schedule “Water” told you:
 * “Water the plants”". A run that used the AI is the session's own row (requestRows), so it isn't said twice.
 */
function scheduleRunRows(events: readonly ScheduleEvent[], timeZone: string): LogRow[] {
  let definition: ScheduleDefinition | null = null;
  const claimed = new Map<string, { readonly at: string; readonly definition: ScheduleDefinition; readonly finding: string | null }>();
  const rows: LogRow[] = [];
  const row = (at: string, mark: Mark, text: string): LogRow => ({ at, time: clockTime(at, timeZone), mark, text, cost: null, items: [], details: [] });
  for (const event of events) {
    if (event.type === "defined") definition = event.definition;
    if (event.type === "snapshot") definition = event.state.definition;
    if (!definition) continue;
    if (event.type === "run_claimed" && definition.action.kind !== "ask_model") claimed.set(event.runId, { at: event.at, definition, finding: event.finding });
    if (event.type === "missed") rows.push(row(event.at, "not_done", `Your schedule “${definition.name}” missed ${event.count === null ? "its runs" : event.count === 1 ? "a run" : `${event.count} runs`}: this computer was off or asleep`));
    if (event.type !== "run_ended") continue;
    const run = claimed.get(event.runId);
    if (!run) continue;
    claimed.delete(event.runId);
    const told = run.definition.action.kind === "tell" ? run.definition.action.text : (run.finding ?? "what it found");
    if (event.outcome === "done") rows.push(row(run.at, "done", `Your schedule “${run.definition.name}” told you: ${quoted(told)}`));
    else if (event.outcome === "stopped") rows.push(row(run.at, "may_have_happened", `You stopped your schedule “${run.definition.name}”: it may have partly happened`));
    else if (event.outcome === "interrupted") rows.push(row(run.at, "may_have_happened", `Your schedule “${run.definition.name}” was cut off when hubnx Agent stopped: it may have partly happened`));
    else rows.push(row(run.at, "may_have_happened", `Your schedule “${run.definition.name}” didn't work: ${event.detail ?? "it failed"}`));
  }
  // Claimed and never ended: running now (a reminder's run takes a moment), or cut off by a crash, said at the next start.
  for (const run of claimed.values()) rows.push(row(run.at, "waiting", `Your schedule “${run.definition.name}” is running`));
  return rows;
}

function quoted(text: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length <= 80 ? `“${flat}”` : `“${flat.slice(0, 79)}…”`;
}

const answerWords: Record<NonNullable<ActionOutcome["answer"]>, string> = {
  yes_once: " · you said yes",
  yes_always: " · you said yes, always",
  yes_edited: " · you edited it and said yes",
  draft: " · saved as a draft",
  standing_yes: " · allowed by your standing yes",
  no: "",
  no_answer_in_time: "",
  refused: "",
};

function itemOf(outcome: ActionOutcome, state: { readonly underWay: boolean; readonly waiting: boolean }): LogItem {
  const at = { time: outcome.when };
  switch (outcome.kind) {
    case "done":
      return { ...at, mark: "done", text: `${outcome.what}${outcome.answer ? answerWords[outcome.answer] : ""}${outcome.undoable === false ? " · can't be undone" : ""}` };
    case "not_done":
      return { ...at, mark: "not_done", text: `${outcome.what} · ${outcome.why}` };
    case "failed":
    case "may_have_run":
      // "Couldn't set up the schedule" carries no reason: the AI's own slip, said in the app's words alone.
      return { ...at, mark: "may_have_happened", text: outcome.why ? `${outcome.what} · ${outcome.why}` : outcome.what };
    case "unfinished":
      // No result yet: waiting for the person, still running, or cut off when its turn can't still be running.
      if (state.waiting) return { ...at, mark: "waiting", text: `Waiting for your answer: ${outcome.what}` };
      if (state.underWay) return { ...at, mark: "waiting", text: `Under way: ${outcome.what}` };
      return { ...at, mark: "may_have_happened", text: `May have partly happened: ${outcome.what} · check before trying again` };
  }
}

/** The row's own mark: the most pressing of its lines', and waiting while its turn is under way. */
function markOf(items: readonly LogItem[], underWay: boolean): Mark {
  const seen = new Set(items.map((item) => item.mark));
  if (underWay || seen.has("waiting")) return "waiting";
  if (seen.has("may_have_happened")) return "may_have_happened";
  if (seen.has("not_done") && !seen.has("done")) return "not_done";
  return "done";
}

/** A tool's own description of a call, where the tool can give one; null when it can't (an old call's input). */
function describer(tools: readonly SafeTool[]) {
  return (tool: string, input: unknown) => {
    try {
      return tools.find((each) => each.spec.name === tool)?.safety.describe(input, { addressesSeen: new Set(), callId: "" }) ?? null;
    } catch {
      return null;
    }
  };
}
