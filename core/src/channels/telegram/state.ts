// What the Telegram channel keeps, in the data folder's `telegram/` (docs/port/telegram.md › 2, 5):
// - `owner.json`: the paired person's numeric Telegram id and private chat id (never a username, which changes);
// - `pairing.json`: the one-time code waiting to be sent, and when it expires;
// - `inbox.jsonl`: every update, saved before Telegram is told it arrived, then marked handled: an update is
//   handled once, and one saved but not handled (a crash mid-turn) is handled after the restart;
// - `outbox.jsonl`: every reply queued, then marked sent or given up.

import { randomBytes } from "node:crypto";
import { mkdir, open, readFile } from "node:fs/promises";
import { writeWhole } from "../../storage/index.ts";
import { join } from "node:path";
import type { InlineButton, TelegramUpdate } from "./api.ts";

export type Owner = { readonly userId: number; readonly chatId: number; readonly pairedAt: string; readonly botName: string };
export type Pairing = { readonly code: string; readonly expiresAt: string; readonly wrongTries: number };
export type Outgoing = { readonly id: string; readonly chatId: number; readonly html: string; readonly plain: string; readonly buttons?: readonly (readonly InlineButton[])[]; readonly silent?: true };

type InboxLine = { readonly kind: "received"; readonly update: TelegramUpdate } | { readonly kind: "handled"; readonly updateId: number } | { readonly kind: "offset"; readonly next: number };
type OutboxLine = ({ readonly kind: "queued" } & Outgoing) | { readonly kind: "sent"; readonly id: string; readonly messageId: number } | { readonly kind: "gave_up"; readonly id: string; readonly why: string };

const pairingMinutes = 10;
/** Past this many lines the inbox is rewritten to what's still unhandled and where polling picks up. */
const inboxLinesKept = 5_000;

