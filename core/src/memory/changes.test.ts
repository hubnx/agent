// Step 4c's record of who changed each memory line (docs/decisions/v1-step4.md › 4c): every writer says who, a change
// can be undone while its line is as it left it, and a forgotten line is let go after 30 days.
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { changesPath, readChanges } from "./changes.ts";
import { addLines, appendNote, changeLine, hashOf, letForgottenGo, restoreMemoryFile, undoMemoryChange } from "./files.ts";
import { memoryView } from "./view.ts";

let folder: string;
beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), "surehand-changes-"));
});
afterEach(async () => {
  await rm(folder, { recursive: true, force: true });
});

const you = { kind: "you" } as const;
const memoryText = (file = "MEMORY.md") => readFile(join(folder, "memory", file), "utf8").catch(() => "");

describe("who changed each memory line", () => {
  it("records every writer with the change: hubnx Agent by its call, an import by where the line came from, you, an import undone", async () => {
    await changeLine(folder, "MEMORY.md", { kind: "add", line: "Lives in Lyon" }, { kind: "surehand", callId: "call-7" });
    await addLines(folder, "USER.md", ["- Always call me Sam."], () => ({ kind: "import", importId: "20261117-100000-openclaw", source: "OpenClaw", from: "USER.md, line 25" }));
    await changeLine(folder, "MEMORY.md", { kind: "replace", old: "Lives in Lyon", new: "Lives in Paris" }, you);
    const user = await memoryText("USER.md");
    await restoreMemoryFile(folder, "USER.md", "", hashOf(user), { kind: "import_undone", importId: "20261117-100000-openclaw", source: "OpenClaw" });
    const changes = await readChanges(folder);
    expect(changes.map(({ file, before, after, by }) => ({ file, before, after, by: by.kind }))).toEqual([
      { file: "MEMORY.md", before: null, after: "Lives in Lyon", by: "surehand" },
      { file: "USER.md", before: null, after: "Always call me Sam.", by: "import" },
      { file: "MEMORY.md", before: "Lives in Lyon", after: "Lives in Paris", by: "you" },
      { file: "USER.md", before: "Always call me Sam.", after: null, by: "import_undone" },
    ]);
    expect(changes[0]!.by).toEqual({ kind: "surehand", callId: "call-7" });
    expect(changes[1]!.by).toMatchObject({ from: "USER.md, line 25" });
  });

  it("never fails a change whose record can't be written: the file is the memory", async () => {
    // The record's place taken by a folder: it can't be appended to.
    await mkdir(changesPath(folder), { recursive: true });
    expect(await changeLine(folder, "MEMORY.md", { kind: "add", line: "Lives in Lyon" }, you)).toMatchObject({ done: true });
    expect(await memoryText()).toBe("- Lives in Lyon\n");
  });
});

describe("notes on the Memory screen (decision 6)", () => {
  it("shows each day's notes, newest first, a note by hubnx Agent said so, and forgets and puts back a note line", async () => {
    await appendNote(folder, "Booked the dentist.", new Date("2026-11-16T09:00:00Z"), "UTC", { kind: "surehand", callId: "call-n" });
    await appendNote(folder, "Sam's bike is due a service.", new Date("2026-11-17T09:30:00Z"), "UTC", { kind: "surehand", callId: "call-m" });
    let view = await memoryView(folder, { timeZone: "UTC", now: new Date("2026-11-17T20:00:00Z") });
    expect(view.notes.map((day) => [day.file, day.title, day.lines.map((line) => [line.text, line.who])])).toEqual([
      ["notes/2026-11-17.md", "Tuesday, 17 November", [["09:30 Sam's bike is due a service.", "hubnx Agent, in a conversation"]]],
      ["notes/2026-11-16.md", "Monday, 16 November", [["09:00 Booked the dentist.", "hubnx Agent, in a conversation"]]],
    ]);
    const forgot = await changeLine(folder, "notes/2026-11-17.md", { kind: "remove", line: "09:30 Sam's bike is due a service." }, you);
    expect(forgot).toMatchObject({ done: true });
    view = await memoryView(folder, { timeZone: "UTC", now: new Date("2026-11-17T20:00:00Z") });
    expect(view.notes.map((day) => day.file)).toEqual(["notes/2026-11-16.md"]);
    expect(await undoMemoryChange(folder, (forgot as { changeId: string }).changeId)).toEqual({ done: true });
    expect(await memoryText("notes/2026-11-17.md")).toContain("- 09:30 Sam's bike is due a service.");
  });
});

