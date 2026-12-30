// Each schedule's record, in two files changed under one lock (docs/port/schedules.md):
// - `schedules/<id>.jsonl`, append-only: everything that mattered (set up, changed, paused, each run claimed
//   and ended with what it found, failures, what the person was told). Past 1 MB it's moved to `archive/` and
//   restarted from a one-line snapshot, so reading it never grows without end (the schedules review).
// - `schedules/<id>.status.json`, rewritten whole: what the check saw last (a page's fingerprints, a feed's
//   items), the quiet checks, and a claim about to be written. Quiet checks change only this file.
//
// A run is claimed before it acts, so no process on the computer runs the same time twice (Claude's #99394,
// Hermes's #59229, OpenClaw's #42640). The claim is written in two steps that a crash can split: the status
// first (the check's new state and the claim "pending"), then the claim in the record. A pending claim the
// record lacks never started, so the next run finishes it: the finding is acted on once, never lost.

import { createHash, randomUUID } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { link, mkdir, open, readdir, readFile, rename, stat } from "node:fs/promises";
import { join } from "node:path";
import { withFileLock } from "../safety/file-lock.ts";
import { parseCheck, type CheckSpec, type CheckState } from "./checks.ts";
import { parseTiming, type Timing } from "./timing.ts";
import { isTimeZone } from "./zoned.ts";

export type Action =
  /** Fixed words, no model: "Call Mum". */
  | { readonly kind: "tell"; readonly text: string }
  /** The check's finding as it is, no model. */
  | { readonly kind: "tell_finding" }
  /** The model, given the instruction and the finding, in a short conversation of its own. */
  | { readonly kind: "ask_model"; readonly instruction: string };

export type ScheduleDefinition = {
  readonly id: string;
  /** The person's name for it: "Morning briefing". */
  readonly name: string;
  readonly timing: Timing;
  /** The time zone it was set up in, kept for every run and catch-up (docs/port/schedules.md › 6). */
  readonly zone: string;
  readonly check: CheckSpec;
  readonly action: Action;
  readonly monthlyLimitUsd: number;
  readonly setUpAt: string;
};

export type PausedBy = "person" | "failures" | "limit";

export type PendingClaim = { readonly runId: string; readonly slot: string; readonly finding: string | null; readonly outsideContent: string | null };

export type ScheduleEvent =
  | { readonly type: "defined"; readonly at: string; readonly definition: ScheduleDefinition }
  /** `month`: a pause for the monthly limit lasts until the month turns. */
  | { readonly type: "paused"; readonly at: string; readonly by: PausedBy; readonly month?: string }
  /** From `from` (when the month turned, for a limit's pause) or `at`: the times it was paused aren't missed runs. */
  | { readonly type: "resumed"; readonly at: string; readonly from?: string }
  | { readonly type: "deleted"; readonly at: string }
  /** A page's or feed's first look: what's there is remembered (in the status), nothing reported. */
  | { readonly type: "first_look"; readonly at: string; readonly slot: string; readonly summary: string }
  /** Written before the action: from here the time is used, whatever happens next. */
  | ({ readonly type: "run_claimed"; readonly at: string } & PendingClaim)
  | { readonly type: "run_ended"; readonly at: string; readonly runId: string; readonly outcome: "done" | "failed" | "interrupted" | "limit" | "stopped"; readonly detail: string | null }
  | { readonly type: "check_failed"; readonly at: string; readonly slot: string; readonly cause: string }
  /** A quiet check after failures: written only then, since it ends the run of failures. */
  | { readonly type: "check_ok"; readonly at: string; readonly slot: string }
  /** Times that passed without a run: the computer off or asleep, or an earlier run still going. */
  | { readonly type: "missed"; readonly at: string; readonly count: number | null; readonly from: string; readonly to: string }
  /** What the person was told, so a failure is told once, not every five minutes. */
  | { readonly type: "told"; readonly at: string; readonly about: "failing" | "works_again" | "paused" | "missed" | "interrupted" | "ran"; readonly text: string }
  /** The record so far, when an earlier record was moved to `archive/`. */
  | { readonly type: "snapshot"; readonly at: string; readonly state: RecordState };

