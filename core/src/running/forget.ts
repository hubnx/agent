// "Also in 3 past conversations · Show · Delete those too" (docs/decisions/v1-step4.md › 4c, Decided 2
// and 5): where else a forgotten fact still is, found by the search's own words, shown sentence by sentence
// (one row per sentence the person said: the window's and Telegram's copies of it fold into its conversation's row),
// and exactly the ticked rows replaced by "[forgotten on 17 November]". Only hubnx Agent's own data folder, never another
// app's. Every text field of a record is walked, never its ids, times or kinds; a conversation edited has its
// provider-only reasoning dropped (as switching the AI drops it); an import's search index is made again from the
// files it indexed. The caller holds hubnx Agent stopped meanwhile and starts it again after (step 4's review, F3).

import { createHash } from "node:crypto";
import { readdir, readFile, rm, stat } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import { join, relative } from "node:path";
import { importFolder, importsFolder, indexKept, readPlan, sourceTitles, type KeptFile } from "../imports/index.ts";
import { bare, forgottenMarker, isForgottenMarker, readMemoryText, termsOf, withMemoryLock, writeWholeFile } from "../memory/index.ts";
import { calendarDate } from "../schedules/index.ts";

export type CopyKind = "conversation" | "memory_copy" | "window" | "telegram" | "notes" | "schedule" | "import" | "backup" | "record";

/** One row: a place the fact still is, as the person sees it before anything goes. */
export type FoundCopy = {
  readonly id: string;
  readonly kind: CopyKind;
  /** "A conversation" · "hubnx Agent's copy of its memory, in a conversation" · "hubnx Agent's notes" · "What hubnx Agent kept from OpenClaw". */
  readonly where: string;
  /** "November 17", in the person's words; null when the place has no date. */
  readonly when: string | null;
  /** The sentence itself, or what deleting it means where it can't be edited. */
  readonly sentence: string;
  /** The file it's in, relative to the data folder: what a conversation is counted by. */
  readonly file: string;
  /** False for a file that would go whole: the person ticks that themselves (step 4's review, F10). */
  readonly startsTicked: boolean;
};

export type CopiesFound = {
  readonly copies: readonly FoundCopy[];
  /** Files too big to search, by name: said, never skipped in silence (F8). */
  readonly notSearched: readonly string[];
};

type Options = { readonly timeZone: string; readonly now: Date };

// Words too common to say what a fact is about: a match needs the fact's own words.
const common = new Set("a an and are as at be but by for from has have he her his i in is it its me my of on or our she so that the their them they this to was we were will with you your am do does did not no yes".split(" "));
// A record's fields that are never something said: ids, times, kinds, fingerprints and tool schemas. A failed card's
// reason (`ended`, `outcome`) is text, and walked (F14).
const notText = new Set(["type", "kind", "at", "id", "toolCallId", "askedAs", "callId", "route", "model", "hash", "toolName", "stopReason", "usage", "cost", "memoryVersions", "tools", "by", "via", "answerBy", "timeZone", "tool", "replay", "undoes", "file", "fingerprint", "ledgerKey", "ledgerKeys", "update_id", "message_id", "chat"]);
// Other apps' files an import archived that can be read as text and edited in place; anything else goes whole (F10).
const textFile = /\.(md|markdown|txt|json|jsonl|json5|yaml|yml|toml|ini|csv|log|html|xml|py|sh|js|ts)$/i;
const cjk = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
/** A file bigger than this isn't read: it's named as not searched. */
const largestRead = 64 * 1024 * 1024;

