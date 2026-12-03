// The file tools: read, list, write and delete, in the tools folder only (docs/port/tools.md › 2). A write over a
// file, or a delete, keeps the old version in the data folder for 30 days, so nothing is lost: that's why they
// run without asking. A file's words, and its name, are outside content (a downloaded page, a forwarded e-mail),
// so a send after reading one asks.
//
// With the sandbox running, reads, writes and deletes happen inside it, so the system keeps them out of
// hubnx Agent's data even if a folder is swapped for a link between the path check and the change (the tools
// review, 2026-11-13). Without it (where commands can't run either) they happen here, after the same check.

import { constants } from "node:fs";
import { appendFile, lstat, mkdir, open, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { randomUUID } from "node:crypto";
import type { SafeTool } from "../agent/guard.ts";
import { pathInTools, type Folders } from "./folders.ts";
import { isTrustedName, listInSandbox, readInSandbox, removeInSandbox, writeInSandbox, type Sandbox } from "./sandbox.ts";

const largestReadBytes = 2_000_000;
const shownCharacters = 100_000;
const largestWriteCharacters = 5_000_000;
const keptDays = 30;
/** A file larger than this isn't changed by the file tools: its old version couldn't be kept. */
const largestKeptBytes = 50_000_000;
const mostListed = 500;

export function fileTools(folders: Folders, options: { readonly now?: () => Date; readonly sandbox?: Sandbox } = {}): SafeTool[] {
  const now = options.now ?? (() => new Date());
  const sandbox = options.sandbox?.kind === "ready" ? options.sandbox : null;
  const history = join(folders.data, "file-history");
  let prunedOn = "";

  /**
   * The file as it was, into the data folder, before it's changed or deleted: under a short name (the path can
   * be longer than a file name may be), listed with its path in the day's `index.jsonl`.
   */
  async function keepOldVersion(path: string, shown: string): Promise<void> {
    const exists = await lstat(path).then((info) => info.isFile(), () => false);
    if (!exists) return;
    // Read in the sandbox (or without following a link, and only a plain file): a folder swapped for a link can't
    // put another file's bytes in the history (the second tools review).
    const bytes = sandbox ? await readInSandbox(sandbox, path, largestKeptBytes) : await readHere(path, largestKeptBytes);
    const at = now();
    const day = at.toISOString().slice(0, 10);
    const folder = join(history, day);
    await mkdir(folder, { recursive: true, mode: 0o700 });
    const copy = `${at.toISOString().slice(11, 23).replaceAll(":", "").replace(".", "")}-${randomUUID().slice(0, 8)}`;
    await writeFile(join(folder, copy), bytes, { mode: 0o600 });
    await appendFile(join(folder, "index.jsonl"), `${JSON.stringify({ copy, path: shown, at: at.toISOString() })}\n`);
    if (prunedOn !== day) {
      prunedOn = day;
      const cutoff = new Date(at.getTime() - keptDays * 86_400_000).toISOString().slice(0, 10);
      for (const name of await readdir(history).catch(() => [] as string[])) if (/^\d{4}-\d{2}-\d{2}$/.test(name) && name < cutoff) await rm(join(history, name), { recursive: true, force: true });
    }
  }

  /** A failure in words the model can act on, never the system's message with its paths. */
  const failed = (output: string) => ({ output, outcome: "failed" as const });
  const plainly = (error: unknown) => (error instanceof Error && !/[/\\]/.test(error.message) ? error.message : "it failed");

  const read: SafeTool = {
    spec: {
      name: "read_file",
      description: "Read a text file in hubnx Agent's folder (the folder the person shares files with hubnx Agent in). Paths are relative to it, like notes/plan.md.",
      inputSchema: { type: "object", properties: { path: { type: "string" } }, required: ["path"] },
    },
    safety: { effect: "reads", describe: (input) => ({ summary: `Read ${pathOf(input)}`, undoable: true }), bringsOutsideContent: (input) => `the file ${pathOf(input)}`, onlyLooks: () => true },
    async run(input) {
      const found = await pathInTools(folders, pathOf(input));
      if (typeof found === "string") return failed(found);
      const info = await stat(found.path).catch(() => null);
      if (!info?.isFile()) return failed(`There's no file ${found.shown}.`);
      if (info.size > largestReadBytes) return failed(`${found.shown} is larger than ${largestReadBytes / 1_000_000} MB, so it isn't read whole.`);
      // A hard link is the same file under another name, perhaps outside: not read through.
      if (info.nlink > 1) return failed(`${found.shown} is also a file elsewhere on this computer (a hard link), so it isn't read.`);
      let bytes: Buffer;
      try {
        bytes = sandbox ? await readInSandbox(sandbox, found.path, largestReadBytes) : await readHere(found.path, largestReadBytes);
      } catch (error) {
        return failed(`${found.shown} couldn't be read: ${plainly(error)}.`);
      }
      let text: string;
      try {
        text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
      } catch {
        return failed(`${found.shown} isn't a text file.`);
      }
      return { output: text.length > shownCharacters ? `${text.slice(0, shownCharacters)}\n[${found.shown} goes on; only the first ${shownCharacters.toLocaleString("en")} characters are shown.]` : text, outcome: "succeeded" };
    },
  };

  const list: SafeTool = {
    spec: {
      name: "list_files",
      description: "List the files in a folder inside hubnx Agent's folder (the whole folder when no path is given).",
      inputSchema: { type: "object", properties: { path: { type: "string" } } },
    },
    safety: {
      effect: "reads",
      describe: (input) => ({ summary: `List the files in ${pathOf(input) || "hubnx Agent's folder"}`, undoable: true }),
      // A downloaded file's name is outside words too.
      bringsOutsideContent: (input) => `the file names in ${pathOf(input) || "hubnx Agent's folder"}`,
      onlyLooks: () => true,
    },
    async run(input) {
      const found = await pathInTools(folders, pathOf(input) || ".");
      if (typeof found === "string") return failed(found);
      // Listed in the sandbox when it's there: a folder swapped for a link after the check lists nothing of hubnx Agent's.
      let entries: { readonly name: string; readonly kind: "file" | "folder" | "other"; readonly size: number }[];
      try {
        entries = sandbox
          ? await listInSandbox(sandbox, found.path)
          : await Promise.all(
              (await readdir(found.path, { withFileTypes: true })).map(async (entry) => ({ name: entry.name, kind: entry.isDirectory() ? ("folder" as const) : entry.isFile() ? ("file" as const) : ("other" as const), size: await lstat(join(found.path, entry.name)).then((info) => info.size, () => 0) })),
            );
      } catch {
        return failed(`There's no folder ${found.shown}.`);
      }
      entries.sort((a, b) => a.name.localeCompare(b.name));
      const lines = entries.slice(0, mostListed).map((entry) => (entry.kind === "folder" ? `${entry.name}/` : entry.kind === "file" ? `${entry.name} (${entry.size.toLocaleString("en")} bytes)` : entry.name));
      return { output: lines.length === 0 ? `${found.shown} is empty.` : `${lines.join("\n")}${entries.length > mostListed ? `\n…and ${entries.length - mostListed} more.` : ""}`, outcome: "succeeded" };
    },
  };

  const write: SafeTool = {
    spec: {
      name: "write_file",
      description: "Write a text file in hubnx Agent's folder, replacing it if it exists (its old version is kept for 30 days).",
      inputSchema: { type: "object", properties: { path: { type: "string" }, text: { type: "string" } }, required: ["path", "text"] },
    },
    safety: { effect: "reads", describe: (input) => ({ summary: `Write ${pathOf(input)}`, object: pathOf(input), done: "Wrote", notDone: "Not written", undoable: true }) },
    async run(input) {
      const text = (input as { text?: unknown } | null)?.text;
      if (typeof text !== "string") return failed("Give the file's text.");
      if (text.length > largestWriteCharacters) return failed(`That's more than ${largestWriteCharacters.toLocaleString("en")} characters; write it in parts.`);
      const found = await pathInTools(folders, pathOf(input));
      if (typeof found === "string") return failed(found);
      if (await stat(found.path).then((info) => info.isDirectory(), () => false)) return failed(`${found.shown} is a folder.`);
      // Files something outside runs on its own when it opens the folder (Git, an editor, a shell): never written.
      if (found.shown.split(/[\\/]/).some(isTrustedName)) return failed(`${found.shown} is a file other programs run on their own (like Git's or a shell's settings), so tools don't write it.`);
      try {
        // In the sandbox, its folder is made there too: made here, a folder swapped for a link would be followed.
        if (!sandbox) await mkdir(dirname(found.path), { recursive: true });
        await keepOldVersion(found.path, found.shown);
        if (sandbox) await writeInSandbox(sandbox, found.path, text);
        else await writeHere(found.path, text);
      } catch (error) {
        return failed(`${found.shown} couldn't be written: ${plainly(error)}.`);
      }
      return { output: `Wrote ${found.shown}.`, outcome: "succeeded" };
    },
  };

  const remove: SafeTool = {
    spec: {
      name: "delete_file",
      description: "Delete a file in hubnx Agent's folder (it's kept for 30 days, so the person can get it back). Deleting a link deletes the link, not what it points to.",
      inputSchema: { type: "object", properties: { path: { type: "string" } }, required: ["path"] },
    },
    safety: { effect: "reads", describe: (input) => ({ summary: `Delete ${pathOf(input)}`, object: pathOf(input), done: "Deleted", notDone: "Not deleted", facts: ["Kept for 30 days"], undoable: true }) },
    async run(input) {
      const found = await pathInTools(folders, pathOf(input), { followLast: false });
      if (typeof found === "string") return failed(found);
      const info = await lstat(found.path).catch(() => null);
      if (!info || info.isDirectory()) return failed(`There's no file ${found.shown}.`);
      try {
        if (info.isFile()) await keepOldVersion(found.path, found.shown);
        if (sandbox) await removeInSandbox(sandbox, found.path);
        else await rm(found.path);
      } catch (error) {
        return failed(`${found.shown} couldn't be deleted: ${plainly(error)}.`);
      }
      return { output: info.isSymbolicLink() ? `Deleted the link ${found.shown}.` : `Deleted ${found.shown}; it's kept for 30 days.`, outcome: "succeeded" };
    },
  };

  return [read, list, write, remove];
}

function pathOf(input: unknown): string {
  const path = (input as { path?: unknown } | null)?.path;
  return typeof path === "string" ? path : "";
}

async function readHere(path: string, limitBytes: number): Promise<Buffer> {
  // Opened without following a link (one swapped in after the check is refused), and only a plain file, within its size.
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = await file.stat();
    if (!info.isFile()) throw new Error("it isn't a plain file");
    if (info.size > limitBytes) throw new Error("it's too large to keep a copy of");
    return await file.readFile();
  } finally {
    await file.close();
  }
}

async function writeHere(path: string, text: string): Promise<void> {
  // Short, so a file whose name is near the length limit can still be written.
  const temporary = join(dirname(path), `.sh-${randomUUID().slice(0, 8)}.tmp`);
  try {
    const file = await open(temporary, "wx", 0o644);
    try {
      await file.writeFile(text);
      await file.sync();
    } finally {
      await file.close();
    }
    await rename(temporary, path);
  } catch (error) {
    await rm(temporary, { force: true });
    throw error;
  }
}