describe("the record kept whole (step 4's review)", () => {
  it("never records the same words as a change: a line keeps its story (memory 3)", async () => {
    await addLines(folder, "USER.md", ["Always call me Sam."], () => ({ kind: "import", importId: "i", source: "OpenClaw", from: "USER.md, line 3" }));
    expect(await changeLine(folder, "USER.md", { kind: "replace", old: "Always call me Sam.", new: "Always call me Sam." }, you)).toMatchObject({ done: false, problem: "unchanged" });
    expect(await readChanges(folder)).toHaveLength(1);
  });

  it("starts a record on its own line after one cut short by a crash (memory 6), and skips a record without who", async () => {
    await mkdir(join(folder, "memory"), { recursive: true });
    await writeFile(changesPath(folder), '{"id":"c-cut","at":"2026-11-17T09:00:00Z","file":"MEM\n{"id":"c-x","at":"2026-11-17T09:00:00Z","file":"MEMORY.md","before":null,"after":"x","undoes":null}\n'.replace("\n{", "{"));
    await changeLine(folder, "MEMORY.md", { kind: "add", line: "Lives in Lyon" }, you);
    const changes = await readChanges(folder);
    expect(changes.map((change) => change.after)).toEqual(["Lives in Lyon"]);
  });

  it("refuses to undo a change whose line was changed since, though a stale screen offered it (memory 2)", async () => {
    await changeLine(folder, "USER.md", { kind: "add", line: "Lives in Paris" }, you);
    await changeLine(folder, "USER.md", { kind: "replace", old: "Lives in Paris", new: "Lives in Berlin" }, { kind: "surehand", callId: "c" });
    const first = (await readChanges(folder)).at(-1)!;
    await changeLine(folder, "USER.md", { kind: "replace", old: "Lives in Berlin", new: "Lives in Rome" }, { kind: "surehand", callId: "d" });
    await changeLine(folder, "USER.md", { kind: "replace", old: "Lives in Rome", new: "Lives in Berlin" }, you);
    expect(await undoMemoryChange(folder, first.id)).toMatchObject({ done: false, reason: "That line was changed since, so it's left as it is." });
    expect(await memoryText("USER.md")).toBe("- Lives in Berlin\n");
  });
});

describe("undoing a change (the Memory screen's proof: a line forgotten and its change undone)", () => {
  it("puts a forgotten line back, once, recorded as an undo", async () => {
    await changeLine(folder, "MEMORY.md", { kind: "add", line: "Sam's sister Jo visits monthly" }, { kind: "surehand", callId: "call-1" });
    await changeLine(folder, "MEMORY.md", { kind: "remove", line: "Sam's sister Jo visits monthly" }, you);
    expect(await memoryText()).toBe("");
    const forgot = (await readChanges(folder)).at(-1)!;
    expect(await undoMemoryChange(folder, forgot.id)).toEqual({ done: true });
    expect(await memoryText()).toBe("- Sam's sister Jo visits monthly\n");
    expect((await readChanges(folder)).at(-1)).toMatchObject({ before: null, after: "Sam's sister Jo visits monthly", by: you, undoes: forgot.id });
    expect(await undoMemoryChange(folder, forgot.id)).toMatchObject({ done: false, reason: expect.stringContaining("undone already") });
    // Put back, it's the line it was: still hubnx Agent's, from its conversation (step 4c's check found it read "You").
    const view = await memoryView(folder, { timeZone: "UTC", now: new Date() });
    expect(view.files[1]!.lines[0]).toMatchObject({ who: "hubnx Agent, in a conversation", source: { kind: "log" } });
    expect(view.changes.map((change) => [change.words, change.undo])).toEqual([
      ["You put back “Sam's sister Jo visits monthly”", "no"],
      ["You forgot “Sam's sister Jo visits monthly”", "undone"],
      // Its line was changed since: Undo is offered only on each line's newest change.
      ["hubnx Agent remembered “Sam's sister Jo visits monthly”", "no"],
    ]);
  });

  it("puts an edit's old words back, but never over a line changed since", async () => {
    await changeLine(folder, "MEMORY.md", { kind: "add", line: "Likes tea" }, you);
    await changeLine(folder, "MEMORY.md", { kind: "replace", old: "Likes tea", new: "Likes green tea" }, you);
    const edit = (await readChanges(folder)).at(-1)!;
    await changeLine(folder, "MEMORY.md", { kind: "replace", old: "Likes green tea", new: "Likes jasmine tea" }, you);
    expect(await undoMemoryChange(folder, edit.id)).toMatchObject({ done: false, reason: "That line was changed since, so it's left as it is." });
    expect(await memoryText()).toBe("- Likes jasmine tea\n");
    const latest = (await readChanges(folder)).at(-1)!;
    expect(await undoMemoryChange(folder, latest.id)).toEqual({ done: true });
    expect(await memoryText()).toBe("- Likes green tea\n");
  });
});

