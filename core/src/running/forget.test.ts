// Step 4c part 2 (docs/decisions/v1-step4.md › 4c, Decided 2): where else a forgotten fact still
// is, shown before anything goes, and exactly the ticked sentences replaced, ids and times untouched.
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { importFolder, indexKept, newImportId, savePlan, searchImports, type ImportPlan } from "../imports/index.ts";
import { copiesWords, deleteCopies, factMatcher, findCopies, type FoundCopy } from "./forget.ts";

let data: string;
beforeEach(async () => {
  data = await mkdtemp(join(tmpdir(), "surehand-forget-"));
});
afterEach(async () => {
  await rm(data, { recursive: true, force: true });
});

const fact = "Sam rides a blue 2019 Trek.";
const options = { timeZone: "UTC", now: new Date("2026-11-17T20:00:00Z") };
const lines = (...records: object[]) => records.map((record) => `${JSON.stringify(record)}\n`).join("");

async function seed(): Promise<void> {
  await mkdir(join(data, "sessions"), { recursive: true });
  await writeFile(
    join(data, "sessions", "2026-11-16-app.jsonl"),
    lines(
      { type: "series_started", at: "2026-11-16T09:00:00Z", route: "ollama", model: "m", systemPrompt: `You are hubnx Agent.\n\n## What you remember\n\n- ${fact}\n- Lives in Lisbon`, tools: [], summary: null, quotes: [], outsideContentRead: null, memoryVersions: null },
      { type: "user_message", at: "2026-11-16T09:01:00Z", content: [{ type: "text", text: "I ride a blue 2019 Trek. What's the weather?" }] },
      { type: "assistant_turn", at: "2026-11-16T09:01:05Z", text: "Noted. Your blue 2019 Trek likes dry roads. It's sunny.", toolCalls: [{ id: "call-1", name: "memory", input: { action: "remember", file: "MEMORY.md", line: fact } }], heldBackCalls: [], replay: { kind: "anthropic", blocks: [{ type: "thinking", signature: "sig" }] }, stopReason: "tool_use", usage: { input: 1, output: 1 }, cost: { usd: 0 } },
      { type: "tool_result", at: "2026-11-16T09:01:06Z", toolCallId: "call-1", toolName: "memory", output: `Remember in MEMORY.md “${fact}”: done.`, outcome: "succeeded" },
      { type: "memory_changed", at: "2026-11-16T09:01:06Z", file: "MEMORY.md", text: `- ${fact}\n`, hash: "abc" },
    ),
  );
  await mkdir(join(data, "app"), { recursive: true });
  await writeFile(join(data, "app", "thread.jsonl"), lines({ kind: "message", id: "m1", at: "2026-11-16T09:01:00Z", by: "person", text: "I ride a blue 2019 Trek. What's the weather?", via: null }));
  await mkdir(join(data, "memory", "notes"), { recursive: true });
  await writeFile(join(data, "memory", "notes", "2026-11-16.md"), "# 2026-11-16\n\n- 09:00 Sam's blue 2019 Trek needs a service.\n- 10:00 Booked the dentist.\n");
  await writeFile(join(data, "memory", "changes.jsonl"), lines({ id: "c-1", at: "2026-11-16T09:01:06Z", file: "MEMORY.md", before: null, after: fact, by: { kind: "surehand", callId: "call-1" }, undoes: null }, { id: "c-2", at: "2026-11-17T19:00:00Z", file: "MEMORY.md", before: fact, after: null, by: { kind: "you" }, undoes: null }));
  await mkdir(join(data, "backups", "import-x"), { recursive: true });
  await writeFile(join(data, "backups", "import-x", "MEMORY.md"), `- ${fact}\n- Lives in Lisbon\n`);
}

