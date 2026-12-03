// `surehand import`: bring in what another app knows (docs/port/imports.md). The person runs it here, never the
// model: a preview file to tick, then apply exactly that; undo when it wasn't wanted.
//
//   surehand import openclaw [folder]   make the preview (OpenClaw's own folder found by itself)
//   surehand import hermes [folder]     Hermes Agent's folder (its active profile found by itself)
//   surehand import claude-code [folder] your own instructions and skills from Claude Code
//   surehand import chatgpt <export>    from ChatGPT's data export: the .zip, or its folder
//   surehand import memory [file]       an assistant's memory, by a question to ask it and its answer pasted
//   surehand import apply [name]        bring in what's ticked (the latest preview unless named)
//   surehand import undo [name]         put things back as they were

import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { applyImport, importFolder, importSources, importsFolder, keyNote, memoryQuestion, readPlan, readTicks, renderPreview, savePlan, undoImport, type ItemOutcome, type KeyFound, type SourceName } from "@surehand/core/imports";
import { roomLeft } from "@surehand/core/memory";
import type { SecretStore } from "@surehand/core/safety";
import { checkFolders } from "@surehand/core/tools";
import { ask, readPasted } from "./ask.ts";
import { readSettings, secretNames, writeSettings, type Settings } from "@surehand/core/running";

type ImportContext = {
  readonly dataFolder: string;
  readonly secrets: SecretStore;
  readonly settings: Settings;
  /** For tests: the person's answers at the terminal, and what they paste. */
  readonly answer?: (question: string) => Promise<string>;
  readonly paste?: () => Promise<string>;
};

/**
 * An assistant's memory, by asking it: the question to paste into ChatGPT (or Claude, Gemini, Grok), then its answer
 * pasted back here, or a file holding it. The answer is kept in the data folder as the import's source.
 */
export async function importMemory(context: ImportContext, file: string | undefined): Promise<string | null> {
  let path = file;
  if (!path && process.stdin.isTTY && !context.paste) {
    // A terminal cuts a pasted line past about a thousand characters, and Ctrl-D ends what can be asked after it
    // (the second review): the answer comes as a file, or through a pipe.
    console.log(`Ask your old assistant this (copy all of it):\n\n${memoryQuestion}\n\nSave its whole answer as a text file, then run:\n\n  surehand import memory <the file>\n`);
    return null;
  }
  if (!path) {
    const text = await (context.paste ?? readPasted)();
    if (text.trim() === "") throw new Error("Nothing was pasted, so nothing was imported.");
    path = join(importsFolder(context.dataFolder), `pasted-${new Date().toISOString().replace(/[:.]/g, "-")}.md`);
    await mkdir(importsFolder(context.dataFolder), { recursive: true, mode: 0o700 });
    await writeFile(path, text, { mode: 0o600 });
  }
  return importFrom(context, "memory", path);
}

/** Makes the preview from a source, then offers to apply it as ticked at once. */
export async function importFrom(context: ImportContext, given: string, folder: string | undefined): Promise<string> {
  // "claude-code" as typed is the source `claude_code`.
  const sourceName = given.replace(/-/g, "_");
  if (!(sourceName in importSources)) throw new Error(`hubnx Agent can import from: ${Object.keys(importSources).filter((name) => name !== "memory").map((name) => name.replace(/_/g, "-")).join(", ")}, or an assistant's memory ("surehand import memory")`);
  const source = importSources[sourceName as SourceName];
  // A full path, so applying from another folder reads the same files (the second review).
  const named = folder ? resolve(folder) : undefined;
  const roots = source.find(process.env, homedir(), named);
  if (typeof roots === "string") throw new Error(roots);
  console.log(`Reading ${source.title} from ${Object.values(roots).join(" and ")} (nothing there is changed)…`);
  const plan = await source.plan({ dataFolder: context.dataFolder, roots, timeZone: context.settings.timeZone, now: new Date(), ...(named ? { given: named } : {}) });
  await savePlan(context.dataFolder, plan);
  const room = { "USER.md": await roomLeft(context.dataFolder, "USER.md"), "MEMORY.md": await roomLeft(context.dataFolder, "MEMORY.md") };
  const previewPath = join(importFolder(context.dataFolder, plan.id), "plan.md");
  await writeFile(previewPath, renderPreview(plan, { room, timeZone: context.settings.timeZone, now: new Date(), applyCommand: `surehand import apply ${plan.id}` }), { mode: 0o600 });
  const ticked = plan.items.filter((item) => item.starts === "ticked").length;
  console.log(`\nFound ${plan.items.length} things to bring in (${ticked} ticked to start with), and ${plan.leftBehind.length} left behind, each with why.\nThe preview is ${previewPath}\n`);
  // With no terminal to answer at (the answer came through a pipe), the person applies it when they've looked.
  const reply = context.answer ? await context.answer('Bring them in now, as ticked? Type "yes", or press Return to look at the preview first: ') : process.stdin.isTTY ? await ask('Bring them in now, as ticked? Type "yes", or press Return to look at the preview first: ') : "";
  if (reply.toLowerCase() === "yes") await applyNamed(context, plan.id);
  else console.log(`When you're ready: surehand import apply ${plan.id}`);
  return plan.id;
}

