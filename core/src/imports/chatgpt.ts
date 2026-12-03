// Reading ChatGPT's data export into an import plan (docs/port/imports.md › 11, 9b; the format under
// What competitors show). The export is the zip ChatGPT e-mails a link to,
// or the folder it unpacks to; it's read where it is, never copied (it can be gigabytes), each conversation file
// streamed. Conversations are kept as files; custom instructions become memory lines to tick; saved memories aren't
// in the export at all, so the preview says how to bring them.

import { createHash } from "node:crypto";
import { existsSync, statSync } from "node:fs";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { chatgptConversation } from "./chatgpt-conversations.ts";
import type { LeftOut } from "./conversations.ts";
import { counted, Gathered, type PlanOptions } from "./gathered.ts";
import { fileChunks, listElements } from "./json-stream.ts";
import { ledgerKeys, newImportId, stagingFolder, type ImportPlan } from "./plan.ts";
import { listFolder, parseJson } from "./source-files.ts";
import { openZip } from "./zip.ts";

/** The export the person named: a zip or a folder. ChatGPT's has no place of its own to look in. */
export function findChatgptExport(_env: NodeJS.ProcessEnv, _home: string, given?: string): Readonly<Record<string, string>> | string {
  if (!given) return 'Name your ChatGPT export (the .zip from ChatGPT\'s email, or its folder): surehand import chatgpt ~/Downloads/<the file>.zip. To get one: ChatGPT › Settings › Data controls › Export data.';
  if (!existsSync(given)) return `There's no file or folder at ${given}`;
  return { export: given };
}

/** The export's files, from a folder or a zip alike. */
type ExportFiles = { readonly names: readonly string[]; chunks(name: string): AsyncIterable<Buffer>; close(): void };

async function exportFiles(path: string): Promise<ExportFiles | string> {
  if (statSync(path).isDirectory()) {
    const listed = await listFolder(path, { deepest: 6, most: 500_000 });
    if (listed.cut) return "The export's folder holds more than 500,000 files, more than an export has: name the zip ChatGPT sent instead";
    return { names: listed.entries.filter((entry) => entry.kind === "file").map((entry) => entry.relative), chunks: (name) => fileChunks(join(path, name)), close: () => undefined };
  }
  const zip = await openZip(path);
  if ("skipped" in zip) return `The export couldn't be read: ${zip.skipped}`;
  return { names: zip.entries.map((entry) => entry.name), chunks: (name) => zip.chunks(name), close: () => zip.close() };
}

/** What the export's other files are, and why each stays behind. */
const otherFiles: readonly { readonly match: RegExp; readonly what: string; readonly why: string }[] = [
  { match: /(?:^|\/)(?:user|user_settings)\.json$/, what: "your account details (email, phone, settings)", why: "hubnx Agent doesn't need them" },
  { match: /(?:^|\/)shared_conversations\.json$/, what: "the links you shared", why: "the conversations themselves came over" },
  { match: /(?:^|\/)group_chats\.json$/, what: "group chats", why: "they hold other people's messages" },
  { match: /(?:^|\/)chat\.html$/, what: "chat.html", why: "the same conversations, as a web page" },
  { match: /(?:^|\/)sectioned_conversations\.json$/, what: "sectioned_conversations.json", why: "another copy of the conversations" },
  { match: /(?:^|\/)message_feedback\.json$/, what: "your thumbs up and down", why: "hubnx Agent doesn't use them" },
  { match: /\.(?:png|jpe?g|gif|webp|heic|pdf|dat|wav|mp3|m4a|mp4|webm|docx?|xlsx?|csv|txt)$/i, what: "pictures and files from the conversations", why: "they stay in your export; a conversation shows [a picture] where one was" },
];

/** The conversation files, as ChatGPT lists them: the manifest's shards in order, else `conversations.json`. */
async function conversationFiles(files: ExportFiles): Promise<readonly string[]> {
  const manifest = files.names.find((name) => /(?:^|\/)export_manifest\.json$/.test(name));
  if (manifest) {
    const pieces: Buffer[] = [];
    for await (const chunk of files.chunks(manifest)) pieces.push(chunk);
    const parsed = parseJson(Buffer.concat(pieces).toString("utf8"));
    const listed = "failed" in parsed ? null : (parsed.value as { logical_files?: Record<string, { files?: unknown }> }).logical_files?.["conversations.json"]?.files;
    if (Array.isArray(listed)) {
      const prefix = manifest.slice(0, manifest.length - "export_manifest.json".length);
      const named = listed.filter((name): name is string => typeof name === "string").map((name) => (files.names.includes(name) ? name : `${prefix}${name}`));
      if (named.length > 0 && named.every((name) => files.names.includes(name))) return named;
    }
  }
  // Exactly `conversations.json` (never `sectioned_conversations.json`), else numbered shards.
  const single = files.names.find((name) => /(?:^|\/)conversations\.json$/.test(name));
  if (single) return [single];
  return files.names.filter((name) => /(?:^|\/)conversations-\d+\.json$/.test(name)).sort();
}