export type OpenRun = { readonly runId: string; readonly slot: string; readonly finding?: string | null; readonly of?: ScheduleDefinition };

/** What the record alone says. */
export type RecordState = {
  readonly definition: ScheduleDefinition;
  readonly status: "active" | "paused" | "deleted";
  readonly pausedBy: PausedBy | null;
  readonly pausedMonth: string | null;
  /** The latest time handled in the record: run, failed, counted as missed, or resumed from. */
  readonly lastSlot: string | null;
  /**
   * A run under way, with what its check found and the schedule as it was then: a change since isn't this run's. A
   * record moved to the archive before 0.3.1 lacks both; the status then has the finding.
   */
  readonly openRun: OpenRun | null;
  readonly lastClaimRunId: string | null;
  readonly failuresInRow: number;
  readonly lastCause: string | null;
  /** When the current run of failures was told, or null when it hasn't been. */
  readonly failingToldAt: string | null;
  readonly lastEnded: { readonly at: string; readonly outcome: string; readonly detail: string | null } | null;
};

export type ScheduleState = RecordState & {
  /** What the check saw last, for this check; null before its first look. */
  readonly checkState: CheckState;
  /** A claim written to the status that the record lacks: it never started, and is finished next. */
  readonly pending: PendingClaim | null;
};

/** The status file. Losing it costs a repeated look; its claim step is what a crash may leave pending. */
type Status = {
  readonly lastQuietSlot: string | null;
  readonly day: string | null;
  readonly quietChecks: number;
  /** Which check `check` belongs to: a changed check starts with a first look. */
  readonly checkOf: string | null;
  readonly check: CheckState;
  readonly checkSlot: string | null;
  readonly pending: PendingClaim | null;
  /** The size of a record that couldn't be read when the person was told so: told again only if it changes. */
  readonly unreadableTold: number | null;
};

const emptyStatus: Status = { lastQuietSlot: null, day: null, quietChecks: 0, checkOf: null, check: null, checkSlot: null, pending: null, unreadableTold: null };
const largestRecordBytes = 1_000_000;
/** A finding kept in the record and given to the model: enough for 20 items or 40 lines. */
export const longestFinding = 6_000;

export function schedulesFolder(dataFolder: string): string {
  return join(dataFolder, "schedules");
}

/** A schedule that asks the model may spend this much a month unless the person says otherwise. */
export const defaultMonthlyLimitUsd = 1;

export function newScheduleId(): string {
  return randomUUID().slice(0, 8);
}

export function checkKey(check: CheckSpec): string {
  return createHash("sha256").update(JSON.stringify(check)).digest("hex").slice(0, 16);
}

