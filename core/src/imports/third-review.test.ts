// Steps 9c and 9d's review (2026-11-14; docs/port/imports.md › The third review): each test names the finding
// it guards.
import { execFileSync } from "node:child_process";
import { link, mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { findClaudeCode, planClaudeCode } from "./claude-code.ts";
import { findHermes, planHermes } from "./hermes.ts";
import { scheduleOfJob } from "./openclaw-jobs.ts";
import { findOpenClaw, planOpenClaw } from "./openclaw.ts";
import { planPastedMemory } from "./memory-paste.ts";
import { hermesFixture } from "./testing/hermes-fixture.ts";
import { openClawFixture } from "./testing/openclaw-fixture.ts";

let root: string;
let data: string;
beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), "surehand-third-review-")));
  data = join(root, "data");
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

const now = new Date("2026-11-14T12:00:00Z");
let clock = now.getTime();
const planOf = async (plan: typeof planHermes, roots: Readonly<Record<string, string>> | string) => {
  if (typeof roots === "string") throw new Error(roots);
  return plan({ dataFolder: data, roots, timeZone: "UTC", now: new Date((clock += 1_000)) });
};

describe("steps 9c and 9d's review", () => {
  it("refuses a Hermes profile that is a link to somewhere else (finding 1)", async () => {
    const hermes = join(root, ".hermes");
    await hermesFixture(hermes);
    await rm(join(hermes, "profiles", "work"), { recursive: true });
    await mkdir(join(root, "elsewhere"));
    await writeFile(join(root, "elsewhere", ".env"), "OPENAI_API_KEY=sk-proj-OUTSIDEOUTSIDEOUTSIDE000000000\n");
    await symlink(join(root, "elsewhere"), join(hermes, "profiles", "work"));
    expect(findHermes({}, root)).toEqual(expect.stringContaining("is a link to somewhere else"));
  });

  it("names table rows in OpenClaw's memory, and takes a pasted table a row at a time (finding 2)", async () => {
    const state = join(root, ".openclaw");
    await openClawFixture(state, "files");
    await writeFile(join(state, "workspace", "MEMORY.md"), "- Lives in Lisbon.\n\n| Who | Birthday |\n|---|---|\n| Mum | 12 March |\n| Ann | 3 June |\n");
    const plan = await planOf(planOpenClaw, findOpenClaw({}, root, state));
    expect(plan.leftBehind).toContainEqual({ what: "4 lines in tables in MEMORY.md", why: expect.stringContaining("copy the facts you want") });

    const pasted = join(root, "answer.txt");
    await writeFile(pasted, "## Facts worth keeping\n\n| Who | Birthday |\n|---|---|\n| Mum | 12 March |\n| Ann | 3 June |\n");
    const answer = await planPastedMemory({ dataFolder: data, roots: { pasted }, timeZone: "UTC", now });
    expect(answer.items.map((item) => item.becomes.kind === "memory_line" && item.becomes.line)).toEqual(["Mum, 12 March", "Ann, 3 June"]);
  }, 30_000);

  it("reads Claude Code's rules and skills whole, however full the rest of ~/.claude is (findings 3 and 4)", async () => {
    const claude = join(root, ".claude");
    await mkdir(join(claude, "rules", "work"), { recursive: true });
    await mkdir(join(claude, "skills", "review", "scripts", "deep"), { recursive: true });
    await mkdir(join(claude, "file-history", "x"), { recursive: true });
    await writeFile(join(claude, "rules", "work", "style.md"), "- Write in British English.\n");
    await writeFile(join(claude, "skills", "review", "SKILL.md"), "---\nname: review\ndescription: Reviews a change.\n---\nReview it.\n");
    await writeFile(join(claude, "skills", "review", "scripts", "deep", "check.sh"), "echo check\n");
    // A busy ~/.claude: more files elsewhere than one listing reads.
    execFileSync("/bin/sh", ["-c", "for i in $(seq 1 21000); do : > f$i; done"], { cwd: join(claude, "file-history", "x") });
    const plan = await planOf(planClaudeCode, findClaudeCode({}, root));
    expect(plan.items.some((item) => item.becomes.kind === "memory_line" && item.becomes.line === "Write in British English.")).toBe(true);
    expect(plan.items.some((item) => item.becomes.kind === "skill" && item.becomes.name === "review")).toBe(true);
    expect(plan.files.some((file) => file.relative === "skills/review/scripts/deep/check.sh" && file.kept === "archived")).toBe(true);
  }, 180_000); // 21,000 files: about 8 s alone, near 60 s inside the full suite at a load of 19 (it timed out three runs running, 12-12)

  it("leaves Hermes's quarantined, archived and inactive organisation skills, naming each (finding 5)", async () => {
    const hermes = join(root, ".hermes");
    const profile = await hermesFixture(hermes);
    const skill = async (path: string, name: string) => {
      await mkdir(join(profile, "skills", path), { recursive: true });
      await writeFile(join(profile, "skills", path, "SKILL.md"), `---\nname: ${name}\ndescription: A skill.\n---\nIt.\n`);
    };
    await skill(".hub/quarantine/bad", "bad");
    await skill(".archive/old", "old");
    await skill("_org/acme/tools/acme-tool", "acme-tool");
    await skill("_org/other/tools/other-tool", "other-tool");
    await writeFile(join(profile, "skills", "_org", ".active_org"), "acme\n");
    const plan = await planOf(planHermes, findHermes({}, root));
    expect(plan.items.filter((item) => item.becomes.kind === "skill").map((item) => item.becomes.kind === "skill" && item.becomes.name).sort()).toEqual(["acme-tool", "arxiv"]);
    expect(plan.leftBehind.map((left) => left.what)).toEqual(expect.arrayContaining([expect.stringContaining("quarantine"), expect.stringContaining("archived"), expect.stringContaining("(other)")]));
  }, 30_000);

  it("reads Hermes's model as Hermes joins provider and model (finding 6)", async () => {
    const hermes = join(root, ".hermes");
    const profile = await hermesFixture(hermes);
    const modelOf = async (yaml: string) => {
      await writeFile(join(profile, "config.yaml"), yaml);
      return (await planOf(planHermes, findHermes({}, root))).items.find((item) => item.becomes.kind === "model")?.becomes;
    };
    expect(await modelOf("model:\n  default: anthropic/claude-opus-4.6\n  provider: openrouter\n")).toEqual({ kind: "model", route: "openrouter", model: "anthropic/claude-opus-4.6" });
    expect(await modelOf("model:\n  default: claude/claude-sonnet-4-5\n")).toEqual({ kind: "model", route: "anthropic", model: "claude-sonnet-4-5" });
    expect(await modelOf("model:\n  default: grok-4\n  provider: x-ai\n")).toEqual({ kind: "model", route: "xai", model: "grok-4" });
  }, 30_000);

  it("brings a job the person declared (a template, a heartbeat task), leaving only OpenClaw's own (finding 7)", () => {
    const job = (declaredBy: string) => ({ id: "j", name: "Call Mum", enabled: true, schedule: { kind: "cron", expr: "0 18 * * 0" }, payload: { kind: "agentTurn", message: "Remind me to call Mum" }, declaredBy });
    expect(scheduleOfJob(job("template:weekly"), "UTC", now)).toMatchObject({ action: { kind: "ask_model" } });
    expect(scheduleOfJob(job("heartbeat-task:mum"), "UTC", now)).toMatchObject({ action: { kind: "ask_model" } });
    expect(scheduleOfJob(job("heartbeat:main"), "UTC", now)).toMatchObject({ leftBehind: expect.any(String) });
  });

  it("never hangs on an active_profile that is a pipe (finding 8)", async () => {
    const hermes = join(root, ".hermes");
    await hermesFixture(hermes);
    await rm(join(hermes, "active_profile"));
    execFileSync("mkfifo", [join(hermes, "active_profile")]);
    expect(findHermes({}, root)).toEqual({ hermes });
  });

  it("leaves a skill with a file it couldn't read, saying which (finding 9)", async () => {
    const claude = join(root, ".claude");
    await mkdir(join(claude, "skills", "review"), { recursive: true });
    await writeFile(join(claude, "skills", "review", "SKILL.md"), "---\nname: review\ndescription: Reviews a change.\n---\nReview it.\n");
    await writeFile(join(root, "outside.sh"), "echo outside\n");
    await link(join(root, "outside.sh"), join(claude, "skills", "review", "helper.sh"));
    const plan = await planOf(planClaudeCode, findClaudeCode({}, root));
    expect(plan.items.some((item) => item.becomes.kind === "skill")).toBe(false);
    expect(plan.leftBehind).toContainEqual({ what: "skills/review", why: expect.stringContaining("helper.sh couldn't be read") });
  });

  it("names OpenClaw's credentials, Hermes's other profiles, and an entry with no words (finding 10)", async () => {
    const state = join(root, ".openclaw");
    await openClawFixture(state, "files");
    await mkdir(join(state, "credentials"));
    await writeFile(join(state, "credentials", "oauth.json"), "{}");
    expect((await planOf(planOpenClaw, findOpenClaw({}, root, state))).leftBehind.map((left) => left.what)).toContain("OpenClaw's saved sign-ins (credentials/)");

    const hermes = join(root, ".hermes");
    const profile = await hermesFixture(hermes);
    await writeFile(join(profile, "memories", "MEMORY.md"), "Lives in Porto.\n§\n🎉\n§\nHas a dog.\n");
    const plan = await planOf(planHermes, findHermes({}, root));
    expect(plan.leftBehind.map((left) => left.what)).toEqual(expect.arrayContaining(["Hermes's other profiles, its default one included", "memories/MEMORY.md, entry 2"]));
    expect(plan.items.filter((item) => item.becomes.kind === "memory_line" && item.becomes.file === "MEMORY.md").map((item) => item.from)).toEqual(["memories/MEMORY.md, entry 1", "memories/MEMORY.md, entry 3"]);
  }, 30_000);
});