/** A text's sentences and what separates them, so a text can be put back together with some replaced. */
function sentencesOf(text: string): string[] {
  return text.split(/(\n+|(?<=[.!?…。！？]["”’)]?)\s+)/u);
}

/**
 * Whether a sentence holds the fact: for any one of the fact's own sentences (a line may hold two: F1), most of its
 * own words, all of a short one's; a sentence of single Chinese, Japanese or Korean characters needs nearly all (F9).
 */
export function factMatcher(fact: string): (sentence: string) => boolean {
  const parts = sentencesOf(fact)
    .filter((_, index) => index % 2 === 0)
    .map((part) => termsOf(part).filter((term) => !common.has(term)))
    .filter((terms) => terms.length > 0)
    .map((terms) => {
      const characters = terms.filter((term) => term.length === 1 && cjk.test(term)).length;
      const share = characters * 2 > terms.length ? 0.8 : 0.6;
      return { terms, needed: terms.length <= 2 ? terms.length : Math.ceil(terms.length * share) };
    });
  return (sentence) => {
    if (parts.length === 0) return false;
    const has = new Set(termsOf(sentence));
    return parts.some((part) => part.terms.filter((term) => has.has(term)).length >= part.needed);
  };
}

type Place = { readonly key: string; readonly kind: CopyKind; readonly where: string; readonly when: string | null; readonly file: string };
type Hit = { readonly id: string; readonly place: Place; readonly sentence: string };

/** An id the same scan gives again: the place, the sentence and which time it appears there. */
function idOf(key: string, sentence: string, seen: Map<string, number> | null): string {
  const base = `${key}\n${sentence}`;
  const nth = seen ? (seen.get(base) ?? 0) + 1 : 1;
  seen?.set(base, nth);
  return createHash("sha256").update(`${base}\n${nth}`).digest("hex").slice(0, 16);
}

/** Walks a value's text fields, each matching sentence offered to `visit`; one it says to replace becomes `marker`. */
function walk(value: unknown, matches: (sentence: string) => boolean, visit: (sentence: string, path: string) => boolean, marker: string, path = ""): unknown {
  if (typeof value === "string") {
    let changed = false;
    const parts = sentencesOf(value).map((part, index) => {
      if (index % 2 === 1 || part.trim() === "" || !matches(part)) return part;
      // A list line's marker isn't part of what was said: it stays.
      const sentence = part.trim().replace(/^[-*]\s+/, "");
      if (!visit(sentence, path)) return part;
      changed = true;
      return part.replace(sentence, marker);
    });
    return changed ? parts.join("") : value;
  }
  if (Array.isArray(value)) return value.map((each, index) => walk(each, matches, visit, marker, `${path}/${index}`));
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, each]) => [key, notText.has(key) ? each : walk(each, matches, visit, marker, `${path}/${key}`)]));
  return value;
}

/** Lets the core answer the window and Telegram between pieces of a long scan (F8). */
const breathe = () => new Promise<void>((resolve) => setImmediate(resolve));

type FileScan = { readonly hits: readonly Hit[]; readonly rewrite: (chosen: ReadonlySet<string>, marker: string) => Promise<string | null> };

type JsonOptions = {
  /** A conversation edited keeps none of its provider-only reasoning (decision 2). */
  readonly dropReasoning: boolean;
  /** A place's copies grouped under one id (a conversation's memory copies). */
  readonly groupOf?: (place: Place) => string | null;
  /** Sentences never offered here (memory's copies of lines still in memory: F4). */
  readonly skip?: (sentence: string, place: Place) => boolean;
};