export function scheduleStore(dataFolder: string) {
  const folder = schedulesFolder(dataFolder);
  const lock = join(dataFolder, "locks", "schedules.lock");
  const recordPath = (id: string) => join(folder, `${encodeURIComponent(id)}.jsonl`);
  const statusPath = (id: string) => join(folder, `${encodeURIComponent(id)}.status.json`);
  // What's been read of each record, folded as it's read: only lines added since are read again, and a
  // record moved to the archive (a new file) is read from its start.
  const read = new Map<string, { file: number; offset: number; state: RecordState | null }>();

  async function recordState(id: string): Promise<RecordState | null> {
    const path = recordPath(id);
    const info = await stat(path).catch(() => null);
    if (!info) return null;
    let seen = read.get(path);
    if (!seen || seen.file !== info.ino || info.size < seen.offset) seen = { file: info.ino, offset: 0, state: null };
    if (info.size > seen.offset) {
      const file = await open(path, "r");
      try {
        const buffer = Buffer.alloc(info.size - seen.offset);
        await file.read(buffer, 0, buffer.length, seen.offset);
        const complete = buffer.subarray(0, buffer.lastIndexOf(0x0a) + 1);
        // A line a crash cut short (sealed by the next write), a hand edit that isn't valid: skipped, never a
        // reason to stop. A claim is acted on only after it's whole on disk.
        for (const line of complete.toString("utf8").split("\n")) seen.state = foldOne(seen.state, parseEvent(line));
        seen.offset += complete.length;
      } finally {
        await file.close();
      }
    }
    read.set(path, seen);
    return seen.state;
  }

  async function status(id: string): Promise<Status> {
    try {
      const parsed = JSON.parse(await readFile(statusPath(id), "utf8")) as unknown;
      return typeof parsed === "object" && parsed !== null ? { ...emptyStatus, ...(parsed as Partial<Status>) } : emptyStatus;
    } catch {
      return emptyStatus;
    }
  }

  async function state(id: string): Promise<ScheduleState | null> {
    const record = await recordState(id);
    if (!record) return null;
    const saved = await status(id);
    const sameCheck = saved.checkOf === checkKey(record.definition.check);
    // A claim the record lacks, for this same check. Every claim is written to the status just before the
    // record, so the record's latest claim is the status's unless a crash fell between (a pause and resume
    // since doesn't make it handled: the second review).
    const pending = sameCheck && saved.pending && saved.pending.runId !== record.lastClaimRunId ? saved.pending : null;
    const slots = [record.lastSlot, saved.lastQuietSlot, sameCheck ? saved.checkSlot : null].filter((slot): slot is string => typeof slot === "string");
    const openRun = record.openRun && record.openRun.finding === undefined && saved.pending?.runId === record.openRun.runId ? { ...record.openRun, finding: saved.pending.finding } : record.openRun;
    return { ...record, openRun, lastSlot: slots.sort().at(-1) ?? null, checkState: sameCheck ? saved.check : null, pending };
  }

  async function append(id: string, added: readonly ScheduleEvent[]): Promise<void> {
    const file = await open(recordPath(id), "a+", 0o600);
    let size: number;
    try {
      ({ size } = await file.stat());
      const last = Buffer.alloc(1);
      if (size > 0) await file.read(last, 0, 1, size - 1);
      const text = `${size > 0 && last[0] !== 0x0a ? "\n" : ""}${added.map((event) => `${JSON.stringify(event)}\n`).join("")}`;
      await file.appendFile(text);
      await file.sync();
      size += Buffer.byteLength(text);
    } finally {
      await file.close();
    }
    if (size > largestRecordBytes) await archive(id);
  }

  /**
   * Moves a long record to `archive/` (kept, for the person's log) and restarts it from a snapshot. The record is
   * linked into the archive, then the snapshot replaces it in one step: a crash at any point leaves a record in
   * place (moving it first lost the schedule when a crash fell between the two moves: the second review).
   */
  async function archive(id: string): Promise<void> {
    const current = await recordState(id);
    if (!current) return;
    const at = new Date().toISOString();
    await mkdir(join(folder, "archive"), { recursive: true });
    const fresh = `${recordPath(id)}.${process.pid}.${randomUUID()}.tmp`;
    await writeDurably(fresh, `${JSON.stringify({ type: "snapshot", at, state: current } satisfies ScheduleEvent)}\n`);
    await link(recordPath(id), join(folder, "archive", `${encodeURIComponent(id)}-${at.replaceAll(":", "-")}-${randomUUID().slice(0, 8)}.jsonl`));
    await rename(fresh, recordPath(id));
  }

  async function writeStatus(id: string, next: Status): Promise<void> {
    const temporary = `${statusPath(id)}.${process.pid}.${randomUUID()}.tmp`;
    await writeDurably(temporary, JSON.stringify(next));
    await rename(temporary, statusPath(id));
  }

  const locked = async <T>(work: () => Promise<T>): Promise<T> => {
    await mkdir(folder, { recursive: true });
    await mkdir(join(dataFolder, "locks"), { recursive: true });
    return withFileLock(lock, work);
  };

  return {
    /** Every schedule's id, deleted ones included (their records stay, for the person's log). */
    async ids(): Promise<string[]> {
      const names = await readdir(folder).catch(() => [] as string[]);
      return names.filter((name) => name.endsWith(".jsonl")).map((name) => decodeURIComponent(name.slice(0, -".jsonl".length))).sort();
    },
    state: (id: string) => locked(() => state(id)),
    /** Every event, read fresh from the start: for the person's log and for tests. */
    async events(id: string): Promise<ScheduleEvent[]> {
      const text = await readFile(recordPath(id), "utf8").catch(() => "");
      return text.split("\n").flatMap((line) => {
        const event = parseEvent(line);
        return event ? [event] : [];
      });
    },
    /** Appends under the lock; `when` sees the state first and returns the events to add, or none. */
    change: <T>(id: string, when: (state: ScheduleState | null) => { readonly add: readonly ScheduleEvent[]; readonly result: T }): Promise<T> =>
      locked(async () => {
        const decided = when(await state(id));
        if (decided.add.length > 0) await append(id, decided.add);
        return decided.result;
      }),
    /**
     * A check that found nothing: the status only. Its state is saved too (a feed's items move on), unless the
     * schedule's check was changed while it ran: then it belongs to a check that's gone (the second review).
     */
    recordQuiet: (id: string, slot: string, day: string, checkState: CheckState, ranCheck: CheckSpec) =>
      locked(async () => {
        const record = await recordState(id);
        if (!record || checkKey(record.definition.check) !== checkKey(ranCheck)) return;
        const before = await status(id);
        await writeStatus(id, { ...before, lastQuietSlot: slot, day, quietChecks: before.day === day ? before.quietChecks + 1 : 1, checkOf: checkKey(ranCheck), check: checkState, checkSlot: slot });
      }),
    /** A first look: what the check saw goes in the status, the summary in the record, after `first` (a definition, when it's set up). */
    recordFirstLook: (id: string, slot: string, checkState: CheckState, summary: string, ranCheck: CheckSpec, first: readonly ScheduleEvent[] = []) =>
      locked(async () => {
        if (first.length > 0) await append(id, first);
        const record = await recordState(id);
        if (!record || checkKey(record.definition.check) !== checkKey(ranCheck)) return;
        await writeStatus(id, { ...(await status(id)), checkOf: checkKey(ranCheck), check: checkState, checkSlot: slot });
        await append(id, [{ type: "first_look", at: new Date().toISOString(), slot, summary }]);
      }),
    /**
     * Claims a time before acting on it: refused when the schedule isn't active, is running, or that time is
     * already handled. The status (the check's new state, the claim pending) is written before the record.
     */
    claim: (id: string, claim: Omit<PendingClaim, "runId"> & { readonly checkState: CheckState; readonly ranCheck: CheckSpec }) =>
      locked(async (): Promise<string | null> => {
        const fresh = await state(id);
        if (!fresh || fresh.status !== "active" || fresh.openRun || fresh.pending || (fresh.lastSlot !== null && fresh.lastSlot >= claim.slot)) return null;
        // Found by a check that has since been changed: not this schedule's finding any more.
        if (checkKey(fresh.definition.check) !== checkKey(claim.ranCheck)) return null;
        const pending: PendingClaim = { runId: randomUUID(), slot: claim.slot, finding: claim.finding === null ? null : claim.finding.slice(0, longestFinding), outsideContent: claim.outsideContent };
        if (fresh.definition.check.kind !== "always") await writeStatus(id, { ...(await status(id)), checkOf: checkKey(fresh.definition.check), check: claim.checkState, checkSlot: claim.slot, pending });
        await append(id, [{ type: "run_claimed", at: new Date().toISOString(), ...pending }]);
        return pending.runId;
      }),
    /** Finishes a claim a crash left pending: the record gets the claim it lacks, and the run acts on it. */
    claimPending: (id: string) =>
      locked(async (): Promise<PendingClaim | null> => {
        const fresh = await state(id);
        if (!fresh?.pending || fresh.status !== "active" || fresh.openRun) return null;
        await append(id, [{ type: "run_claimed", at: new Date().toISOString(), ...fresh.pending }]);
        return fresh.pending;
      }),
    quiet: (id: string) => locked(async () => status(id)),
    /** Whether the person should be told this record can't be read: once for each version of the file. */
    tellUnreadable: (id: string) =>
      locked(async () => {
        const size = await stat(recordPath(id)).then((info) => info.size, () => 0);
        if (size === 0 || (await recordState(id)) !== null) return false;
        const before = await status(id);
        if (before.unreadableTold === size) return false;
        await writeStatus(id, { ...before, unreadableTold: size });
        return true;
      }),
  };
}

