// The spending cap, counted inside hubnx Agent before every model call, since providers' caps lag or are off by
// default (docs/port/asks-first.md). A wrapper around any
// provider, so every call (a turn's, a summary's) passes it.
//
// The month's file is the one record, for every process on the computer. Before a call, under a lock, the
// cap is checked and a "reserve" line holding the call's worst case is written; after it, a "settle" line
// corrects the reserve to the real cost. So a process that dies mid-call leaves its worst case counted, two
// processes can't each spend up to the cap, and a failed write keeps the reserve (step 3's review,
// 2026-11-13, found all three going wrong when totals lived in memory).

import { calendarDay, spendingMonth } from "../schedules/zoned.ts";
import { randomUUID } from "node:crypto";
import { mkdir, open, readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { callCost, costFromPrice, ModelError, priceOn, routePayer, searchPrices, type ModelPrice, type ModelProvider, type ModelRequest, type ModelRoute, type TokenPrices, type Usage } from "../models/index.ts";
import { withFileLock } from "./file-lock.ts";

export type LedgerEntry =
  /** Before a call: its worst case, counted until the call settles. */
  | { readonly kind: "reserve"; readonly at: string; readonly callId: string; readonly route: ModelRoute; readonly model: string; readonly usd: number; readonly source?: string }
  /** After it: the real cost less the reserve (usually negative), and how the real cost was found. */
  | {
      readonly kind: "settle";
      readonly at: string;
      readonly callId: string;
      readonly route: ModelRoute;
      readonly model: string;
      readonly usd: number;
      readonly basis: "reported_by_provider" | "price_table" | "price_table_at_most" | "worst_case" | "not_billed";
      readonly source?: string;
    };

/** A part of the month's spending with a limit of its own inside the cap: a schedule's ("schedule:<id>"). */
export type SpendingLimit = { readonly source: string; readonly capUsd: number; readonly name: string };

export type Reservation = { readonly callId: string; readonly month: string; readonly route: ModelRoute; readonly model: string; readonly usd: number; readonly spentBefore: number; readonly source: string | null };

export type SpendLedger = {
  spentInMonth(now: Date): Promise<number>;
  /** What one source (a schedule) has spent this month, calls in flight at their worst case. */
  spentBy(source: string, now: Date): Promise<number>;
  /** For `/cost`: spent today and this month, in the person's zone, calls in flight counted at their worst case. */
  summary(now: Date): Promise<{ readonly today: number; readonly month: number }>;
  /** Refuses (a `spending_cap` error) if `usd` would pass `capUsd`, or the limit's own cap; otherwise records the reserve. */
  reserve(call: { readonly route: ModelRoute; readonly model: string; readonly usd: number; readonly capUsd: number; readonly limit?: SpendingLimit; readonly provider: string; readonly now: Date }): Promise<Reservation>;
  /** Corrects a reserve to the real cost. If this write fails, the reserve stands: never undercounted. */
  settle(reservation: Reservation, actual: { readonly usd: number; readonly basis: Extract<LedgerEntry, { kind: "settle" }>["basis"] }, now: Date): Promise<void>;
};

/** A month of spending in `spend/YYYY-MM.jsonl` (UTC months), shared by every process on the computer. */
/** `timeZone`: the person's, read at each call, where the month and the day turn (UTC when not given). */
export function fileSpendLedger(dataFolder: string, options: { readonly timeZone?: () => string } = {}): SpendLedger {
  const folder = join(dataFolder, "spend");
  const lock = join(folder, ".lock");
  const pathFor = (month: string) => join(folder, `${month}.jsonl`);
  const zone = options.timeZone ?? (() => "UTC");
  const monthOf = (date: Date) => spendingMonth(date, zone());
  // What's been read of each month's file: only lines added since are read again, by any process.
  const read = new Map<string, { offset: number; total: number; bySource: Map<string, number> }>();

  async function total(month: string): Promise<number> {
    return (await totals(month)).total;
  }

  async function totals(month: string): Promise<{ total: number; bySource: ReadonlyMap<string, number> }> {
    const path = pathFor(month);
    const size = await stat(path).then((info) => info.size, () => 0);
    let seen = read.get(month) ?? { offset: 0, total: 0, bySource: new Map<string, number>() };
    if (size < seen.offset) seen = { offset: 0, total: 0, bySource: new Map<string, number>() }; // replaced by hand: read it all again
    if (size > seen.offset) {
      const file = await open(path, "r");
      try {
        const buffer = Buffer.alloc(size - seen.offset);
        await file.read(buffer, 0, buffer.length, seen.offset);
        const complete = buffer.subarray(0, buffer.lastIndexOf(0x0a) + 1);
        for (const line of complete.toString("utf8").split("\n")) {
          if (line === "") continue;
          try {
            const { usd, source } = JSON.parse(line) as { usd?: unknown; source?: unknown };
            // Only a real number counts: one line without one (a hand edit, another version) must never turn
            // the month's total into NaN, which passes every comparison (the second review, 2026-11-13).
            if (typeof usd === "number" && Number.isFinite(usd)) {
              seen.total += usd;
              if (typeof source === "string") seen.bySource.set(source, (seen.bySource.get(source) ?? 0) + usd);
            }
          } catch {
            // A line a crash cut short, sealed by the next write: a reserve whose call never started, or a
            // settle whose reserve then stands. Skipping it can only overcount.
          }
        }
        // A last line still being written (by another process) is read next time.
        seen.offset += complete.length;
      } finally {
        await file.close();
      }
    }
    read.set(month, seen);
    return seen;
  }

  async function append(month: string, entry: LedgerEntry): Promise<void> {
    const path = pathFor(month);
    const file = await open(path, "a+", 0o600);
    try {
      // A line a crash cut short would glue onto this one and spoil both: seal it first.
      const { size } = await file.stat();
      const last = Buffer.alloc(1);
      if (size > 0) await file.read(last, 0, 1, size - 1);
      await file.appendFile(`${size > 0 && last[0] !== 0x0a ? "\n" : ""}${JSON.stringify(entry)}\n`);
      await file.sync();
    } finally {
      await file.close();
    }
  }

  const locked = async <T>(work: () => Promise<T>): Promise<T> => {
    await mkdir(folder, { recursive: true });
    return withFileLock(lock, work);
  };

  return {
    spentInMonth: (now) => locked(() => total(monthOf(now))),
    spentBy: (source, now) => locked(async () => (await totals(monthOf(now))).bySource.get(source) ?? 0),
    summary: (now) =>
      locked(async () => {
        const day = calendarDay(now, zone());
        const text = await readFile(pathFor(monthOf(now)), "utf8").catch(() => "");
        // A call counts on the day it started: its settle may land after midnight.
        const startedOn = new Map<string, string>();
        let today = 0;
        for (const line of text.split("\n")) {
          try {
            const entry = JSON.parse(line) as Partial<LedgerEntry>;
            if (typeof entry.usd !== "number" || !Number.isFinite(entry.usd) || typeof entry.callId !== "string") continue;
            if (entry.kind === "reserve" && typeof entry.at === "string") startedOn.set(entry.callId, calendarDay(new Date(entry.at), zone()));
            if (startedOn.get(entry.callId) === day) today += entry.usd;
          } catch {
            // An empty or crash-cut line: skipped, as in the month's total.
          }
        }
        return { today, month: await total(monthOf(now)) };
      }),
    reserve: (call) =>
      locked(async () => {
        const month = monthOf(call.now);
        const { total: spent, bySource } = await totals(month);
        // Written so that anything not a real number refuses: `x > cap` is false for NaN, `!(x <= cap)` is true.
        if (![spent, call.usd, call.capUsd].every(Number.isFinite) || !(spent + call.usd <= call.capUsd)) {
          throw new ModelError({
            kind: "spending_cap",
            provider: call.provider,
            message: `This call could cost up to $${call.usd.toFixed(4)}, which would go over your monthly cap of $${call.capUsd.toFixed(2)} ($${spent.toFixed(2)} spent). Raise the cap to carry on.`,
            spendingLimit: "overall",
            refusedUsd: { worstCase: call.usd, spent },
          });
        }
        if (call.limit) {
          const spentHere = bySource.get(call.limit.source) ?? 0;
          if (!Number.isFinite(call.limit.capUsd) || !(spentHere + call.usd <= call.limit.capUsd)) {
            throw new ModelError({
              kind: "spending_cap",
              provider: call.provider,
              message: `${call.limit.name} could spend up to $${call.usd.toFixed(4)} on this run, which would go over its monthly limit of $${call.limit.capUsd.toFixed(2)} ($${spentHere.toFixed(2)} spent).`,
              spendingLimit: "schedule",
            });
          }
        }
        const source = call.limit?.source ?? null;
        const reservation: Reservation = { callId: randomUUID(), month, route: call.route, model: call.model, usd: call.usd, spentBefore: spent, source };
        await append(month, { kind: "reserve", at: call.now.toISOString(), callId: reservation.callId, route: call.route, model: call.model, usd: call.usd, ...(source ? { source } : {}) });
        return reservation;
      }),
    settle: (reservation, actual, now) =>
      locked(() => {
        // A real cost that's negative or not a number would lower the month's total: the worst case stands.
        const real = Number.isFinite(actual.usd) && actual.usd >= 0 ? actual : { usd: reservation.usd, basis: "worst_case" as const };
        // In the reserve's month, so a call that crosses midnight on the last day settles where it was counted.
        return append(reservation.month, { kind: "settle", at: now.toISOString(), callId: reservation.callId, route: reservation.route, model: reservation.model, usd: real.usd - reservation.usd, basis: real.basis, ...(reservation.source ? { source: reservation.source } : {}) });
      }),
  };
}

/** How much more a task may spend once the person says yes at the cap. */
export const taskAllowanceUsd = 1;

/**
 * "Finish just this task, up to $1 more" (docs/decisions/v1-screens.md › Step 3): the person's yes at the cap lets the
 * task under way spend up to $1 past the cap (or past what's spent, if that's more), in this month only, and lapses
 * when the task ends. The month's cap is unchanged (step 3's review, core 1 and 16).
 */
export function taskAllowance(monthNow: () => string) {
  let allowed: { readonly ceilingUsd: number; readonly month: string } | null = null;
  const current = () => (allowed !== null && allowed.month === monthNow() ? allowed : null);
  return {
    /** What this task may spend up to: its ceiling while allowed this month, the person's cap otherwise. */
    capFor: (capUsd: number) => Math.max(capUsd, current()?.ceilingUsd ?? capUsd),
    allowed: () => current() !== null,
    /** Room the yes would give a call: whether $1 more can cover it at all, so the card isn't offered when it can't. */
    wouldCover: (capUsd: number, spentUsd: number, worstCaseUsd: number) => spentUsd + worstCaseUsd <= Math.max(capUsd, spentUsd) + taskAllowanceUsd,
    grant(capUsd: number, spentUsd: number): void {
      allowed = { ceilingUsd: Math.max(capUsd, spentUsd) + taskAllowanceUsd, month: monthNow() };
    },
    lapse(): void {
      allowed = null;
    },
  };
}

export type TaskAllowance = ReturnType<typeof taskAllowance>;

export type CapOptions = {
  readonly route: ModelRoute;
  readonly capUsd: number;
  readonly ledger: SpendLedger;
  /** The person's conversation's: a task allowed a little past the cap. Schedules never get one. */
  readonly allowance?: TaskAllowance;
  /** Each call's worst case as it's reserved, for a card to say what the next step could cost. */
  readonly onReserved?: (worstCaseUsd: number) => void;
  /** A limit of its own inside the cap, for a schedule's runs. */
  readonly limit?: SpendingLimit;
  readonly now?: () => Date;
  /** Told once each time spending passes half the cap and four fifths of it in a month. */
  readonly onWarning?: (share: 0.5 | 0.8, spentUsd: number, capUsd: number) => void;
  /** Told when a call's real cost couldn't be written; its worst case stays counted. */
  readonly onLedgerError?: (error: unknown) => void;
  /** A model chosen from OpenRouter's catalog, with the catalog's price: what the cap reserves for it (v1-step2.md › 2d). */
  readonly catalogPrice?: { readonly model: string; readonly prices: TokenPrices } | null;
};

/** The most input one search's results may bring in, for the worst case: providers return about 2,000–8,000 tokens. */
const searchResultTokens = 10_000;

export function cappedProvider(inner: ModelProvider, options: CapOptions): ModelProvider {
  const now = options.now ?? (() => new Date());
  const provider = inner.displayName;
  return {
    displayName: inner.displayName,
    // Whatever the provider can search, the cap passes on: the turn reads it here (v1-step2.md › 2c).
    ...(inner.webSearch ? { webSearch: inner.webSearch } : {}),
    async *stream(request: ModelRequest) {
      // A plan's allowance and a runner on this computer cost no money.
      if (routePayer(options.route) !== "per_call") {
        yield* inner.stream(request);
        return;
      }
      const catalog = options.catalogPrice && options.catalogPrice.model === request.model ? ({ ...options.catalogPrice.prices, source: "OpenRouter's catalog", checked: now().toISOString().slice(0, 10) } satisfies ModelPrice) : undefined;
      const price = priceOn(options.route, request.model, now().toISOString().slice(0, 10)) ?? catalog;
      if (!price) {
        throw new ModelError({ kind: "spending_cap", provider, message: `hubnx Agent has no price for ${request.model}, so it can't keep it under your cap. Choose an AI hubnx Agent has prices for, or add this one's prices in settings.` });
      }
      // Every search the call may run counts in its worst case: its own price, and the results it brings in, billed
      // as input (step 2's review, models 2), which also decides whether long-context rates apply.
      const searches = request.webSearch?.maxUses ?? 0;
      const worstCase = costFromPrice(price, { inputTokens: estimateInputTokens(request) + searches * searchResultTokens, outputTokens: request.maxOutputTokens, cachedInputTokens: 0, cacheWriteInputTokens: null, reportedCostUsd: null }) + searches * (searchPrices[options.route]?.usdPerSearch ?? 0);
      let reservation: Reservation;
      try {
        reservation = await options.ledger.reserve({ route: options.route, model: request.model, usd: worstCase, capUsd: options.allowance?.capFor(options.capUsd) ?? options.capUsd, ...(options.limit ? { limit: options.limit } : {}), provider, now: now() });
        options.onReserved?.(worstCase);
      } catch (error) {
        // Past what the person allowed for this task: said as that, never asked again for the same task.
        if (error instanceof ModelError && error.spendingLimit === "overall" && options.allowance?.allowed()) {
          throw new ModelError({ kind: "spending_cap", provider, message: `This step could cost up to $${worstCase.toFixed(2)}, past the $${taskAllowanceUsd} more you allowed for this task over your monthly cap of $${options.capUsd.toFixed(2)}, so it stopped here. Raise the cap in Settings to carry on.`, spendingLimit: "task_allowance" });
        }
        if (error instanceof ModelError) throw error;
        // The record couldn't be checked (another window held it too long, or the disk failed): nothing is sent.
        throw new ModelError({ kind: "spending_cap", provider, message: "hubnx Agent couldn't check your spending record just now, so nothing was sent. Ask again in a moment.", cause: error });
      }
      let settled = false;
      const settle = async (usage: Usage | null, unbilled = false) => {
        if (settled) return;
        settled = true;
        const cost = usage ? callCost(options.route, request.model, usage, now()) : null;
        // A failed call that said nothing of its use may still have been billed: the reserve stands. Not one the service
        // never got or refused outright: a brief on a computer waking without its network used up its month's limit on
        // four tries that cost nothing (2026-12-30).
        const actual = unbilled ? ({ usd: 0, basis: "not_billed" } as const) : cost?.kind === "priced" ? { usd: cost.usd, basis: cost.basis } : ({ usd: worstCase, basis: "worst_case" } as const);
        try {
          await options.ledger.settle(reservation, actual, now());
          warn(reservation.spentBefore, await options.ledger.spentInMonth(now()));
        } catch (error) {
          // The reserve stands, so nothing is undercounted; a reply already paid for is never dropped for it.
          options.onLedgerError?.(error);
        }
      };
      try {
        for await (const event of inner.stream(request)) {
          if (event.type === "done") await settle(event.usage);
          yield event;
        }
      } catch (error) {
        // A reply that broke off part-way says nothing reliable about what it used: the counts it carries
        // were taken before most of the output streamed (the third review: 100 calls past a $0.02 cap).
        await settle(null, error instanceof ModelError && error.unbilled);
        throw error;
      } finally {
        // A caller that stopped reading still owes what the call cost.
        await settle(null);
      }
    },
  };

  function warn(before: number, after: number): void {
    for (const share of [0.5, 0.8] as const) {
      if (before < options.capUsd * share && after >= options.capUsd * share) options.onWarning?.(share, after, options.capUsd);
    }
  }
}

/**
 * An upper bound, not a guess: no token is shorter than a byte, so the request's UTF-8 size bounds its tokens
 * for text in any script (the second review, 2026-11-13: a per-character guess undercounted dense text). A
 * picture is billed by its size in pixels, not its bytes, so each counts a fixed, generous amount instead.
 */
const tokensPerPicture = 10_000;

function estimateInputTokens(request: ModelRequest): number {
  let pictures = 0;
  const withoutPictures = request.messages.map((message) =>
    message.role === "user"
      ? { ...message, content: message.content.map((part) => (part.type === "image" ? (pictures++, { type: "text", text: "" }) : part)) }
      : message,
  );
  return Buffer.byteLength(JSON.stringify([request.system, withoutPictures, request.tools])) + pictures * tokensPerPicture;
}