/** A JSON Lines file of hubnx Agent's own: each record walked and, when edited, written back whole. */
async function scanJsonLines(text: string, matches: (sentence: string) => boolean, placeOf: (record: Record<string, unknown>, path: string) => Place, options: JsonOptions): Promise<FileScan> {
  const lines = text.split("\n");
  const pass = async (chosen: ReadonlySet<string> | null, marker: string) => {
    const hits: Hit[] = [];
    const seen = new Map<string, number>();
    let edited = false;
    const out: string[] = [];
    for (const [index, line] of lines.entries()) {
      if (index % 500 === 499) await breathe();
      let record: Record<string, unknown>;
      try {
        record = JSON.parse(line) as Record<string, unknown>;
      } catch {
        // A blank line, or one cut short by a crash: left exactly as it is (F6).
        out.push(line);
        continue;
      }
      let changedHere = false;
      const walked = walk(record, matches, (sentence, path) => {
        const place = placeOf(record, path);
        if (options.skip?.(sentence, place)) return false;
        const id = options.groupOf?.(place) ?? idOf(place.key, sentence, seen);
        hits.push({ id, place, sentence });
        if (!chosen?.has(id)) return false;
        changedHere = true;
        return true;
      }, marker);
      if (changedHere) edited = true;
      out.push(changedHere ? JSON.stringify(walked) : line);
    }
    if (!edited) return { hits, text: null };
    const final = options.dropReasoning
      ? out.map((line) => {
          try {
            const record = JSON.parse(line) as Record<string, unknown>;
            return record["replay"] ? JSON.stringify({ ...record, replay: null }) : line;
          } catch {
            return line;
          }
        })
      : out;
    return { hits, text: final.join("\n") };
  };
  const { hits } = await pass(null, "");
  return { hits, rewrite: async (chosen, marker) => (await pass(chosen, marker)).text };
}

/**
 * Another app's JSON (an import's archive): sentences found by walking it, but edited where they stand in its text, so
 * its formatting, big numbers and repeated keys stay as they were (F13); each sentence one row however often it repeats.
 */
function scanForeignJson(text: string, matches: (sentence: string) => boolean, place: Place): FileScan {
  const sentences = new Set<string>();
  for (const line of /\.jsonl$/i.test(place.file) ? text.split("\n") : [text]) {
    try {
      walk(JSON.parse(line), matches, (sentence) => (sentences.add(sentence), false), "");
    } catch {
      // Not JSON after all: read as text below.
    }
  }
  if (sentences.size === 0) return scanText(text, matches, place, { dropWholeLines: false });
  const hits = [...sentences].map((sentence) => ({ id: idOf(place.key, sentence, null), place, sentence }));
  return {
    hits,
    rewrite: async (chosen, marker) => {
      let out = text;
      for (const hit of hits) if (chosen.has(hit.id)) out = out.replaceAll(JSON.stringify(hit.sentence).slice(1, -1), marker);
      return out === text ? null : out;
    },
  };
}

/**
 * A plain text file (notes, a backup, a kept note): line by line, sentence by sentence. `dropWholeLines`: a backup of
 * memory, what an import's Undo puts back, loses any line that held the fact, never keeping a marker Undo would write
 * into memory (decision 5; F11).
 */
function scanText(text: string, matches: (sentence: string) => boolean, place: Place, options: { readonly dropWholeLines: boolean }): FileScan {
  const pass = (chosen: ReadonlySet<string> | null, marker: string) => {
    const hits: Hit[] = [];
    const seen = new Map<string, number>();
    let edited = false;
    const out = sentencesOf(text).map((part, index) => {
      if (index % 2 === 1 || part.trim() === "" || !matches(part)) return part;
      const sentence = part.trim().replace(/^[-*]\s+/, "");
      const id = idOf(place.key, sentence, seen);
      hits.push({ id, place, sentence });
      if (!chosen?.has(id)) return part;
      edited = true;
      return part.replace(sentence, marker);
    });
    if (!edited) return { hits, text: null };
    const joined = out.join("");
    return { hits, text: options.dropWholeLines ? joined.split("\n").filter((line) => !line.includes(marker)).join("\n") : joined };
  };
  return { hits: pass(null, "").hits, rewrite: async (chosen, marker) => pass(chosen, marker).text };
}

/**
 * The record of changes: one row, its entries about the fact replaced whole by the marker, so a later Undo recognizes
 * them (F5); an entry about a line still remembered is never touched.
 */
