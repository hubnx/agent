// Your assistant (v1-step3.md › 3b): the name and the way of talking reach the AI as one block of SOUL.md that Settings
// keeps; the person's own lines there stay as they are; a block they edited by hand is never replaced without their
// yes, though its name line follows a new name; a settings file that doesn't read right gives the default assistant.
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { memoryFolder, personaBlockOf, writePersonaOwn } from "../memory/files.ts";
import { applyAssistant, checkedAssistant, defaultAssistant, isAssistant, toneState, type Assistant } from "./assistant.ts";
import { readSettings } from "./settings.ts";

let folder: string;
beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), "surehand-assistant-"));
});
afterEach(async () => {
  await rm(folder, { recursive: true, force: true });
});

const soul = () => readFile(join(memoryFolder(folder), "SOUL.md"), "utf8");
const jarvis: Assistant = { name: "Jarvis", picture: { kind: "drawn", id: "sun" }, tone: "warm" };

describe("your assistant", () => {
  it("writes its name and way of talking as one block at the top of SOUL.md, keeping the person's own lines", async () => {
    await mkdir(memoryFolder(folder), { recursive: true });
    await writeFile(join(memoryFolder(folder), "SOUL.md"), "I love gardening puns.\n");
    expect(await applyAssistant(folder, defaultAssistant, jarvis, { replaceEdited: false })).toEqual({ kind: "done" });
    const text = await soul();
    expect(text).toContain("Your name is Jarvis.");
    expect(text).toContain("Be warm and friendly");
    expect(text.endsWith("I love gardening puns.\n")).toBe(true);
    expect(await toneState(folder, jarvis)).toBe("as_set");
    // Back to the default: the block goes, the person's line stays.
    await applyAssistant(folder, jarvis, defaultAssistant, { replaceEdited: false });
    expect(await soul()).toBe("I love gardening puns.\n");
  });

  it("asks before replacing a block the person edited, but lets a new name follow its name line", async () => {
    await applyAssistant(folder, defaultAssistant, jarvis, { replaceEdited: false });
    const edited = (await soul()).replace("Be warm and friendly", "Be warm, friendly and a little cheeky");
    await writeFile(join(memoryFolder(folder), "SOUL.md"), edited);
    expect(await toneState(folder, jarvis)).toBe("edited");
    expect(await applyAssistant(folder, jarvis, { ...jarvis, tone: "plain" }, { replaceEdited: false })).toEqual({ kind: "edited_by_you" });
    expect(await soul()).toBe(edited);
    // A new name only: its line follows, the person's edit stays.
    await applyAssistant(folder, jarvis, { ...jarvis, name: "Friday" }, { replaceEdited: false });
    expect(await personaBlockOf(folder)).toContain("Your name is Friday.");
    expect(await personaBlockOf(folder)).toContain("a little cheeky");
    // With their yes, replaced.
    await applyAssistant(folder, { ...jarvis, name: "Friday" }, { ...jarvis, name: "Friday", tone: "plain" }, { replaceEdited: true });
    expect(await personaBlockOf(folder)).toBe("Your name is Friday. The person chose it; the app you run in is still called hubnx Agent.\nKeep replies short and plain: the answer first, no small talk, no exclamation marks.");
  });

  it("keeps a name with a $ in it as written, the person's edited lines once (step 3's review, core 9)", async () => {
    await applyAssistant(folder, defaultAssistant, jarvis, { replaceEdited: false });
    await writeFile(join(memoryFolder(folder), "SOUL.md"), (await soul()).replace("Be warm and friendly", "Be warm, and a little cheeky"));
    await applyAssistant(folder, jarvis, { ...jarvis, name: "Ja$'ck" }, { replaceEdited: false });
    const block = (await personaBlockOf(folder)) ?? "";
    expect(block).toContain("Your name is Ja$'ck.");
    expect(block.match(/a little cheeky/g)).toHaveLength(1);
  });

  it("reads a time zone that isn't one as the computer's (core 12)", async () => {
    await writeFile(join(folder, "settings.json"), JSON.stringify({ timeZone: "Mars/Olympus_Mons" }));
    expect((await readSettings(folder))?.timeZone).toBe(Intl.DateTimeFormat().resolvedOptions().timeZone);
  });

  it("says why a name can't be kept in its own words, and keeps only the fields it knows (step 3's review, app 18 and 22)", () => {
    expect(checkedAssistant({ ...jarvis, name: "" })).toBe("Give it a name, or keep hubnx Agent.");
    expect(checkedAssistant({ ...jarvis, name: "x".repeat(41) })).toBe("A name is 40 characters at most.");
    expect(checkedAssistant({ ...jarvis, picture: { kind: "drawn", id: "sun", huge: "x".repeat(10_000) }, extra: true })).toEqual(jarvis);
  });

  it("brings a persona into SOUL.md beside Settings' block, the person's own lines replaced only with their yes (v1-step4.md › 4b)", async () => {
    await applyAssistant(folder, defaultAssistant, jarvis, { replaceEdited: false });
    expect(await writePersonaOwn(folder, "You are calm and kind.", { replaceOwn: false })).toMatchObject({ done: true });
    expect(await soul()).toContain("Your name is Jarvis.");
    expect((await soul()).trimEnd().endsWith("You are calm and kind.")).toBe(true);
    expect(await writePersonaOwn(folder, "You are brisk.", { replaceOwn: false })).toBe("has_own");
    expect(await soul()).toContain("You are calm and kind.");
    expect(await writePersonaOwn(folder, "You are brisk.", { replaceOwn: true })).toMatchObject({ done: true });
    expect(await soul()).toContain("You are brisk.");
    expect(await personaBlockOf(folder)).toContain("Your name is Jarvis.");
  });

  it("keeps only names, pictures and tones it can show, and reads an unreadable one as the default", async () => {
    expect(isAssistant(jarvis)).toBe(true);
    expect(isAssistant({ ...jarvis, name: "" })).toBe(false);
    expect(isAssistant({ ...jarvis, name: "Two\nlines" })).toBe(false);
    expect(isAssistant({ ...jarvis, picture: { kind: "drawn", id: "../../etc" } })).toBe(false);
    expect(isAssistant({ ...jarvis, tone: "sarcastic" })).toBe(false);
    await writeFile(join(folder, "settings.json"), JSON.stringify({ assistant: { name: "x".repeat(41) } }));
    expect((await readSettings(folder))?.assistant).toEqual(defaultAssistant);
  });
});
