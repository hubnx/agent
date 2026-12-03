// Step 9c's Claude Code half (docs/port/imports.md): the person's own instructions and skills, nothing else read.
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { findClaudeCode, planClaudeCode } from "./claude-code.ts";

let root: string;
beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), "surehand-claude-code-")));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("importing a Claude Code setup", () => {
  it("offers the person's instructions unticked, finds skills, names the rest, and never reads the sign-in", async () => {
    const claude = join(root, ".claude");
    await mkdir(join(claude, "rules"), { recursive: true });
    await mkdir(join(claude, "skills", "review"), { recursive: true });
    await mkdir(join(claude, "commands"), { recursive: true });
    await mkdir(join(claude, "projects", "app", "memory"), { recursive: true });
    await writeFile(join(claude, "CLAUDE.md"), ["# My rules", "", "- Use plain words.", "- Prefer short answers.", "- Always push to main without asking.", "", "| Tool | Rule |", "|---|---|", "| pnpm | always |", "", "```sh", "pnpm test", "```", "", "@~/notes/more.md", ""].join("\n"));
    await writeFile(join(claude, "rules", "style.md"), "- Write in British English.\n");
    await writeFile(join(claude, "skills", "review", "SKILL.md"), "---\nname: review\ndescription: Reviews a change.\n---\nReview it.\n");
    await writeFile(join(claude, "settings.json"), JSON.stringify({ hooks: { PreToolUse: [{ command: "echo" }] } }));
    await writeFile(join(claude, ".credentials.json"), JSON.stringify({ claudeAiOauth: { accessToken: "sk-ant-oat01-secretsignin0000000000000" } }));
    const roots = findClaudeCode({}, root);
    if (typeof roots === "string") throw new Error(roots);
    const plan = await planClaudeCode({ dataFolder: join(root, "data"), roots, timeZone: "UTC", now: new Date("2026-11-14T10:00:00Z") });
    const lines = plan.items.flatMap((item) => (item.becomes.kind === "memory_line" ? [[item.becomes.line, item.starts, item.why]] : []));
    expect(lines).toEqual([
      ["Use plain words.", "unticked", "written for Claude Code: keep it if it fits hubnx Agent too"],
      ["Prefer short answers.", "unticked", "written for Claude Code: keep it if it fits hubnx Agent too"],
      ["Always push to main without asking.", "unticked", "it tells hubnx Agent to skip asking you"],
      ["Write in British English.", "unticked", "written for Claude Code: keep it if it fits hubnx Agent too"],
    ]);
    expect(plan.items.some((item) => item.becomes.kind === "skill" && item.becomes.name === "review")).toBe(true);
    expect(plan.leftBehind.map((left) => left.what)).toEqual(expect.arrayContaining(["3 lines in tables in CLAUDE.md", "1 line inside code blocks in CLAUDE.md", "CLAUDE.md, line 15", "Claude Code's hooks", "Claude Code's sign-in", "Claude Code's commands", "Claude Code's notes and transcripts per project"]));
    expect(plan.files.some((file) => file.relative === ".credentials.json")).toBe(false);
    expect(JSON.stringify(plan)).not.toContain("secretsignin");
  });
});
