// hubnx Agent's two folders, side by side and never one inside the other (docs/port/tools.md › 1): the data folder
// holds what hubnx Agent trusts (standing yeses, spending, logs, memory, schedules); the tools folder is where tools
// read and write. Every 2026 sandbox escape we found had an agent write a file that something trusted later
// read; with the folders apart, nothing a tool writes is ever read as hubnx Agent's own.

import { lstatSync, realpathSync } from "node:fs";
import { mkdir, realpath } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

export type Folders = { readonly data: string; readonly tools: string };

/** The folders as the system names them (links resolved), made if missing; refused if either is inside the other. */
export async function checkFolders(folders: Folders): Promise<Folders> {
  await mkdir(folders.data, { recursive: true, mode: 0o700 });
  await mkdir(folders.tools, { recursive: true });
  const data = await realpath(folders.data);
  const tools = await realpath(folders.tools);
  if (within(tools, data) || within(data, tools)) throw new Error(`hubnx Agent's data folder (${data}) and its tools folder (${tools}) must be side by side, neither inside the other`);
  return { data, tools };
}

/** True when `path` is `folder` or anything inside it (both already real paths). */
export function within(path: string, folder: string): boolean {
  const between = relative(folder, path);
  // `..notes.md` is a file inside; only `..` itself, or a path through it, is outside.
  return between === "" || (between !== ".." && !between.startsWith(`..${sep}`) && !isAbsolute(between));
}

export type ToolPath = { readonly path: string; readonly shown: string };

/**
 * A path a tool was given, as the real file it names inside the tools folder, or why it can't be used. Every
 * link on the way is followed first, so a link pointing outside is refused, not followed later.
 */
export async function pathInTools(folders: Folders, given: unknown, options: { readonly followLast?: boolean } = {}): Promise<ToolPath | string> {
  return pathInToolsNow(folders, given, options);
}

/**
 * The same, at once: for an approval card, which is built the moment the model asks. Local and quick.
 * `followLast: false` keeps a link at the end of the path as the link itself (deleting a link deletes the link).
 */
export function pathInToolsNow(folders: Folders, given: unknown, options: { readonly followLast?: boolean } = {}): ToolPath | string {
  if (typeof given !== "string" || given.trim() === "") return "Say which file, as a path inside hubnx Agent's folder (for example notes/plan.md).";
  if (given.includes("\0")) return "That isn't a file name.";
  const asked = isAbsolute(given) ? resolve(given) : resolve(folders.tools, given);
  const outside = `${given} is outside hubnx Agent's folder (${folders.tools}); tools can only reach files there. The person can move the file into it.`;
  if (options.followLast === false) {
    // The folder it's in, resolved; the name itself as given.
    const folder = pathInToolsNow(folders, dirname(asked));
    if (typeof folder === "string") return folder.replace(dirname(asked), given);
    const path = join(folder.path, basename(asked));
    return within(path, folders.tools) && path !== folders.tools ? { path, shown: relative(folders.tools, path) } : outside;
  }
  // The deepest part that exists, as the system names it, then the rest: a link anywhere on the way is followed.
  // Judged on the real path only: an absolute path in another case, or through /tmp, is still the same file.
  let existing = asked;
  const rest: string[] = [];
  for (;;) {
    try {
      lstatSync(existing);
      break;
    } catch {
      rest.unshift(basename(existing));
      existing = dirname(existing);
    }
  }
  let base: string;
  try {
    base = realpathSync(existing);
  } catch {
    // A link that leads nowhere, or round in a circle: what it leads to can't be checked, so it isn't used.
    return `${given} is a link that leads nowhere (or round in a circle), so it isn't used.`;
  }
  const real = join(base, ...rest);
  if (!within(real, folders.tools)) return within(asked, folders.tools) ? `${given} leads outside hubnx Agent's folder (through a link), so it isn't used.` : outside;
  if (within(real, folders.data)) return `${given} is in hubnx Agent's own data, which tools never reach.`;
  return { path: real, shown: relative(folders.tools, real) || "." };
}