export function telegramState(dataFolder: string, options: { readonly linesKept?: number } = {}) {
  const linesKept = options.linesKept ?? inboxLinesKept;
  const folder = join(dataFolder, "telegram");
  const path = (name: string) => join(folder, name);
  // Every inbox and outbox write, the rewrites included, one after another: a write during a rewrite went to the
  // file the rewrite was replacing (the Telegram review).
  let writes: Promise<unknown> = Promise.resolve();
  const inOrder = <T>(work: () => Promise<T>): Promise<T> => {
    const next = writes.then(work, work);
    writes = next.catch(() => undefined);
    return next;
  };

  async function readJson<T>(name: string): Promise<T | null> {
    try {
      return JSON.parse(await readFile(path(name), "utf8")) as T;
    } catch {
      return null;
    }
  }

  /** Replaces a file whole (storage/write-whole.ts): a crash leaves the old or the new, never half of each. */
  const replaceWhole = (name: string, text: string) => writeWhole(path(name), text);
  const writeJson = (name: string, value: unknown) => replaceWhole(name, JSON.stringify(value));
  const asLines = (entries: readonly unknown[]) => entries.map((entry) => `${JSON.stringify(entry)}\n`).join("");

  async function append(name: string, lines: readonly unknown[]): Promise<void> {
    await mkdir(folder, { recursive: true, mode: 0o700 });
    const file = await open(path(name), "a", 0o600);
    try {
      await file.appendFile(asLines(lines));
      await file.sync();
    } finally {
      await file.close();
    }
  }

  // The inbox, read once and then kept up to date here: polling never reads the whole file again. Loaded once even
  // when asked for twice at once (two copies would each miss the other's writes), and every write waits for the
  // load, a rewrite at loading included.
  type Inbox = { received: Map<number, TelegramUpdate>; handled: Set<number>; next: number; lines: number };
  let inboxLoad: Promise<Inbox> | null = null;
  const loadInbox = () => (inboxLoad ??= readInbox().catch((error: unknown) => {
    inboxLoad = null;
    throw error;
  }));
  async function readInbox(): Promise<Inbox> {
    const loaded: Inbox = { received: new Map(), handled: new Set(), next: 0, lines: 0 };
    for (const line of await lines<InboxLine>("inbox.jsonl")) {
      loaded.lines++;
      if (line.kind === "received") {
        loaded.received.set(line.update.update_id, line.update);
        loaded.next = Math.max(loaded.next, line.update.update_id + 1);
      } else if (line.kind === "handled") loaded.handled.add(line.updateId);
      else loaded.next = Math.max(loaded.next, line.next);
    }
    if (loaded.lines > linesKept) await compactInbox(loaded);
    return loaded;
  }
  /** Rewrites the inbox to the updates not yet handled and the place polling picks up from. */
  async function compactInbox(inbox: Inbox): Promise<void> {
    const kept: InboxLine[] = [{ kind: "offset", next: inbox.next }, ...[...inbox.received.values()].filter((update) => !inbox.handled.has(update.update_id)).map((update): InboxLine => ({ kind: "received", update }))];
    await replaceWhole("inbox.jsonl", asLines(kept));
    inbox.received = new Map(kept.flatMap((line) => (line.kind === "received" ? [[line.update.update_id, line.update] as const] : [])));
    inbox.handled = new Set();
    inbox.lines = kept.length;
  }

  // The outbox, read once and kept here: only replies not yet settled; the file rewritten past its limit, so a year
  // of replies isn't read before every send (the Telegram review).
  type Outbox = { pending: Map<string, Outgoing>; lines: number };
  let outboxLoad: Promise<Outbox> | null = null;
  const loadOutbox = () => (outboxLoad ??= readOutbox().catch((error: unknown) => {
    outboxLoad = null;
    throw error;
  }));
  async function readOutbox(): Promise<Outbox> {
    const loaded: Outbox = { pending: new Map(), lines: 0 };
    for (const line of await lines<OutboxLine>("outbox.jsonl")) {
      loaded.lines++;
      if (line.kind === "queued") {
        const { kind: _kind, ...message } = line;
        loaded.pending.set(line.id, message);
      } else loaded.pending.delete(line.id);
    }
    return loaded;
  }
  function outboxWrite(line: OutboxLine): Promise<void> {
    return inOrder(async () => {
      const known = await loadOutbox();
      await append("outbox.jsonl", [line]);
      known.lines++;
      if (line.kind === "queued") {
        const { kind: _kind, ...message } = line;
        known.pending.set(line.id, message);
      } else known.pending.delete(line.id);
      if (known.lines > linesKept) {
        const kept: OutboxLine[] = [...known.pending.values()].map((message) => ({ kind: "queued", ...message }));
        await replaceWhole("outbox.jsonl", asLines(kept));
        known.lines = kept.length;
      }
    });
  }

  async function lines<T>(name: string): Promise<T[]> {
    const text = await readFile(path(name), "utf8").catch(() => "");
    return text.split("\n").flatMap((line) => {
      try {
        return line.trim() === "" ? [] : [JSON.parse(line) as T];
      } catch {
        return []; // A line a crash cut short: never acted on, since nothing acts before its line is whole.
      }
    });
  }

  return {
    owner: () => readJson<Owner>("owner.json"),
    setOwner: (owner: Owner) => writeJson("owner.json", owner),
    /** The bot's own BotFather name, kept before hubnx Agent first renames it, to give back (step 3's review, telegram 14). */
    originalName: () => readJson<string>("original-name.json"),
    setOriginalName: (name: string) => writeJson("original-name.json", name),
    /** Unpaired: the bot disconnected from hubnx Agent (the app's Settings), its pairing gone with it. */
    async forget(): Promise<void> {
      await writeJson("owner.json", null);
      await writeJson("pairing.json", null);
    },

    /** A new one-time code, replacing any earlier one: random, for the `start` link (letters, digits, `_`, `-`). */
    async newPairing(now: Date): Promise<Pairing> {
      const pairing: Pairing = { code: randomBytes(18).toString("base64url"), expiresAt: new Date(now.getTime() + pairingMinutes * 60_000).toISOString(), wrongTries: 0 };
      await writeJson("pairing.json", pairing);
      return pairing;
    },
    pairing: () => readJson<Pairing>("pairing.json"),
    setPairing: (pairing: Pairing | null) => writeJson("pairing.json", pairing),

    /** Saves updates before Telegram is told they arrived; ones already saved are skipped. Returns the new ones. */
    receive: (updates: readonly TelegramUpdate[]): Promise<TelegramUpdate[]> => inOrder(async () => {
      const known = await loadInbox();
      // Older than where polling picks up, or saved already: Telegram sending it again.
      const fresh = updates.filter((update) => update.update_id >= known.next && !known.received.has(update.update_id));
      if (fresh.length > 0) {
        await append("inbox.jsonl", fresh.map((update): InboxLine => ({ kind: "received", update })));
        for (const update of fresh) {
          known.received.set(update.update_id, update);
          known.next = Math.max(known.next, update.update_id + 1);
        }
        known.lines += fresh.length;
      }
      return fresh;
    }),
    markHandled: (updateId: number): Promise<void> => inOrder(async () => {
      const known = await loadInbox();
      await append("inbox.jsonl", [{ kind: "handled", updateId } satisfies InboxLine]);
      known.handled.add(updateId);
      if (++known.lines > linesKept) await compactInbox(known);
    }),
    /** Updates saved but never handled: a crash came between. */
    async unhandled(): Promise<TelegramUpdate[]> {
      const known = await loadInbox();
      return [...known.received.values()].filter((update) => !known.handled.has(update.update_id)).sort((a, b) => a.update_id - b.update_id);
    },
    /** Where polling picks up: after the newest update saved. */
    nextOffset: async () => (await loadInbox()).next,

    queue: (message: Outgoing) => outboxWrite({ kind: "queued", ...message }),
    markSent: (id: string, messageId: number) => outboxWrite({ kind: "sent", id, messageId }),
    giveUp: (id: string, why: string) => outboxWrite({ kind: "gave_up", id, why }),
    /** Replies queued and neither sent nor given up, oldest first. */
    unsent: async (): Promise<Outgoing[]> => [...(await loadOutbox()).pending.values()],
    lastPollAt: async () => (await readJson<{ at: string }>("polled.json"))?.at ?? null,
    setLastPollAt: (at: Date) => writeJson("polled.json", { at: at.toISOString() }),
  };
}

export type TelegramState = ReturnType<typeof telegramState>;