describe("a forgotten line, let go after 30 days (v1-step4.md › Decided 3)", () => {
  const marker = (at: string) => `[forgotten on ${at.slice(0, 10)}]`;
  const utcDay = (at: Date) => at.toISOString().slice(0, 10);

  it("replaces every trace of a line forgotten more than 30 days ago, and keeps a newer one for Undo", async () => {
    const then = new Date("2026-10-01T09:00:00Z");
    await changeLine(folder, "MEMORY.md", { kind: "add", line: "Old secret" }, { kind: "surehand", callId: "call-1" }, { now: then });
    await changeLine(folder, "MEMORY.md", { kind: "remove", line: "Old secret" }, you, { now: then });
    await changeLine(folder, "MEMORY.md", { kind: "add", line: "Recent fact" }, you, { now: new Date("2026-11-10T09:00:00Z") });
    await changeLine(folder, "MEMORY.md", { kind: "remove", line: "Recent fact" }, you, { now: new Date("2026-11-10T09:00:00Z") });
    const now = new Date("2026-11-17T09:00:00Z");
    expect(await letForgottenGo(folder, now, marker, utcDay)).toBe(2);
    const text = await readFile(changesPath(folder), "utf8");
    expect(text).not.toContain("Old secret");
    expect(text).toContain("[forgotten on 2026-10-01]");
    expect(text).toContain("Recent fact");
    // Nothing more to let go: nothing written.
    expect(await letForgottenGo(folder, now, marker, utcDay)).toBe(0);
    const forgot = (await readChanges(folder)).find((change) => change.after === null && change.before?.startsWith("[forgotten"))!;
    expect(await undoMemoryChange(folder, forgot.id)).toMatchObject({ done: false, reason: expect.stringContaining("more than 30 days ago") });
  });

  it("lets go of a line removed by hand too, once its last change is over 30 days old (step 4's review, memory 1)", async () => {
    await changeLine(folder, "MEMORY.md", { kind: "add", line: "Sam's PIN is 4421" }, { kind: "surehand", callId: "call-1" }, { now: new Date("2026-08-01T09:00:00Z") });
    await writeFile(join(folder, "memory", "MEMORY.md"), "");
    expect(await letForgottenGo(folder, new Date("2026-11-17T09:00:00Z"), marker, utcDay)).toBe(1);
    expect(await readFile(changesPath(folder), "utf8")).not.toContain("4421");
  });

  it("keeps a forgotten line for Undo all of its last day, by the calendar (memory 7)", async () => {
    await changeLine(folder, "MEMORY.md", { kind: "add", line: "Likes tea" }, you, { now: new Date("2026-11-17T01:00:00Z") });
    await changeLine(folder, "MEMORY.md", { kind: "remove", line: "Likes tea" }, you, { now: new Date("2026-11-17T01:00:00Z") });
    expect(await letForgottenGo(folder, new Date("2026-12-17T23:00:00Z"), marker, utcDay)).toBe(0);
    expect(await letForgottenGo(folder, new Date("2026-12-18T00:30:00Z"), marker, utcDay)).toBe(2);
  });

  it("lets nothing go from a file it can't read for certain", async () => {
    await changeLine(folder, "MEMORY.md", { kind: "add", line: "Likes tea" }, you, { now: new Date("2026-08-01T09:00:00Z") });
    await writeFile(join(folder, "memory", "MEMORY.md"), Buffer.from([0xff, 0xfe, 0x00]));
    expect(await letForgottenGo(folder, new Date("2026-11-17T09:00:00Z"), marker, utcDay)).toBe(0);
  });

  it("keeps a line that's back in memory since: it's remembered again", async () => {
    const then = new Date("2026-09-01T09:00:00Z");
    await changeLine(folder, "MEMORY.md", { kind: "add", line: "Lives in Lyon" }, you, { now: then });
    await changeLine(folder, "MEMORY.md", { kind: "remove", line: "Lives in Lyon" }, you, { now: then });
    // Written back by hand: no record of it, but it's in the file.
    await changeLine(folder, "MEMORY.md", { kind: "add", line: "Lives in Lyon" }, you, { now: new Date("2026-09-02T09:00:00Z") });
    expect(await letForgottenGo(folder, new Date("2026-11-17T09:00:00Z"), marker, utcDay)).toBe(0);
  });
});
