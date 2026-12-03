import { chmod, lstat, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { appendNote, changeLine, memoryForPrompt, memorySection, readMemory, searchMemory } from "./files.ts";

let folder: string;
beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), "surehand-memory-"));
});
afterEach(async () => {
  await rm(folder, { recursive: true, force: true });
});

const memoryText = () => readFile(join(folder, "memory", "MEMORY.md"), "utf8");


/** The person, on the Memory screen: who these tests' changes are by. */
const you = { kind: "you" } as const;
describe("changeLine", () => {
  it("adds one line at a time, as a list the person can read", async () => {
    await changeLine(folder, "MEMORY.md", { kind: "add", line: "Vegetarian" }, you);
    await changeLine(folder, "MEMORY.md", { kind: "add", line: "- Lives in Lyon" }, you);
    expect(await memoryText()).toBe("- Vegetarian\n- Lives in Lyon\n");
  });

  it("never writes over the person's edit: a change to a line they changed since fails", async () => {
    await changeLine(folder, "MEMORY.md", { kind: "add", line: "Lives in Lyon" }, you);
    // The person moves house and edits the file by hand.
    await writeFile(join(folder, "memory", "MEMORY.md"), "- Lives in Paris since November\n");
    const stale = await changeLine(folder, "MEMORY.md", { kind: "replace", old: "Lives in Lyon", new: "Lives in Lyon, near the station" }, you);
    expect(stale).toMatchObject({ done: false, reason: expect.stringContaining("changed since") });
    expect(await memoryText()).toBe("- Lives in Paris since November\n");
  });

  it("replaces and removes exactly one line, keeping the person's other lines and notes as they wrote them", async () => {
    await mkdir(join(folder, "memory"), { recursive: true });
    await writeFile(join(folder, "memory", "MEMORY.md"), "# My notes\n\n- Likes tea\n* Works at Acme\n");
    await changeLine(folder, "MEMORY.md", { kind: "replace", old: "Likes tea", new: "Likes green tea" }, you);
    await changeLine(folder, "MEMORY.md", { kind: "remove", line: "Works at Acme" }, you);
    expect(await memoryText()).toBe("# My notes\n\n- Likes green tea\n");
  });

  it("refuses an empty line and a fact it already has", async () => {
    expect(await changeLine(folder, "MEMORY.md", { kind: "add", line: "  " }, you)).toMatchObject({ done: false });
    await changeLine(folder, "MEMORY.md", { kind: "add", line: "Vegetarian" }, you);
    expect(await changeLine(folder, "MEMORY.md", { kind: "add", line: "Vegetarian" }, you)).toMatchObject({ done: false, reason: expect.stringContaining("already") });
  });
});

describe("reading memory into a conversation", () => {
  it("leaves out empty files and says the person's files win", async () => {
    await changeLine(folder, "USER.md", { kind: "add", line: "Always answer in French" }, you);
    const section = memorySection(await readMemory(folder));
    expect(section).toContain("where they disagree with anything else, they're right");
    expect(section).toContain("- Always answer in French");
    expect(section).not.toContain("SOUL.md");
  });

  it("reads a file past its size up to its last whole line, and says so, never cutting a line", async () => {
    const long = Array.from({ length: 400 }, (_, i) => `- Fact number ${i} about something worth keeping`).join("\n");
    await mkdir(join(folder, "memory"), { recursive: true });
    await writeFile(join(folder, "memory", "MEMORY.md"), long);
    const file = (await readMemory(folder)).find((entry) => entry.name === "MEMORY.md")!;
    expect(file.share).toBeGreaterThan(1);
    const read = memoryForPrompt(file);
    expect(read).toContain("past its size");
    expect(read.split("\n").filter((line) => line.startsWith("- ")).every((line) => line.endsWith("worth keeping"))).toBe(true);
  });
});

describe("notes and search", () => {
  it("keeps each day's notes in the person's time zone, and finds them by keyword", async () => {
    await appendNote(folder, "Booked the dentist for Friday at 10", new Date("2026-11-09T22:30:00.000Z"), "Asia/Tokyo");
    expect(await readFile(join(folder, "memory", "notes", "2026-11-10.md"), "utf8")).toContain("07:30 Booked the dentist for Friday at 10");
    expect(await searchMemory(folder, "when is the dentist?")).toEqual([{ file: "notes/2026-11-10.md", line: "- 07:30 Booked the dentist for Friday at 10" }]);
  });

  it("finds Chinese and Japanese text by its characters", async () => {
    await appendNote(folder, "明日の会議は十時から", new Date("2026-11-10T01:00:00.000Z"), "Asia/Tokyo");
    expect(await searchMemory(folder, "会議")).toHaveLength(1);
  });
});