export type ScheduleStore = ReturnType<typeof scheduleStore>;

/**
 * The schedules as they stand, read without the lock and without waiting: for the sentence on an approval
 * card, which is built the moment the model asks. A line being written is simply not seen yet.
 */
export function readSchedulesNow(dataFolder: string): { readonly id: string; readonly state: RecordState }[] {
  const folder = schedulesFolder(dataFolder);
  let names: string[];
  try {
    names = readdirSync(folder).filter((name) => name.endsWith(".jsonl"));
  } catch {
    return [];
  }
  return names.flatMap((name) => {
    let text: string;
    try {
      text = readFileSync(join(folder, name), "utf8");
    } catch {
      return [];
    }
    const state = text.split("\n").reduce<RecordState | null>((so, line) => foldOne(so, parseEvent(line)), null);
    return state ? [{ id: decodeURIComponent(name.slice(0, -".jsonl".length)), state }] : [];
  });
}

/** One line as an event, or null when it isn't a valid one. */
function parseEvent(line: string): ScheduleEvent | null {
  if (line.trim() === "") return null;
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch {
    return null;
  }
  if (typeof value !== "object" || value === null) return null;
  const event = value as Record<string, unknown>;
  const text = (name: string) => typeof event[name] === "string";
  if (!text("type") || !text("at")) return null;
  const valid = (() => {
    switch (event["type"]) {
      case "defined":
        return validDefinition(event["definition"]);
      case "paused":
        return event["by"] === "person" || event["by"] === "failures" || event["by"] === "limit";
      case "resumed":
      case "deleted":
        return true;
      case "first_look":
      case "check_ok":
        return text("slot");
      case "run_claimed":
        return text("runId") && text("slot");
      case "run_ended":
        return text("runId") && text("outcome");
      case "check_failed":
        return text("slot") && text("cause");
      case "missed":
        return text("from") && text("to");
      case "told":
        return text("about");
      case "snapshot": {
        const state = event["state"];
        return typeof state === "object" && state !== null && validDefinition((state as Record<string, unknown>)["definition"]);
      }
      default:
        return false;
    }
  })();
  return valid ? (event as unknown as ScheduleEvent) : null;
}

