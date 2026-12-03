// OpenClaw's past conversations as readable files (docs/port/imports.md › 5; formats under
// What OpenClaw keeps, and where): what the person said and what OpenClaw answered, in order; the work
// in between (tool calls and results, the model's reasoning, compaction summaries) counted and left out. Read from the
// agent database (since 2026.8.1; a compressed row is plain zstd) or the older `sessions/*.jsonl` files.

import { zstdDecompressSync } from "node:zlib";
import type { DatabaseSync } from "node:sqlite";
import { countLeftOut, dateOf, type Conversation, type LeftOut, type SaidMessage } from "./conversations.ts";
import { jsonLines } from "./json-stream.ts";
import { objectOf, parseJson, textOf } from "./source-files.ts";

const roleNames: Readonly<Record<string, string>> = { user: "You", assistant: "OpenClaw" };

/**
 * One conversation, its entries given one at a time (a JSONL line each, or a database row's event), in their order:
 * only what was said is kept, so a long session with pictures in it isn't held whole.
 */
export function conversationReader(id: string, title: string | null, leftOut: LeftOut) {
  const said: SaidMessage[] = [];
  let startedAt: string | null = null;
  let named = title;
  const skip = (kind: string) => countLeftOut(leftOut, kind);
  function add(value: unknown): void {
    const entry = objectOf(value);
    if (!entry) {
      skip("unreadable entries");
      return;
    }
    const type = textOf(entry["type"]);
    if (type === "session") {
      const given = textOf(entry["timestamp"]);
      startedAt = given && !Number.isNaN(Date.parse(given)) ? given : null;
      return;
    }
    if (type === "session_info") {
      named ??= textOf(entry["name"]);
      return;
    }
    if (type !== "message") {
      skip(type === "compaction" || type === "branch_summary" ? "summaries OpenClaw wrote of earlier talk" : "settings changes and markers");
      return;
    }
    const message = objectOf(entry["message"]);
    const role = textOf(message?.["role"]);
    const who = role ? roleNames[role] : undefined;
    if (!message || !who) {
      skip(role === "toolResult" || role === "bashExecution" ? "tool results" : "notes and summaries OpenClaw kept");
      return;
    }
    const content = message["content"];
    const parts = typeof content === "string" ? [{ type: "text", text: content }] : Array.isArray(content) ? content : [];
    const words: string[] = [];
    for (const part of parts) {
      const object = objectOf(part);
      const kind = textOf(object?.["type"]);
      if (kind === "text" && textOf(object?.["text"])?.trim()) words.push(textOf(object!["text"])!.trim());
      else if (kind === "image") words.push("[a picture]");
      else if (kind === "thinking") skip("the model's reasoning");
      else if (kind === "toolCall" || kind === "tool_use") skip("tool calls");
    }
    if (words.length === 0) return;
    said.push({ who, at: dateOf(message["timestamp"]), text: words.join("\n\n") });
  }
  return {
    add,
    done: (): Conversation => ({ id, title: named, startedAt, fallbackTitle: "A conversation with OpenClaw", said }),
  };
}

/** A conversation from a `.jsonl` transcript's bytes, read a line at a time. */
export async function conversationFromJsonl(id: string, chunks: AsyncIterable<Buffer>, leftOut: LeftOut): Promise<Conversation> {
  const reader = conversationReader(id, null, leftOut);
  for await (const entry of jsonLines(chunks)) {
    if (entry === null) countLeftOut(leftOut, "unreadable entries");
    else reader.add(entry);
  }
  return reader.done();
}

type EventRow = { readonly session_id: string; readonly seq: number; readonly event_json: string | null; readonly event_zstd: Uint8Array | null };

/** OpenClaw compresses an event of at most 4 MiB; anything bigger unpacked is damage, never read on. */
const largestEventBytes = 4 * 1024 * 1024;

/** Each conversation in an agent database, one at a time, in order; rows kept in the cold archive are counted. */
export function* conversationsInDatabase(database: DatabaseSync, leftOut: LeftOut): Generator<Conversation> {
  const tables = new Set((database.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]).map((row) => row.name));
  if (!tables.has("transcript_events")) return;
  const titles = new Map<string, string>();
  if (tables.has("session_windows")) {
    const nodes = tables.has("session_nodes");
    const rows = database.prepare(nodes ? "SELECT w.session_id AS id, coalesce(n.label, n.display_name, w.display_name) AS title FROM session_windows w LEFT JOIN session_nodes n ON n.session_key = w.session_key" : "SELECT session_id AS id, display_name AS title FROM session_windows").all() as { id: string; title: string | null }[];
    for (const row of rows) if (row.title) titles.set(row.id, row.title);
  }
  // Typed by hand: TypeScript loses what it can be across the loop's yields.
  let current = null as { readonly id: string; readonly reader: ReturnType<typeof conversationReader> } | null;
  for (const row of database.prepare("SELECT session_id, seq, event_json, event_zstd FROM transcript_events ORDER BY session_id, seq").iterate() as Iterable<EventRow>) {
    if (current?.id !== row.session_id) {
      if (current) yield current.reader.done();
      current = { id: row.session_id, reader: conversationReader(row.session_id, titles.get(row.session_id) ?? null, leftOut) };
    }
    let json = row.event_json;
    if (json === null && row.event_zstd !== null) {
      try {
        json = zstdDecompressSync(row.event_zstd, { maxOutputLength: largestEventBytes }).toString("utf8");
      } catch {
        countLeftOut(leftOut, "unreadable entries");
        continue;
      }
    }
    if (json === null) {
      countLeftOut(leftOut, "older entries kept in OpenClaw's cold archive");
      continue;
    }
    const parsed = parseJson(json);
    if ("failed" in parsed) countLeftOut(leftOut, "unreadable entries");
    else current.reader.add(parsed.value);
  }
  if (current) yield current.reader.done();
}