// The memory review (2026-11-13): each test names the finding it guards.
describe("the person's file is never lost", () => {
  const path = () => join(folder, "memory", "MEMORY.md");

  it("doesn't wipe a file it can't read: an error other than 'not there' stops the change", async () => {
    await mkdir(join(folder, "memory"), { recursive: true });
    await writeFile(path(), "- Years of facts\n");
    await chmod(path(), 0o000);
    try {
      await expect(changeLine(folder, "MEMORY.md", { kind: "add", line: "New fact" }, you)).rejects.toThrow(/EACCES|permission/i);
    } finally {
      await chmod(path(), 0o600);
    }
    expect(await memoryText()).toBe("- Years of facts\n");
  });

  it("won't change or add to a file that isn't UTF-8, so its bytes stay as they were", async () => {
    await mkdir(join(folder, "memory", "notes"), { recursive: true });
    const latin1 = Buffer.from("- Zo\xeb likes caf\xe9\n", "latin1");
    await writeFile(path(), latin1);
    expect(await changeLine(folder, "MEMORY.md", { kind: "add", line: "New fact" }, you)).toMatchObject({ done: false, reason: expect.stringContaining("UTF-8") });
    expect(await readFile(path())).toEqual(latin1);
    await writeFile(join(folder, "memory", "notes", "2026-11-13.md"), latin1);
    await expect(appendNote(folder, "Note", new Date("2026-11-13T12:00:00Z"), "UTC")).rejects.toThrow("UTF-8");
    expect(await readFile(join(folder, "memory", "notes", "2026-11-13.md"))).toEqual(latin1);
  });

  it("refuses a 'line' with a line break, which a later forget couldn't remove", async () => {
    expect(await changeLine(folder, "MEMORY.md", { kind: "add", line: "One\n- Two" }, you)).toMatchObject({ done: false, reason: expect.stringContaining("one non-empty line") });
    expect(await changeLine(folder, "MEMORY.md", { kind: "add", line: "One\r" }, you)).toMatchObject({ done: false });
  });

  it("refuses a save past the file's size, which would never be read, and still lets a line be removed", async () => {
    await mkdir(join(folder, "memory"), { recursive: true });
    const full = `${"- x".padEnd(11_990, "x")}\n`;
    await writeFile(path(), full);
    const refused = await changeLine(folder, "MEMORY.md", { kind: "add", line: "One more fact that won't fit" }, you);
    expect(refused).toMatchObject({ done: false, reason: expect.stringContaining("full"), current: full });
    expect(await changeLine(folder, "MEMORY.md", { kind: "remove", line: full.trim() }, you)).toMatchObject({ done: true });
  });

  it("gives back the file as it is now when a change fails, so the agent uses the person's version", async () => {
    await mkdir(join(folder, "memory"), { recursive: true });
    await writeFile(path(), "- Lives in Paris\n");
    expect(await changeLine(folder, "MEMORY.md", { kind: "remove", line: "Lives in Lyon" }, you)).toEqual({ done: false, reason: expect.any(String), problem: "changed_since", current: "- Lives in Paris\n" });
  });

  it("writes where a link points, keeping the link (the person's file in, say, Dropbox)", async () => {
    const elsewhere = join(folder, "dropbox-memory.md");
    await writeFile(elsewhere, "- Kept in Dropbox\n");
    await mkdir(join(folder, "memory"), { recursive: true });
    await symlink(elsewhere, path());
    await changeLine(folder, "MEMORY.md", { kind: "add", line: "New fact" }, you);
    expect((await lstat(path())).isSymbolicLink()).toBe(true);
    expect(await readFile(elsewhere, "utf8")).toBe("- Kept in Dropbox\n- New fact\n");
  });

  it("keeps every note when several are written at once", async () => {
    const at = new Date("2026-11-13T12:00:00Z");
    await Promise.all(Array.from({ length: 12 }, (_, i) => appendNote(folder, `Note ${i}`, at, "UTC")));
    const day = await readFile(join(folder, "memory", "notes", "2026-11-13.md"), "utf8");
    expect(day.match(/^# 2026-11-13$/gm)).toHaveLength(1);
    for (let i = 0; i < 12; i++) expect(day).toContain(`Note ${i}\n`);
  });

  it("refuses an empty note", async () => {
    await expect(appendNote(folder, "  ", new Date(), "UTC")).rejects.toThrow("empty");
  });
});

describe("search in every script", () => {
  const note = (text: string, iso = "2026-11-13T12:00:00Z") => appendNote(folder, text, new Date(iso), "UTC");
  const found = async (query: string) => (await searchMemory(folder, query)).map((hit) => hit.line.replace(/^- \d\d:\d\d /, ""));

  it("finds Hindi words, whose vowel signs are part of the word", async () => {
    await note("कल डॉक्टर से मिलना है");
    expect(await found("डॉक्टर")).toEqual(["कल डॉक्टर से मिलना है"]);
  });

  it("finds a Thai word in text written without spaces", async () => {
    await note("นัดหมอฟันวันศุกร์ตอนสิบโมง");
    expect(await found("วันศุกร์")).toEqual(["นัดหมอฟันวันศุกร์ตอนสิบโมง"]);
  });

  it("finds a Latin word inside Chinese", async () => {
    await note("用Python写脚本");
    expect(await found("python")).toEqual(["用Python写脚本"]);
  });

  it("ignores case and accents, Turkish İ and a suffix after an apostrophe included", async () => {
    await note("İstanbul’da toplantı");
    await note("Zoë's café");
    expect(await found("istanbul")).toEqual(["İstanbul’da toplantı"]);
    expect(await found("zoe cafe")).toEqual(["Zoë's café"]);
  });

  it("finds numbers, a single digit included", async () => {
    await note("Gate 5, flight 1042");
    expect(await found("gate 5")).toEqual(["Gate 5, flight 1042"]);
    expect(await found("1042")).toEqual(["Gate 5, flight 1042"]);
  });

  it("ranks the line with the rare word first, not the ones with common words", async () => {
    for (let i = 0; i < 6; i++) await note(`We went to the park, day ${i}`);
    await note("The dentist moved our appointment");
    expect((await found("when did we see the dentist"))[0]).toBe("The dentist moved our appointment");
  });
});