function scanRecord(text: string, matches: (sentence: string) => boolean, remembered: ReadonlySet<string>, file: string): FileScan {
  const id = idOf("record", "", null);
  const place: Place = { key: "record", kind: "record", where: "hubnx Agent's record of changes", when: null, file };
  const about = (value: unknown): value is string => typeof value === "string" && !isForgottenMarker(value) && !remembered.has(value) && matches(value);
  const lines = text.split("\n");
  let entries = 0;
  for (const line of lines) {
    try {
      const record = JSON.parse(line) as Record<string, unknown>;
      if (about(record["before"]) || about(record["after"])) entries++;
    } catch {
      // Not a whole record: left as it is.
    }
  }
  return {
    hits: entries === 0 ? [] : [{ id, place, sentence: entries === 1 ? "1 entry about it" : `${entries} entries about it` }],
    rewrite: async (chosen, marker) => {
      if (!chosen.has(id) || entries === 0) return null;
      return lines
        .map((line) => {
          try {
            const record = JSON.parse(line) as Record<string, unknown>;
            if (!about(record["before"]) && !about(record["after"])) return line;
            return JSON.stringify({ ...record, before: about(record["before"]) ? marker : record["before"], after: about(record["after"]) ? marker : record["after"] });
          } catch {
            return line;
          }
        })
        .join("\n");
    },
  };
}

async function filesUnder(folder: string): Promise<string[]> {
  const entries = await readdir(folder, { recursive: true, withFileTypes: true }).catch(() => []);
  return entries.filter((entry) => entry.isFile()).map((entry) => join(entry.parentPath, entry.name)).sort();
}

type Scanned = { readonly path: string; readonly scan: FileScan | null; readonly whole: Hit | null; readonly importId: string | null };