function validDefinition(value: unknown): value is ScheduleDefinition {
  if (typeof value !== "object" || value === null) return false;
  const definition = value as Record<string, unknown>;
  const action = (typeof definition["action"] === "object" && definition["action"] !== null ? definition["action"] : {}) as Record<string, unknown>;
  const limit = definition["monthlyLimitUsd"];
  return (
    typeof definition["id"] === "string" &&
    typeof definition["name"] === "string" &&
    typeof definition["zone"] === "string" &&
    isTimeZone(definition["zone"]) &&
    typeof parseTiming(definition["timing"]) === "object" &&
    typeof parseCheck(definition["check"]) === "object" &&
    (action["kind"] === "tell_finding" || (action["kind"] === "tell" && typeof action["text"] === "string") || (action["kind"] === "ask_model" && typeof action["instruction"] === "string")) &&
    typeof limit === "number" &&
    Number.isFinite(limit) &&
    limit >= 0 &&
    typeof definition["setUpAt"] === "string" &&
    Number.isFinite(Date.parse(definition["setUpAt"]))
  );
}

/** Every event as the state it leaves; for tests and the person's log. */
export function fold(events: readonly ScheduleEvent[]): RecordState | null {
  return events.reduce<RecordState | null>(foldOne, null);
}

function foldOne(state: RecordState | null, event: ScheduleEvent | null): RecordState | null {
  if (event === null) return state;
  const later = (a: string | null, b: string) => (a === null || b > a ? b : a);
  if (event.type === "snapshot") return event.state.openRun ? { ...event.state, openRun: { of: event.state.definition, ...event.state.openRun } } : event.state;
  if (event.type === "defined") {
    // A change keeps the schedule's history: its last time, a run under way, and a pause the person chose
    // (a change isn't a resume). A pause for failures or the limit ends: the change is the fix.
    const keepsPause = state?.status === "paused" && state.pausedBy === "person";
    return {
      definition: event.definition,
      status: keepsPause ? "paused" : "active",
      pausedBy: keepsPause ? "person" : null,
      pausedMonth: null,
      lastSlot: state?.lastSlot ?? null,
      openRun: state?.openRun ?? null,
      lastClaimRunId: state?.lastClaimRunId ?? null,
      failuresInRow: 0,
      lastCause: null,
      failingToldAt: null,
      lastEnded: state?.lastEnded ?? null,
    };
  }
  if (state === null) return null;
  switch (event.type) {
    case "paused":
      return state.status === "deleted" ? state : { ...state, status: "paused", pausedBy: event.by, pausedMonth: event.month ?? null };
    case "resumed":
      return state.status === "deleted" ? state : { ...state, status: "active", pausedBy: null, pausedMonth: null, failuresInRow: 0, failingToldAt: null, lastSlot: later(state.lastSlot, event.from ?? event.at) };
    case "deleted":
      return { ...state, status: "deleted" };
    case "first_look":
      return { ...state, lastSlot: later(state.lastSlot, event.slot) };
    case "run_claimed":
      return { ...state, lastSlot: later(state.lastSlot, event.slot), openRun: { runId: event.runId, slot: event.slot, finding: event.finding, of: state.definition }, lastClaimRunId: event.runId };
    case "run_ended": {
      // An interruption (hubnx Agent closed mid-run) or the person's Stop isn't the schedule failing: it neither counts
      // toward the pause after five failures nor ends a run of them (the second review; 0.1.1 for Stop).
      const failed = event.outcome === "failed";
      return {
        ...state,
        openRun: state.openRun?.runId === event.runId ? null : state.openRun,
        failuresInRow: event.outcome === "done" ? 0 : failed ? state.failuresInRow + 1 : state.failuresInRow,
        lastCause: failed ? event.detail : event.outcome === "done" ? null : state.lastCause,
        failingToldAt: event.outcome === "done" ? null : state.failingToldAt,
        lastEnded: { at: event.at, outcome: event.outcome, detail: event.detail },
      };
    }
    case "check_failed":
      return { ...state, lastSlot: later(state.lastSlot, event.slot), failuresInRow: state.failuresInRow + 1, lastCause: event.cause, lastEnded: { at: event.at, outcome: "failed", detail: event.cause } };
    case "check_ok":
      return { ...state, lastSlot: later(state.lastSlot, event.slot), failuresInRow: 0, lastCause: null, failingToldAt: null, lastEnded: { at: event.at, outcome: "done", detail: null } };
    case "missed":
      return { ...state, lastSlot: later(state.lastSlot, event.to) };
    case "told":
      return event.about === "failing" ? { ...state, failingToldAt: event.at } : state;
  }
}

async function writeDurably(path: string, text: string): Promise<void> {
  const file = await open(path, "w", 0o600);
  try {
    await file.writeFile(text);
    await file.sync();
  } finally {
    await file.close();
  }
}