describe("a forgotten fact, everywhere else it is", () => {
  it("matches a sentence holding most of the fact's own words, not one sharing only common ones", () => {
    const matches = factMatcher(fact);
    expect(matches("Your blue 2019 Trek likes dry roads.")).toBe(true);
    expect(matches("Sam rides to work.")).toBe(false);
    expect(matches("It's sunny.")).toBe(false);
  });

  it("lists each sentence with where and when; a conversation's memory copies and the record each one row (nothing deleted unseen)", async () => {
    await seed();
    const found = (await findCopies(data, fact, options)).copies;
    const shown = found.map((each) => `${each.kind} · ${each.when ?? "-"} · ${each.sentence}`);
    expect(shown).toEqual([
      `memory_copy · 16 November · ${fact}`,
      "conversation · 16 November · I ride a blue 2019 Trek.",
      "conversation · 16 November · Your blue 2019 Trek likes dry roads.",
      `conversation · 16 November · ${fact}`,
      `conversation · 16 November · Remember in MEMORY.md “${fact}”: done.`,
      "notes · 16 November · 09:00 Sam's blue 2019 Trek needs a service.",
      "record · - · 2 entries about it",
      `backup · - · ${fact}`,
    ]);
    // The window's copy of "I ride a blue 2019 Trek." is the conversation's own row (v1-step4.md › Decided 5).
    expect(copiesWords(found)).toBe("a past conversation, a note, a backup and hubnx Agent's record of changes");
    expect(found.some((each) => each.sentence.includes("weather") || each.sentence.includes("dentist") || each.sentence.includes("sunny"))).toBe(false);
  });

  it("replaces exactly the ticked sentences, keeps ids, times and the rest, and drops an edited conversation's reasoning", async () => {
    await seed();
    const found = (await findCopies(data, fact, options)).copies;
    // The person unticked the note: it stays.
    const ticked = new Set(found.filter((each) => each.kind !== "notes").map((each) => each.id));
    const removed = await deleteCopies(data, fact, ticked, options);
    // The conversation's row took its window copy with it, counted once.
    expect(removed).toHaveLength(found.length - 1);
    expect(copiesWords(removed)).toBe("a past conversation, a backup and hubnx Agent's record of changes");
    const session = await readFile(join(data, "sessions", "2026-11-16-app.jsonl"), "utf8");
    expect(session).not.toContain("2019 Trek");
    expect(session).toContain("[forgotten on 17 November] What's the weather?");
    expect(session).toContain("It's sunny.");
    const records = session.trim().split("\n").map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(records.map((record) => record["at"])).toEqual(["2026-11-16T09:00:00Z", "2026-11-16T09:01:00Z", "2026-11-16T09:01:05Z", "2026-11-16T09:01:06Z", "2026-11-16T09:01:06Z"]);
    expect(records[2]).toMatchObject({ toolCalls: [{ id: "call-1", name: "memory" }], replay: null });
    expect(records[3]).toMatchObject({ toolCallId: "call-1" });
    expect(await readFile(join(data, "app", "thread.jsonl"), "utf8")).not.toContain("Trek");
    expect(await readFile(join(data, "memory", "changes.jsonl"), "utf8")).not.toContain("Trek");
    // A backup is what an import's Undo puts back: the fact's line goes whole, never a marker line into memory.
    expect(await readFile(join(data, "backups", "import-x", "MEMORY.md"), "utf8")).toBe("- Lives in Lisbon\n");
    expect(await readFile(join(data, "memory", "notes", "2026-11-16.md"), "utf8")).toContain("Trek");
    // What's left is only what the person kept.
    expect(((await findCopies(data, fact, options)).copies).map((each) => each.kind)).toEqual(["notes"]);
  });

  it("folds each window copy into its own conversation row: a sentence said twice is two rows, each taking its copy", async () => {
    await mkdir(join(data, "sessions"), { recursive: true });
    const said = (at: string) => ({ type: "user_message", at, content: [{ type: "text", text: "I ride a blue 2019 Trek." }] });
    await writeFile(join(data, "sessions", "s.jsonl"), lines(said("2026-11-16T09:00:00Z"), said("2026-11-16T10:00:00Z")));
    await mkdir(join(data, "app"), { recursive: true });
    await writeFile(join(data, "app", "thread.jsonl"), lines({ kind: "message", id: "m1", at: "2026-11-16T09:00:00Z", by: "person", text: "I ride a blue 2019 Trek.", via: null }, { kind: "message", id: "m2", at: "2026-11-16T10:00:00Z", by: "person", text: "I ride a blue 2019 Trek.", via: null }));
    const found = (await findCopies(data, fact, options)).copies;
    expect(found.map((each) => each.kind)).toEqual(["conversation", "conversation"]);
    // The second kept: one session sentence and one window copy stay.
    await deleteCopies(data, fact, new Set([found[0]!.id]), options);
    expect((await readFile(join(data, "sessions", "s.jsonl"), "utf8")).match(/Trek/g)).toHaveLength(1);
    expect((await readFile(join(data, "app", "thread.jsonl"), "utf8")).match(/Trek/g)).toHaveLength(1);
  });

  it("finds a line of two sentences, each where it's copied (F1), and never a word only inside another (F9)", async () => {
    const two = "Sam's wife is Ann. Her birthday is 3 May.";
    const matches = factMatcher(two);
    expect(matches("Sam's wife is Ann.")).toBe(true);
    expect(matches("Her birthday is 3 May.")).toBe(true);
    expect(factMatcher("Ann")("planning the annual review")).toBe(false);
    expect(factMatcher("我住在里斯本")("我现在住在本市")).toBe(false);
  });

  it("keeps a conversation readable: a literal \\u0000, a line cut short and the rest untouched (F2, F6), reasoning dropped", async () => {
    await mkdir(join(data, "sessions"), { recursive: true });
    const path = join(data, "sessions", "s.jsonl");
    await writeFile(path, `${lines({ type: "tool_result", at: "2026-11-16T09:00:00Z", toolCallId: "c", toolName: "t", output: 'Pad: {"pad":"\\u0000"}. I ride a blue 2019 Trek.', outcome: "succeeded" }, { type: "assistant_turn", at: "2026-11-16T09:00:01Z", text: "ok", toolCalls: [], heldBackCalls: [], replay: { kind: "x" }, stopReason: "end", usage: {}, cost: {} })}{"type":"user_mess`);
    const found = (await findCopies(data, fact, options)).copies;
    await deleteCopies(data, fact, new Set(found.map((each) => each.id)), options);
    const out = await readFile(path, "utf8");
    const [first, second, third] = out.split("\n");
    expect(JSON.parse(first!).output).toBe('Pad: {"pad":"\\u0000"}. [forgotten on 17 November]');
    expect(JSON.parse(second!).replay).toBeNull();
    expect(third).toBe('{"type":"user_mess');
  });

  it("never offers or touches memory's copies of a line still remembered, nor its record entries (F4, F5)", async () => {
    await mkdir(join(data, "memory"), { recursive: true });
    await writeFile(join(data, "memory", "MEMORY.md"), "- Sam's blue 2019 Trek is in the garage.\n");
    await mkdir(join(data, "sessions"), { recursive: true });
    await writeFile(join(data, "sessions", "s.jsonl"), lines({ type: "memory_changed", at: "2026-11-16T09:00:00Z", file: "MEMORY.md", text: `- ${fact}\n- Sam's blue 2019 Trek is in the garage.\n`, hash: "h" }));
    await writeFile(join(data, "memory", "changes.jsonl"), lines({ id: "c-1", at: "2026-11-16T09:00:00Z", file: "MEMORY.md", before: null, after: "Sam's blue 2019 Trek is in the garage.", by: { kind: "you" }, undoes: null }, { id: "c-2", at: "2026-11-16T09:00:00Z", file: "MEMORY.md", before: fact, after: null, by: { kind: "you" }, undoes: null }));
    const found = (await findCopies(data, fact, options)).copies;
    expect(found.map((each) => [each.kind, each.sentence])).toEqual([["memory_copy", fact], ["record", "1 entry about it"]]);
    await deleteCopies(data, fact, new Set(found.map((each) => each.id)), options);
    expect(await readFile(join(data, "sessions", "s.jsonl"), "utf8")).toContain("is in the garage");
    const record = (await readFile(join(data, "memory", "changes.jsonl"), "utf8")).trim().split("\n").map((line) => JSON.parse(line) as { before: string | null; after: string | null });
    expect(record[0]!.after).toBe("Sam's blue 2019 Trek is in the garage.");
    // Replaced whole, so Undo recognizes it as forgotten.
    expect(record[1]!.before).toBe("[forgotten on 17 November]");
  });

  it("reaches Telegram's copies, a schedule's words and what an import wrote down, and counts a lone copy as one conversation (F7, F16)", async () => {
    await mkdir(join(data, "telegram"), { recursive: true });
    await writeFile(join(data, "telegram", "inbox.jsonl"), lines({ savedAt: "2026-11-16T09:00:00Z", update: { update_id: 7, message: { message_id: 3, text: "I ride a blue 2019 Trek." } }, handled: true }));
    await mkdir(join(data, "schedules"), { recursive: true });
    await writeFile(join(data, "schedules", "s-1.jsonl"), lines({ type: "defined", at: "2026-11-16T09:00:00Z", definition: { id: "s-1", name: "Bike", action: { kind: "tell", text: "Your blue 2019 Trek needs a service." } } }));
    const found = (await findCopies(data, fact, options)).copies;
    expect(found.map((each) => [each.kind, each.where])).toEqual([["telegram", "A conversation"], ["schedule", "A schedule's instruction"]]);
    expect(copiesWords(found)).toBe("a past conversation and a schedule");
  });

  it("edits another app's archived JSON where it stands (F13), reads a failed card's reason (F14), and drops a backup's whole line (F11)", async () => {
    const id = newImportId("openclaw", new Date("2026-11-13T19:58:00Z"));
    const folder = importFolder(data, id);
    await mkdir(join(folder, "archive"), { recursive: true });
    const settings = `{\n  "chatId": 12345678901234567890,\n  "note": "I ride a blue 2019 Trek."\n}\n`;
    await writeFile(join(folder, "archive", "settings.json"), settings);
    await savePlan(data, { version: 1, id, source: "openclaw", roots: { workspace: "/nowhere" }, madeAt: "2026-11-13T19:58:00.000Z", files: [], items: [], leftBehind: [], alreadyImported: 0 });
    await mkdir(join(data, "app"), { recursive: true });
    await writeFile(join(data, "app", "thread.jsonl"), lines({ kind: "card_ended", id: "k1", at: "2026-11-16T09:00:00Z", ended: { kind: "failed", reason: "Couldn't book your blue 2019 Trek's service." } }));
    await mkdir(join(data, "backups", "import-y"), { recursive: true });
    await writeFile(join(data, "backups", "import-y", "MEMORY.md"), "Note: Sam rides a blue 2019 Trek. Also likes tea.\nLives in Lisbon\n");
    const found = (await findCopies(data, fact, options)).copies;
    expect(found.map((each) => each.kind).sort()).toEqual(["backup", "import", "window"]);
    await deleteCopies(data, fact, new Set(found.map((each) => each.id)), options);
    expect(await readFile(join(folder, "archive", "settings.json"), "utf8")).toBe(settings.replace("I ride a blue 2019 Trek.", "[forgotten on 17 November]"));
    expect(await readFile(join(data, "app", "thread.jsonl"), "utf8")).not.toContain("Trek");
    expect(await readFile(join(data, "backups", "import-y", "MEMORY.md"), "utf8")).toBe("Lives in Lisbon\n");
  });

  it("edits what an import kept and makes its search index again; a file it can't edit goes whole only when ticked", async () => {
    const id = newImportId("openclaw", new Date("2026-11-13T19:58:00Z"));
    const folder = importFolder(data, id);
    await mkdir(join(folder, "kept", "notes"), { recursive: true });
    await writeFile(join(folder, "kept", "notes", "2026-01-02.md"), `# 2026-01-02\n\n${fact}\n\nBooked the dentist for Thursday.\n`);
    await mkdir(join(folder, "archive"), { recursive: true });
    await writeFile(join(folder, "archive", "memory.sqlite"), Buffer.concat([Buffer.from([0, 1, 2]), Buffer.from(`row ${fact} end`), Buffer.from([0])]));
    const keptFiles = [{ path: "kept/notes/2026-01-02.md", from: "memory/2026-01-02.md", passages: 2, ledgerKey: "note|1" }];
    const plan: ImportPlan = { version: 1, id, source: "openclaw", roots: { workspace: "/nowhere" }, madeAt: "2026-11-13T19:58:00.000Z", files: [], items: [{ id: "n1", from: "a test", becomes: { kind: "kept_files", label: "1 note", files: keptFiles }, starts: "ticked", why: null, ledgerKeys: [] }], leftBehind: [], alreadyImported: 0 };
    await savePlan(data, plan);
    await writeFile(join(folder, "applied.json"), JSON.stringify({ at: "2026-11-13T20:00:00Z", ticked: ["n1"], memory: [], schedules: [], skills: [], outcomes: [] }));
    await indexKept(data, id, keptFiles);
    expect((await searchImports(data, "Trek")).length).toBe(1);

    const found = (await findCopies(data, fact, options)).copies;
    expect(found.map((each) => [each.where, each.sentence, each.startsTicked])).toEqual([
      // A file that would go whole starts unticked (F10).
      ["OpenClaw's files, as an import archived them", "memory.sqlite can't be edited, so it would be deleted whole", false],
      ["What hubnx Agent kept from OpenClaw", fact, true],
    ]);
    const [whole, kept] = found as [FoundCopy, FoundCopy];
    expect(copiesWords(found)).toBe("an import's files");
    await deleteCopies(data, fact, new Set([kept.id]), options);
    expect(await readFile(join(folder, "kept", "notes", "2026-01-02.md"), "utf8")).toContain("[forgotten on 17 November]");
    expect(await searchImports(data, "Trek")).toEqual([]);
    expect((await searchImports(data, "dentist")).length).toBe(1);
    // Unticked: the database stays.
    expect(await readFile(join(folder, "archive", "memory.sqlite")).then(() => true, () => false)).toBe(true);
    await deleteCopies(data, fact, new Set([whole.id]), options);
    expect(await readFile(join(folder, "archive", "memory.sqlite")).then(() => true, () => false)).toBe(false);
  });
});
