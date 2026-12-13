// Step 9a's proof (docs/port/imports.md): an OpenClaw install, in the older layout and today's, imported with nothing
// lost. Every memory line, note, skill, job, key and message is brought in, left unticked with a reason, or left
// behind with one; keys are never shown in the preview; a second import brings nothing twice.
import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readMemory } from "../memory/files.ts";
import { readSchedulesNow } from "../schedules/record.ts";
import { checkFolders, type Folders } from "../tools/folders.ts";
import { installedSkills } from "../tools/skills.ts";
import { applyImport } from "./apply.ts";
import { cronTiming, scheduleOfJob } from "./openclaw-jobs.ts";
import { findOpenClaw, planOpenClaw, readOpenClawKeys } from "./openclaw.ts";
import { savePlan, type ImportPlan } from "./plan.ts";
import { readTicks, renderPreview } from "./preview.ts";
import { searchImports } from "./search.ts";
import { fixtureExpects, fixtureKeys, openClawFixture } from "./testing/openclaw-fixture.ts";

let root: string;
let data: string;
let folders: Folders;
beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), "surehand-openclaw-")));
  data = join(root, "data");
  folders = await checkFolders({ data, tools: join(root, "hubnx Agent") });
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

const now = new Date("2026-11-13T20:00:00Z");

async function planned(layout: "files" | "databases"): Promise<ImportPlan> {
  const state = join(root, ".openclaw");
  await openClawFixture(state, layout);
  const roots = findOpenClaw({}, root);
  if (typeof roots === "string") throw new Error(roots);
  return planOpenClaw({ dataFolder: data, roots, timeZone: "Europe/London", now });
}

const preview = (plan: ImportPlan) => renderPreview(plan, { room: { "USER.md": 4_000, "MEMORY.md": 12_000 }, timeZone: "UTC", now: new Date(), applyCommand: "surehand import apply" });