/** Every file of hubnx Agent's that may hold the fact, scanned; the files too big to read, named. */
async function scanAll(dataFolder: string, fact: string, options: Options): Promise<{ readonly scanned: Scanned[]; readonly notSearched: string[] }> {
  const matches = factMatcher(fact);
  const day = (at: unknown) => (typeof at === "string" && !Number.isNaN(Date.parse(at)) ? calendarDate(new Date(at), options.timeZone, options.now) : null);
  const relativeOf = (path: string) => relative(dataFolder, path);
  const scanned: Scanned[] = [];
  const notSearched: string[] = [];
  // Memory as it is now: its copies of lines still remembered are never offered (F4, F5).
  const remembered = new Set<string>();
  for (const name of ["USER.md", "MEMORY.md"] as const) for (const line of ((await readMemoryText(dataFolder, name)) ?? "").split("\n")) if (bare(line) !== "") remembered.add(bare(line));
  const read = async (path: string): Promise<string | null> => {
    const size = (await stat(path).catch(() => null))?.size ?? 0;
    if (size > largestRead) {
      notSearched.push(relativeOf(path));
      return null;
    }
    return readFile(path, "utf8").catch(() => null);
  };
  const add = async (path: string, scan: FileScan | Promise<FileScan> | null, importId: string | null = null) => {
    if (scan) scanned.push({ path, scan: await scan, whole: null, importId });
    await breathe();
  };

  for (const path of await filesUnder(join(dataFolder, "sessions"))) {
    if (!path.endsWith(".jsonl")) continue;
    const text = await read(path);
    const file = relativeOf(path);
    if (text !== null)
      await add(
        path,
        scanJsonLines(text, matches, (record, fieldPath) => {
          const copy = record["type"] === "memory_changed" || fieldPath.startsWith("/systemPrompt");
          return { key: `${file}${fieldPath}@${String(record["at"])}`, kind: copy ? "memory_copy" : "conversation", where: copy ? "hubnx Agent's copy of its memory, in a conversation" : "A conversation", when: day(record["at"]), file };
        }, { dropReasoning: true, groupOf: (place) => (place.kind === "memory_copy" ? idOf(`${place.file}\nmemory`, "", null) : null), skip: (sentence, place) => place.kind === "memory_copy" && remembered.has(sentence) }),
      );
  }

  // The window's and Telegram's copies are the same conversation to the person: folded into its rows (see `folded`).
  const copiesOf = async (path: string, kind: "window" | "telegram") => {
    const text = await read(path);
    if (text !== null) await add(path, scanJsonLines(text, matches, (record, fieldPath) => ({ key: `${relativeOf(path)}${fieldPath}@${String(record["at"] ?? record["savedAt"] ?? "")}`, kind, where: "A conversation", when: day(record["at"] ?? record["savedAt"]), file: relativeOf(path) }), { dropReasoning: false }));
  };
  await copiesOf(join(dataFolder, "app", "thread.jsonl"), "window");
  for (const path of await filesUnder(join(dataFolder, "telegram"))) if (path.endsWith(".jsonl")) await copiesOf(path, "telegram");

  for (const path of await filesUnder(join(dataFolder, "memory", "notes"))) {
    const text = await read(path);
    const name = path.split("/").at(-1) ?? "";
    if (text !== null) await add(path, scanText(text, matches, { key: relativeOf(path), kind: "notes", where: "hubnx Agent's notes", when: /^\d{4}-\d{2}-\d{2}\.md$/.test(name) ? day(`${name.slice(0, 10)}T12:00:00Z`) : null, file: relativeOf(path) }, { dropWholeLines: false }));
  }

  for (const path of await filesUnder(join(dataFolder, "schedules"))) {
    if (!path.endsWith(".jsonl")) continue;
    const text = await read(path);
    if (text !== null) await add(path, scanJsonLines(text, matches, (record, fieldPath) => ({ key: `${relativeOf(path)}${fieldPath}@${String(record["at"])}`, kind: "schedule", where: "A schedule's instruction", when: null, file: relativeOf(path) }), { dropReasoning: false }));
  }

  const record = join(dataFolder, "memory", "changes.jsonl");
  const recordText = await read(record);
  if (recordText !== null) await add(record, scanRecord(recordText, matches, remembered, relativeOf(record)));

  for (const path of await filesUnder(join(dataFolder, "backups"))) {
    const text = await read(path);
    if (text !== null) await add(path, scanText(text, matches, { key: relativeOf(path), kind: "backup", where: "A backup of hubnx Agent's memory, from before an import", when: null, file: relativeOf(path) }, { dropWholeLines: true }));
  }

  for (const path of await filesUnder(importsFolder(dataFolder))) {
    const inside = relative(importsFolder(dataFolder), path).split("/");
    const name = inside[0]!;
    // An assistant's memory the person pasted, kept as that import's source.
    if (inside.length === 1) {
      if (!/^pasted-.*\.md$/.test(name)) continue;
      const text = await read(path);
      if (text !== null) await add(path, scanText(text, matches, { key: relativeOf(path), kind: "import", where: "An assistant's memory you pasted", when: null, file: relativeOf(path) }, { dropWholeLines: false }));
      continue;
    }
    if (inside[1] === "search.sqlite") continue;
    const plan = await readPlan(dataFolder, name).catch(() => null);
    if (!plan) continue;
    const title = sourceTitles[plan.source];
    const file = relativeOf(path);
    const archived = inside[1] === "archive";
    const where = inside[1] === "kept" ? `What hubnx Agent kept from ${title}` : archived ? `${title}'s files, as an import archived them` : `What hubnx Agent wrote down about the import from ${title}`;
    const place: Place = { key: file, kind: "import", where, when: day(plan.madeAt), file };
    if (!textFile.test(path)) {
      // A database or other file that can't be edited in place: if it holds the fact, it can only go whole, unticked.
      const size = (await stat(path).catch(() => null))?.size ?? 0;
      if (size > largestRead) {
        notSearched.push(file);
        continue;
      }
      const bytes = await readFile(path).catch(() => null);
      if (bytes && matches(bytes.toString("latin1").replace(/[^\x20-\x7e\n]+/g, " "))) scanned.push({ path, scan: null, whole: { id: idOf(`${file}\nwhole`, "", null), place, sentence: `${path.split("/").at(-1)} can't be edited, so it would be deleted whole` }, importId: name });
      await breathe();
      continue;
    }
    const text = await read(path);
    if (text === null) continue;
    // hubnx Agent's own JSON (plan.json, applied.json) is walked and written back whole; another app's is edited in place.
    const own = !archived && /\.json$/i.test(path);
    await add(path, archived && /\.jsonl?$/i.test(path) ? scanForeignJson(text, matches, place) : own ? ownJson(text, matches, place) : scanText(text, matches, place, { dropWholeLines: false }), name);
  }
  return { scanned, notSearched };
}