/**
 * The newest preview, for `apply` with no name, if it isn't applied yet. Only the newest: an older one is a
 * preview of what a newer one has since brought (the 9a review), and is applied by name if at all.
 */
async function latestUnapplied(dataFolder: string): Promise<string> {
  const [newest] = (await readdir(importsFolder(dataFolder)).catch(() => [] as string[])).filter((name) => /^[0-9]{8}-[0-9]{6}-[a-z_]+$/.test(name)).sort().reverse();
  const applied = newest ? await readFile(join(importFolder(dataFolder, newest), "applied.json")).then(() => true, () => false) : true;
  if (!newest || applied) throw new Error('There\'s no import waiting to be applied: make one with "surehand import" and the app\'s name (openclaw, hermes, claude-code, chatgpt), or "surehand import memory"');
  return newest;
}

export async function applyNamed(context: ImportContext, given: string | undefined): Promise<readonly ItemOutcome[]> {
  const id = given ?? (await latestUnapplied(context.dataFolder));
  const plan = await readPlan(context.dataFolder, id);
  const preview = await readFile(join(importFolder(context.dataFolder, id), "plan.md"), "utf8");
  const ticks = readTicks(preview, plan);
  if ("problem" in ticks) throw new Error(ticks.problem);
  const source = importSources[plan.source];
  const folders = await checkFolders({ data: context.dataFolder, tools: context.settings.toolsFolder });
  const answer = context.answer ?? ask;
  const outcomes = await applyImport({
    dataFolder: context.dataFolder,
    folders,
    id,
    ticked: ticks.ticked,
    timeZone: context.settings.timeZone,
    readKeys: (locators) => source.readKeys(plan, locators, join(importsFolder(context.dataFolder), ".reading")),
    keepKey: async (key: KeyFound, label: string, value: string) => {
      const name = key.kind === "telegram_token" ? secretNames.telegramToken : secretNames.modelKey(key.route);
      if (await context.secrets.get(name)) return "already_kept";
      const note = keyNote(plan, key);
      const yes = (await answer(`${note ? `${note}\n` : ""}Keep ${label} in this computer's keychain for hubnx Agent? Type "yes" to keep it: `)).toLowerCase() === "yes";
      if (!yes) return "declined";
      await context.secrets.set(name, value);
      return "kept";
    },
    setModel: async (route, model) => {
      const settings = (await readSettings(context.dataFolder)) ?? context.settings;
      await writeSettings(context.dataFolder, { ...settings, route, model });
    },
  });
  const brought = outcomes.filter((each) => each.outcome === "brought_in").length;
  const notBrought = outcomes.filter((each) => each.outcome === "not_brought_in");
  console.log(`\nBrought in ${brought} of ${outcomes.length} ticked.${notBrought.length > 0 ? ` Not brought in:\n${notBrought.map((each) => `  - ${each.what}: ${each.detail ?? ""}`).join("\n")}` : ""}\nWhat came over, and why anything didn't: ${join(importFolder(context.dataFolder, id), "report.md")}\nTo put things back as they were: surehand import undo ${id}`);
  return outcomes;
}

export async function undoNamed(context: ImportContext, given: string | undefined): Promise<void> {
  if (!given) throw new Error("Name the import to undo (its name is in the preview's path), e.g. surehand import undo 20261113-195800-openclaw");
  const folders = await checkFolders({ data: context.dataFolder, tools: context.settings.toolsFolder });
  const said = await undoImport(context.dataFolder, folders, given);
  console.log(["Undone.", ...said].join("\n"));
}