export async function planChatgpt(options: PlanOptions): Promise<ImportPlan> {
  const id = newImportId("chatgpt", options.now);
  const path = options.roots["export"]!;
  const files = await exportFiles(path);
  if (typeof files === "string") throw new Error(files);
  const gathered = await Gathered.create(options.dataFolder, id, options.roots, await ledgerKeys(options.dataFolder));
  try {
    const shards = await conversationFiles(files);
    if (shards.length === 0) throw new Error("That isn't a ChatGPT export: it has no conversations.json. Download it again from ChatGPT › Settings › Data controls › Export data.");
    const seen = new Set<string>();
    const instructions = new Set<string>();
    const leftOut: LeftOut = new Map();
    let broken = 0;
    let doubled = 0;
    let inProjects = 0;
    for (const shard of shards) {
      const hash = createHash("sha256");
      let bytes = 0;
      // The shard's bytes as they pass, for its size and fingerprint in the files list.
      const measured = (async function* () {
        for await (const chunk of files.chunks(shard)) {
          hash.update(chunk);
          bytes += chunk.length;
          yield chunk;
        }
      })();
      try {
        for await (const element of listElements(measured)) {
          // One bad conversation is counted and passed over, never the end of its file.
          let read: ReturnType<typeof chatgptConversation> = null;
          try {
            read = element === null ? null : chatgptConversation(element, leftOut);
          } catch {
            read = null;
          }
          if (!read) {
            broken++;
            continue;
          }
          // Split files can repeat a conversation: the first one counts.
          if (seen.has(read.conversation.id)) {
            doubled++;
            continue;
          }
          seen.add(read.conversation.id);
          for (const line of read.customInstructions) instructions.add(line);
          if (read.project) inProjects++;
          // Kept as it's read: an export of thousands of conversations is never held whole.
          await gathered.keepConversation(`chatgpt/${read.project ?? "chats"}`, read.conversation);
        }
        gathered.list("export", shard, { kind: "read", bytes, fingerprint: hash.digest("hex").slice(0, 32) }, "read_in_place");
      } catch (error) {
        gathered.list("export", shard, { kind: "skipped", reason: error instanceof Error ? error.message : "it couldn't be read" }, "unreadable");
        gathered.leave(shard, `it couldn't be read to the end (${error instanceof Error ? error.message : "it's damaged"}): the conversations before that point came over; download the export again for the rest`);
      }
    }

    // Custom instructions: the person's own words about themselves, offered as lines to keep.
    for (const line of instructions) await gathered.addMemoryLine("USER.md", line, "your custom instructions in ChatGPT");
    gathered.finishKept("conversations", "ChatGPT's conversations", (kept) => `${counted(kept.length, "conversation")} with ChatGPT, ${counted(kept.reduce((sum, file) => sum + file.passages, 0), "message")}`);
    if (inProjects > 0) gathered.leave(`${counted(inProjects, "conversation")} in Projects`, "brought in with the rest, each in its Project's folder; the Projects' own files stay in ChatGPT");
    for (const [kind, count] of leftOut) gathered.leave(`In the conversations: ${kind} (${count.toLocaleString("en")})`, "the work between messages, not what was said");
    if (broken > 0) gathered.leave(counted(broken, "conversation") + " that couldn't be read", "they're damaged in the export; download it again to try once more");
    if (doubled > 0) gathered.leave(counted(doubled, "conversation") + " listed twice in the export", "brought in once");
    gathered.leave("ChatGPT's saved memories", "ChatGPT doesn't put them in its export: bring them in as an assistant's memory, which gives you a question to ask ChatGPT");

    const used = new Set([...shards, ...files.names.filter((name) => /(?:^|\/)export_manifest\.json$/.test(name))]);
    const others = new Map<string, { why: string; count: number }>();
    let unknown = 0;
    for (const name of files.names) {
      if (used.has(name)) continue;
      const known = otherFiles.find((each) => each.match.test(name));
      if (!known) {
        unknown++;
        continue;
      }
      const before = others.get(known.what);
      others.set(known.what, { why: known.why, count: (before?.count ?? 0) + 1 });
    }
    for (const [what, { why, count }] of others) gathered.leave(count > 1 ? `${what} (${count.toLocaleString("en")} files)` : what, why);
    if (unknown > 0) gathered.leave(`${counted(unknown, "other file")} in the export`, "not something hubnx Agent uses; they stay in your export");
  } catch (error) {
    // Nothing half-made is left looking like an import.
    await rm(stagingFolder(options.dataFolder, id), { recursive: true, force: true });
    throw error;
  } finally {
    files.close();
  }
  return { version: 1, id, source: "chatgpt", roots: options.roots, madeAt: options.now.toISOString(), files: gathered.files, items: gathered.items, leftBehind: gathered.leftBehind, alreadyImported: gathered.alreadyImported };
}