/** One of hubnx Agent's own JSON files, as one record (an unreadable one read as text). */
async function ownJson(text: string, matches: (sentence: string) => boolean, place: Place): Promise<FileScan> {
  try {
    JSON.parse(text);
  } catch {
    return scanText(text, matches, place, { dropWholeLines: false });
  }
  return scanJsonLines(JSON.stringify(JSON.parse(text)), matches, () => place, { dropReasoning: false });
}

/**
 * One row per sentence the person said, not per place it's stored (decision 5): a sentence in the window's or Telegram's
 * copy that its conversation also holds, the same day, goes with that conversation's row; each conversation sentence
 * takes one copy from each. `alias`: a folded copy's id → the row that deletes it too.
 */
function folded(hits: readonly Hit[]): { readonly shown: Hit[]; readonly alias: ReadonlyMap<string, string> } {
  const alias = new Map<string, string>();
  const said = hits.filter((hit) => hit.place.kind === "conversation");
  const paired = new Set<string>();
  const shown = hits.filter((hit) => {
    if (hit.place.kind !== "window" && hit.place.kind !== "telegram") return true;
    const same = said.find((other) => other.sentence === hit.sentence && other.place.when === hit.place.when && !paired.has(`${hit.place.kind}\n${other.id}`));
    if (!same) return true;
    paired.add(`${hit.place.kind}\n${same.id}`);
    alias.set(hit.id, same.id);
    return false;
  });
  return { shown, alias };
}

function hitsOf(scanned: readonly Scanned[]): Hit[] {
  return scanned.flatMap((each) => (each.whole ? [each.whole] : (each.scan?.hits ?? [])));
}

/** Rows: a group's hits (a conversation's memory copies) are one row, how many said. */
function rows(hits: readonly Hit[]): FoundCopy[] {
  const byId = new Map<string, Hit[]>();
  for (const hit of hits) byId.set(hit.id, [...(byId.get(hit.id) ?? []), hit]);
  return [...byId.values()].map((group) => {
    const first = group[0]!;
    const distinct = new Set(group.map((hit) => hit.sentence)).size;
    return { id: first.id, kind: first.place.kind, where: first.place.where, when: first.place.when, sentence: distinct > 1 ? `${first.sentence} (and ${distinct - 1} more like it)` : first.sentence, file: first.place.file, startsTicked: !first.sentence.endsWith("would be deleted whole") };
  });
}

/** Where else the fact is, row by row, and what was too big to search. */
export async function findCopies(dataFolder: string, fact: string, options: Options): Promise<CopiesFound> {
  const { scanned, notSearched } = await scanAll(dataFolder, fact, options);
  return { copies: rows(folded(hitsOf(scanned)).shown), notSearched };
}