describe.each(["files", "databases"] as const)("importing OpenClaw (%s layout)", (layout) => {
  it("finds every fact, note, skill, job, key and message, and says why for anything left behind", async () => {
    const plan = await planned(layout);
    const lines = (file: string) => plan.items.flatMap((item) => (item.becomes.kind === "memory_line" && item.becomes.file === file ? [{ line: item.becomes.line, starts: item.starts }] : []));
    expect(lines("USER.md")).toEqual([...fixtureExpects.userLines.map((line) => ({ line, starts: "ticked" })), { line: fixtureExpects.riskyUserLine, starts: "unticked" }]);
    expect(lines("MEMORY.md").map((each) => each.line)).toEqual(fixtureExpects.memoryLines);
    expect(plan.leftBehind).toContainEqual({ what: `${fixtureExpects.templateLines} lines of USER.md`, why: expect.stringContaining("template") });

    const persona = plan.items.find((item) => item.becomes.kind === "persona");
    expect(persona).toMatchObject({ starts: "unticked", becomes: { text: expect.stringContaining("You are Pip") } });
    expect(plan.items.filter((item) => item.becomes.kind === "skill").map((item) => item.becomes.kind === "skill" && item.becomes.name)).toEqual(["weather"]);

    const schedules = plan.items.filter((item) => item.becomes.kind === "schedule");
    expect(schedules.map((item) => item.becomes.kind === "schedule" && item.becomes.name)).toEqual(fixtureExpects.schedules);
    expect(schedules[0]).toMatchObject({ starts: "ticked", becomes: { timing: { kind: "daily", times: ["08:00"], weekdays: [1, 2, 3, 4, 5] }, zone: "Europe/Lisbon", action: { kind: "ask_model", instruction: "Summarise my day" } } });
    expect(schedules[1]).toMatchObject({ starts: "unticked", why: "it was switched off in OpenClaw", becomes: { timing: { kind: "every", minutes: 30 }, zone: "Europe/London" } });
    for (const name of fixtureExpects.jobsLeftBehind) expect(plan.leftBehind.some((left) => left.what === `the job ${name}`)).toBe(true);

    const keys = plan.items.flatMap((item) => (item.becomes.kind === "key" ? [item.becomes.key] : []));
    expect(keys).toEqual(expect.arrayContaining([{ kind: "model_key", route: "anthropic" }, { kind: "model_key", route: "openai" }, { kind: "telegram_token" }]));
    expect(keys).toHaveLength(3);
    const model = plan.items.find((item) => item.becomes.kind === "model");
    expect(model).toMatchObject({ starts: "unticked", becomes: { route: "anthropic", model: "claude-sonnet-4-5" } });

    const notes = plan.items.find((item) => item.becomes.kind === "kept_files" && item.becomes.label.includes("notes"));
    expect(notes?.becomes.kind === "kept_files" && notes.becomes.files).toHaveLength(fixtureExpects.notes);
    const conversations = plan.items.find((item) => item.becomes.kind === "kept_files" && item.becomes.label.includes("conversation"));
    expect(conversations?.becomes.kind === "kept_files" && conversations.becomes.label).toBe(`1 conversation with OpenClaw, ${fixtureExpects.conversationMessages} messages`);
    expect(plan.leftBehind.some((left) => left.what === "In the conversations: tool results (1)")).toBe(true);
    if (layout === "databases") expect(plan.leftBehind.some((left) => /cold archive/.test(left.what))).toBe(true);

    expect(plan.leftBehind.map((left) => left.what)).toEqual(expect.arrayContaining(["AGENTS.md", "DREAMS.md and OpenClaw's dreaming", "memory/linked.md", "the tool server files (npx)", "1 other file or folder in OpenClaw's workspace"]));

    // The files holding keys are read and never copied; every other file read is in the archive.
    const notCopied = plan.files.filter((file) => file.kept === "not_copied").map((file) => file.relative);
    expect(notCopied).toEqual(expect.arrayContaining(["openclaw.json", "mcp.json5", ".env"]));
    const text = preview(plan);
    for (const key of Object.values(fixtureKeys)) expect(text).not.toContain(key);
    expect(JSON.stringify(plan)).not.toContain(fixtureKeys.anthropic);
  }, 30_000);

  it("applies what's ticked: lines, paused schedules, searchable conversations, and each key read again on its yes", async () => {
    const plan = await planned(layout);
    await savePlan(data, plan);
    const ticks = readTicks(preview(plan), plan);
    if ("problem" in ticks) throw new Error(ticks.problem);
    const kept = new Map<string, string>();
    await applyImport({
      dataFolder: data,
      folders,
      id: plan.id,
      ticked: new Set([...ticks.ticked, ...plan.items.filter((item) => item.becomes.kind === "skill").map((item) => item.id)]),
      readKeys: (locators) => readOpenClawKeys(plan, locators, join(data, "imports", ".reading")),
      keepKey: async (key, _label, value) => {
        kept.set(key.kind === "model_key" ? key.route : key.kind === "telegram_token" ? "telegram" : "discord", value);
        return "kept";
      },
      setModel: async () => undefined,
      now: () => now,
    });
    const user = (await readMemory(data)).find((file) => file.name === "USER.md")!.text;
    expect(user).toBe(`${fixtureExpects.userLines.map((line) => `- ${line}`).join("\n")}\n`);
    expect(readSchedulesNow(data).map(({ state }) => [state.definition.name, state.status])).toEqual([["Morning briefing", "paused"]]);
    expect((await installedSkills(folders)).map((skill) => skill.name)).toEqual(["weather"]);
    expect((await searchImports(data, "dentist friday")).some((hit) => hit.text.includes("**You**") && hit.text.includes("Move the dentist to Friday."))).toBe(true);
    expect(Object.fromEntries(kept)).toEqual({ anthropic: fixtureKeys.anthropic, openai: fixtureKeys.openai, telegram: fixtureKeys.telegram });
    const conversation = plan.items.find((item) => item.becomes.kind === "kept_files" && item.becomes.label.includes("conversation"));
    const file = conversation?.becomes.kind === "kept_files" ? conversation.becomes.files[0]!.path : "";
    expect(await readFile(join(data, "imports", plan.id, file), "utf8")).toMatch(/^# Planning the week \(2026-10-01\)\n\n\*\*You\*\*/);

    // A second import of the same install brings nothing twice.
    const again = await planOpenClaw({ dataFolder: data, roots: plan.roots, timeZone: "Europe/London", now: new Date(now.getTime() + 60_000) });
    expect(again.items.filter((item) => item.becomes.kind === "memory_line" && item.starts === "ticked")).toEqual([]);
    expect(again.items.some((item) => item.becomes.kind === "kept_files")).toBe(false);
    expect(again.alreadyImported).toBeGreaterThan(0);
  }, 30_000);
});

describe("a key in OpenClaw's own secret store", () => {
  it("follows a store reference to the token `channels add` keeps there, and reads it again on its yes", async () => {
    const state = join(root, ".openclaw");
    await openClawFixture(state, "databases");
    await writeFile(join(state, "openclaw.json"), `{ channels: { telegram: { enabled: true, botToken: { source: "store", provider: "default", id: "TELEGRAM_BOT_TOKEN" } } } }\n`);
    const shared = new DatabaseSync(join(state, "state", "openclaw.sqlite"));
    shared.exec("CREATE TABLE secret_store_entries (scope_kind TEXT NOT NULL, scope_id TEXT NOT NULL, name TEXT NOT NULL, value TEXT NOT NULL, kind TEXT NOT NULL, deleted_at_ms INTEGER)");
    shared.prepare("INSERT INTO secret_store_entries VALUES ('team', '', 'TELEGRAM_BOT_TOKEN', ?, 'secret', NULL)").run(fixtureKeys.telegram);
    shared.close();
    const roots = findOpenClaw({}, root);
    if (typeof roots === "string") throw new Error(roots);
    const plan = await planOpenClaw({ dataFolder: data, roots, timeZone: "UTC", now });
    const token = plan.items.find((item) => item.becomes.kind === "key" && item.becomes.key.kind === "telegram_token");
    expect(token?.becomes.kind === "key" && JSON.parse(token.becomes.locator)).toMatchObject({ kind: "secret_store", name: "TELEGRAM_BOT_TOKEN" });
    expect(JSON.stringify(plan)).not.toContain(fixtureKeys.telegram);
    const locator = token?.becomes.kind === "key" ? token.becomes.locator : "";
    expect((await readOpenClawKeys(plan, [locator], join(data, "imports", ".reading"))).get(locator)).toBe(fixtureKeys.telegram);
  }, 30_000);
});

describe("a Discord bot's token", () => {
  async function planWith(settings: string, environment = "") {
    const state = join(root, ".openclaw");
    await openClawFixture(state, "files");
    await writeFile(join(state, "openclaw.json"), settings);
    if (environment) await writeFile(join(state, ".env"), environment);
    const roots = findOpenClaw({}, root);
    if (typeof roots === "string") throw new Error(roots);
    return planOpenClaw({ dataFolder: data, roots, timeZone: "UTC", now });
  }
  const discordKeys = (plan: ImportPlan) => plan.items.filter((item) => item.becomes.kind === "key" && item.becomes.key.kind === "discord_token");

  it("is found in OpenClaw's settings or its .env, offered once like Telegram's, named as the bot it is, and read again on the yes", async () => {
    const plan = await planWith(`{ channels: { discord: { token: "${fixtureKeys.discord}" } } }\n`, `DISCORD_BOT_TOKEN=${fixtureKeys.discord}\n`);
    // Both places name one bot: one offer.
    expect(discordKeys(plan)).toHaveLength(1);
    expect(discordKeys(plan)[0]).toMatchObject({ starts: "ticked", becomes: { label: "Your Discord bot's token, from OpenClaw's settings" } });
    expect(JSON.stringify(plan)).not.toContain(fixtureKeys.discord);
    const locator = discordKeys(plan)[0]!.becomes.kind === "key" ? (discordKeys(plan)[0]!.becomes as { locator: string }).locator : "";
    expect((await readOpenClawKeys(plan, [locator], join(data, "imports", ".reading"))).get(locator)).toBe(fixtureKeys.discord);
    // The channel's other settings (its servers, who may talk to it) are said to stay behind.
    expect(plan.leftBehind).toContainEqual({ what: "the discord channel", why: expect.stringContaining("Settings › Discord") });
  }, 30_000);

  it("is not offered when what is written isn't shaped like one (a placeholder), and a channel we don't have says so", async () => {
    const plan = await planWith(`{ channels: { discord: { token: "x" }, slack: {} } }\n`);
    expect(discordKeys(plan)).toHaveLength(0);
    expect(plan.leftBehind).toContainEqual({ what: "the slack channel", why: "hubnx Agent talks through Telegram and Discord only, for now" });
  }, 30_000);
});

// Found on the real install's run (2026-11-14, docs/port/imports.md › Built, 9d): what a real release leaves that
// fixtures didn't.
describe("a real install's own things", () => {
  it("leaves the jobs OpenClaw declared for itself (its heartbeat, its memory dreaming), saying what each is", () => {
    const job = (declaredBy: string) => ({ id: "j", name: "x", enabled: true, schedule: { kind: "every", everyMs: 1_800_000 }, payload: { kind: "agentTurn", message: "__openclaw_memory_core_short_term_promotion_dream__" }, declaredBy });
    expect(scheduleOfJob(job("heartbeat:main"), "UTC", now)).toMatchObject({ leftBehind: expect.stringContaining("OpenClaw's heartbeat") });
    expect(scheduleOfJob(job("memory-core:memory-dreaming-promotion"), "UTC", now)).toMatchObject({ leftBehind: expect.stringContaining("dreaming") });
  });

  it("reads a copied folder's agent from its usual place, whatever full path its settings still name", async () => {
    const state = join(root, ".openclaw");
    await openClawFixture(state, "databases");
    await writeFile(join(state, "openclaw.json"), `{ agents: { entries: { main: { default: true, agentDir: "/home/runner/.openclaw/agents/main/agent" } } } }\n`);
    const roots = findOpenClaw({}, root, state);
    if (typeof roots === "string") throw new Error(roots);
    const plan = await planOpenClaw({ dataFolder: data, roots, timeZone: "UTC", now, given: state });
    expect(plan.leftBehind).toContainEqual({ what: "the agent main's folder as the settings name it (/home/runner/.openclaw/agents/main/agent)", why: expect.stringContaining("its usual place there (agents/main/agent) was read instead") });
    expect(plan.items.some((item) => item.becomes.kind === "kept_files" && item.becomes.label.includes("conversation"))).toBe(true);
  }, 30_000);
});

describe("OpenClaw's times as hubnx Agent's", () => {
  it("takes the times it can say exactly and names the rest", () => {
    expect(cronTiming("30 7,19 * * *", "UTC")).toEqual({ timing: { kind: "daily", times: ["07:30", "19:30"], weekdays: [1, 2, 3, 4, 5, 6, 7] }, zone: "UTC" });
    expect(cronTiming("0 9 1 * *", "UTC")).toEqual({ timing: { kind: "monthly", day: 1, time: "09:00" }, zone: "UTC" });
    expect(cronTiming("*/15 * * * *", "UTC")).toEqual({ timing: { kind: "every", minutes: 15 }, zone: "UTC" });
    expect(cronTiming("0 */2 * * *", "UTC")).toEqual({ timing: { kind: "every", minutes: 120 }, zone: "UTC" });
    expect(cronTiming("0 9 * * SAT,SUN", "UTC")).toEqual({ timing: { kind: "daily", times: ["09:00"], weekdays: [6, 7] }, zone: "UTC" });
    expect(cronTiming("0 9 * 1 *", "UTC")).toMatchObject({ leftBehind: expect.stringContaining("can't say exactly") });
    expect(cronTiming("15-45/10 * * * *", "UTC")).toMatchObject({ leftBehind: expect.any(String) });
  });
});
