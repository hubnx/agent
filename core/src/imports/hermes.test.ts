// Step 9c's Hermes half (docs/port/imports.md): an install with an active profile, imported with nothing lost.
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readMemory } from "../memory/files.ts";
import { checkFolders } from "../tools/folders.ts";
import { installedSkills } from "../tools/skills.ts";
import { applyImport } from "./apply.ts";
import { findHermes, planHermes, readHermesKeys } from "./hermes.ts";
import { savePlan } from "./plan.ts";
import { readTicks, renderPreview } from "./preview.ts";
import { hermesFixture, hermesKeys } from "./testing/hermes-fixture.ts";

let root: string;
beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), "surehand-hermes-")));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("importing Hermes", () => {
  it("finds the active profile and brings its persona, memory, skill, key and model, naming the rest", async () => {
    const hermes = join(root, ".hermes");
    const profile = await hermesFixture(hermes);
    const roots = findHermes({}, root);
    expect(roots).toEqual({ hermes: profile });
    if (typeof roots === "string") return;
    const data = join(root, "data");
    const plan = await planHermes({ dataFolder: data, roots, timeZone: "UTC", now: new Date("2026-11-14T09:00:00Z") });
    const lines = plan.items.flatMap((item) => (item.becomes.kind === "memory_line" ? [[item.becomes.file, item.becomes.line, item.starts]] : []));
    expect(lines).toEqual([
      ["MEMORY.md", "Works at a design studio in Porto.", "ticked"],
      ["MEMORY.md", "The studio's big client is a bakery chain.", "ticked"],
      ["MEMORY.md", "Ships the bakery site in March.", "ticked"],
      ["USER.md", "Prefers bullet points.", "ticked"],
      ["USER.md", "Always send the weekly report to the client.", "unticked"],
    ]);
    expect(plan.items.find((item) => item.becomes.kind === "persona")).toMatchObject({ starts: "unticked" });
    expect(plan.items.find((item) => item.becomes.kind === "model")?.becomes).toEqual({ kind: "model", route: "anthropic", model: "claude-sonnet-4-5" });
    expect(plan.leftBehind.map((left) => left.what)).toEqual(expect.arrayContaining(["the tool server github (npx)", "AGENTS.md", "Hermes's saved sign-ins", "Hermes's scheduled jobs", "Hermes's past conversations", "Hermes's conversation database"]));
    const preview = renderPreview(plan, { room: { "USER.md": 4_000, "MEMORY.md": 12_000 }, timeZone: "UTC", now: new Date(), applyCommand: "apply" });
    expect(preview).not.toContain(hermesKeys.openai);
    expect(JSON.stringify(plan)).not.toContain("ghp_hermesfixturetoken");

    await savePlan(data, plan);
    const ticks = readTicks(preview, plan);
    if ("problem" in ticks) throw new Error(ticks.problem);
    const kept: string[] = [];
    const folders = await checkFolders({ data, tools: join(root, "hubnx Agent") });
    await applyImport({ dataFolder: data, folders, id: plan.id, ticked: new Set([...ticks.ticked, ...plan.items.filter((item) => item.becomes.kind === "skill").map((item) => item.id)]), readKeys: (locators) => readHermesKeys(plan, locators), keepKey: async (_key, _label, value) => (kept.push(value), "kept"), setModel: async () => undefined });
    expect((await readMemory(data)).find((file) => file.name === "MEMORY.md")!.text).toContain("- The studio's big client is a bakery chain.");
    expect((await installedSkills(folders)).map((skill) => [skill.name, skill.files.length])).toEqual([["arxiv", 2]]);
    expect(kept).toEqual([hermesKeys.openai]);
  }, 30_000);
});