/** "3 past conversations, 2 notes and hubnx Agent's record of changes". */
export function copiesWords(found: readonly FoundCopy[]): string {
  const sessions = new Set(found.filter((each) => each.kind === "conversation" || each.kind === "memory_copy").map((each) => each.file)).size;
  // A copy its conversation doesn't hold is still that conversation: one, when no conversation is counted (F16).
  const conversations = sessions > 0 ? sessions : found.some((each) => each.kind === "window" || each.kind === "telegram") ? 1 : 0;
  const count = (kind: CopyKind) => found.filter((each) => each.kind === kind).length;
  const imports = new Set(found.filter((each) => each.kind === "import").map((each) => each.file.split("/")[1])).size;
  const parts = [
    conversations > 0 ? (conversations === 1 ? "a past conversation" : `${conversations} past conversations`) : "",
    count("notes") > 0 ? (count("notes") === 1 ? "a note" : `${count("notes")} notes`) : "",
    count("schedule") > 0 ? (count("schedule") === 1 ? "a schedule" : `${count("schedule")} schedules`) : "",
    imports === 0 ? "" : imports === 1 ? "an import's files" : `${imports} imports' files`,
    count("backup") > 0 ? (count("backup") === 1 ? "a backup" : `${count("backup")} backups`) : "",
    count("record") > 0 ? "hubnx Agent's record of changes" : "",
  ].filter(Boolean);
  return parts.length <= 1 ? (parts[0] ?? "") : `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`;
}

/**
 * Replaces exactly the ticked rows with "[forgotten on 17 November]", under the memory lock; a file that can't be edited,
 * ticked, is deleted whole; an import whose kept files changed has its search index made again. Returns the rows
 * removed, for the line after ("Forgotten in memory, 3 past conversations and …").
 */
export async function deleteCopies(dataFolder: string, fact: string, ticked: ReadonlySet<string>, options: Options): Promise<readonly FoundCopy[]> {
  return withMemoryLock(dataFolder, async () => {
    const marker = forgottenMarker(calendarDate(options.now, options.timeZone, options.now));
    const { scanned } = await scanAll(dataFolder, fact, options);
    const hits = hitsOf(scanned);
    // A row ticked takes what's folded into it (the window's and Telegram's copies of the same sentence).
    const { alias } = folded(hits);
    const chosen = new Set([...ticked, ...[...alias].filter(([, row]) => ticked.has(row)).map(([copy]) => copy)]);
    const reindex = new Set<string>();
    for (const each of scanned) {
      if (each.whole) {
        if (!chosen.has(each.whole.id)) continue;
        await rm(each.path, { force: true });
        if (each.importId) reindex.add(each.importId);
        continue;
      }
      if (!each.scan?.hits.some((hit) => chosen.has(hit.id))) continue;
      const text = await each.scan.rewrite(chosen, marker);
      if (text === null) continue;
      await writeWholeFile(each.path, text);
      if (each.importId && each.path.includes("/kept/")) reindex.add(each.importId);
      await breathe();
    }
    for (const id of reindex) await reindexImport(dataFolder, id);
    return rows(hits.filter((hit) => ticked.has(hit.id)));
  });
}

/** An applied import's index, made again from the files it indexed (never one apply left out: F12), as they are now. */
async function reindexImport(dataFolder: string, id: string): Promise<void> {
  const folder = importFolder(dataFolder, id);
  const applied = JSON.parse(await readFile(join(folder, "applied.json"), "utf8").catch(() => "null")) as { readonly ticked: readonly string[] } | null;
  const undone = await stat(join(folder, "undone.json")).then(() => true, () => false);
  if (!applied || undone) return;
  const indexed = indexedFiles(join(folder, "search.sqlite"));
  const plan = await readPlan(dataFolder, id);
  const kept: KeptFile[] = plan.items.flatMap((item) => (item.becomes.kind === "kept_files" && applied.ticked.includes(item.id) ? item.becomes.files : []));
  const present = (await Promise.all(kept.filter((file) => indexed === null || indexed.has(file.path)).map(async (file) => ((await stat(join(folder, file.path)).catch(() => null)) ? file : null)))).filter((file): file is KeptFile => file !== null);
  await indexKept(dataFolder, id, present);
}

/** The files an import's index holds now; null when there's no index to read. */
function indexedFiles(path: string): Set<string> | null {
  try {
    const database = new DatabaseSync(path, { readOnly: true });
    try {
      return new Set((database.prepare("SELECT DISTINCT file FROM passages").all() as { file: string }[]).map((row) => row.file));
    } finally {
      database.close();
    }
  } catch {
    return null;
  }
}
