// Step 9b's proof, ChatGPT's half (docs/port/imports.md): an export, unpacked or as its zip, imported with nothing
// lost. Every conversation once, in the order ChatGPT showed it; custom instructions offered as lines; a damaged
// conversation and one listed twice said; every other file of the export named, and the export left as it is.
import { mkdir, mkdtemp, readFile, realpath, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readMemory } from "../memory/files.ts";
import { checkFolders } from "../tools/folders.ts";
import { applyImport } from "./apply.ts";
import { findChatgptExport, planChatgpt } from "./chatgpt.ts";
import { savePlan, type ImportPlan } from "./plan.ts";
import { readTicks, renderPreview } from "./preview.ts";
import { searchImports } from "./search.ts";
import { chatgptExpects, chatgptExportFixture } from "./testing/chatgpt-fixture.ts";

let root: string;
beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), "surehand-chatgpt-")));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

const now = new Date("2026-11-13T21:00:00Z");

async function planned(as: "folder" | "zip"): Promise<ImportPlan> {
  const folder = join(root, "export");
  await mkdir(folder);
  await chatgptExportFixture(folder, as === "zip" ? join(root, "export.zip") : undefined);
  const roots = findChatgptExport({}, root, as === "zip" ? join(root, "export.zip") : folder);
  if (typeof roots === "string") throw new Error(roots);
  return planChatgpt({ dataFolder: join(root, "data"), roots, timeZone: "UTC", now });
}

describe.each(["folder", "zip"] as const)("importing a ChatGPT export (%s)", (as) => {
  it("keeps every conversation once, offers the custom instructions, and names every other file", async () => {
    const plan = await planned(as);
    const conversations = plan.items.find((item) => item.becomes.kind === "kept_files");
    expect(conversations?.becomes.kind === "kept_files" && conversations.becomes.label).toBe(`${chatgptExpects.conversations} conversations with ChatGPT, ${chatgptExpects.messages} messages`);
    expect(plan.items.filter((item) => item.becomes.kind === "memory_line").map((item) => item.becomes.kind === "memory_line" && item.becomes.line)).toEqual(chatgptExpects.customInstructions);
    const left = plan.leftBehind.map((each) => each.what);
    expect(left).toEqual(expect.arrayContaining(["1 conversation that couldn't be read", "1 conversation listed twice in the export", "1 conversation in Projects", "ChatGPT's saved memories", "your account details (email, phone, settings)", "group chats", "chat.html", "pictures and files from the conversations"]));
    expect(plan.files.map((file) => [file.relative, file.kept])).toEqual([["conversations-000.json", "read_in_place"], ["conversations-001.json", "read_in_place"]]);
    expect(renderPreview(plan, { room: { "USER.md": 4_000, "MEMORY.md": 12_000 }, timeZone: "UTC", now: new Date(), applyCommand: "surehand import apply" })).not.toContain("teacher@example.org");
  }, 30_000);

  it("applies it: the conversations searchable, the instructions in USER.md, the export unchanged", async () => {
    const plan = await planned(as);
    const data = join(root, "data");
    await savePlan(data, plan);
    const ticks = readTicks(renderPreview(plan, { room: { "USER.md": 4_000, "MEMORY.md": 12_000 }, timeZone: "UTC", now: new Date(), applyCommand: "surehand import apply" }), plan);
    if ("problem" in ticks) throw new Error(ticks.problem);
    const before = await stat(join(root, as === "zip" ? "export.zip" : "export/conversations-000.json"));
    await applyImport({ dataFolder: data, folders: await checkFolders({ data, tools: join(root, "hubnx Agent") }), id: plan.id, ticked: ticks.ticked, readKeys: async () => new Map(), keepKey: async () => "declined", setModel: async () => undefined, now: () => now });
    expect((await readMemory(data)).find((file) => file.name === "USER.md")!.text).toBe(`${chatgptExpects.customInstructions.map((line) => `- ${line}`).join("\n")}\n`);
    const hits = await searchImports(data, "francesinha");
    expect(hits.map((hit) => hit.text)).toEqual(["**ChatGPT** (2026-09-21 14:13 UTC): Try a francesinha."]);
    expect(hits[0]!.file).toMatch(/^kept\/conversations\/chatgpt\/chats\/c2\.md$/);
    const lesson = await readFile(join(data, "imports", plan.id, "kept/conversations/chatgpt/chats/c1.md"), "utf8");
    expect(lesson).toContain("Start with pizza slices.");
    expect((await searchImports(data, "outline")).every((hit) => hit.file.startsWith("kept/conversations/chatgpt/g-p-thesis/"))).toBe(true);
    expect((await stat(join(root, as === "zip" ? "export.zip" : "export/conversations-000.json"))).mtimeMs).toBe(before.mtimeMs);
  }, 30_000);
});

describe("finding the export", () => {
  it("asks for it by name, saying where ChatGPT makes one", () => {
    expect(findChatgptExport({}, root)).toContain("Settings › Data controls › Export data");
    expect(findChatgptExport({}, root, join(root, "missing.zip"))).toContain("There's no file or folder");
  });
});
