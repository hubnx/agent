// A Hermes Agent install for tests, laid out as OpenClaw's own Hermes importer reads it (hermes.ts says where from):
// the root names an active profile, whose folder holds the persona, memory split by "§", a skill by category, a key,
// the settings and Hermes's own workings. Made up throughout.

import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

export const hermesKeys = { openai: "sk-proj-hermesfixture22222222222222222222" } as const;

/** Writes the install into `root` (as `~/.hermes`); returns the active profile's folder. */
export async function hermesFixture(root: string): Promise<string> {
  const profile = join(root, "profiles", "work");
  await mkdir(join(profile, "memories"), { recursive: true });
  await mkdir(join(profile, "skills", "research", "arxiv", "scripts"), { recursive: true });
  await mkdir(join(profile, "cron"), { recursive: true });
  await mkdir(join(profile, "sessions"), { recursive: true });
  await mkdir(join(profile, "logs"), { recursive: true });
  await writeFile(join(root, "active_profile"), "work\n");
  await writeFile(join(profile, "SOUL.md"), "You are Hermes for work: precise and calm.\n");
  await writeFile(join(profile, "AGENTS.md"), "Read SOUL.md first.\n");
  await writeFile(join(profile, "memories", "MEMORY.md"), "Works at a design studio in Porto.\n§\nThe studio's\nbig client is a bakery chain.\n§\nShips the bakery site in March.\n");
  await writeFile(join(profile, "memories", "USER.md"), "Prefers bullet points.\n§\nAlways send the weekly report to the client.\n");
  await writeFile(join(profile, "skills", "research", "arxiv", "SKILL.md"), "---\nname: arxiv\ndescription: Finds papers on arXiv.\n---\nSearch arXiv.\n");
  await writeFile(join(profile, "skills", "research", "arxiv", "scripts", "search.sh"), "echo search\n");
  await writeFile(join(profile, ".env"), `OPENAI_API_KEY=${hermesKeys.openai}\n`);
  await writeFile(join(profile, "config.yaml"), ["model:", "  default: anthropic/claude-sonnet-4-5", "mcp_servers:", "  github:", "    command: npx", "    args: [-y, github-mcp, --token, ghp_hermesfixturetoken000000000000000]", ""].join("\n"));
  await writeFile(join(profile, "auth.json"), JSON.stringify({ providers: { "openai-codex": { access: "oauth-access" } } }));
  await writeFile(join(profile, "cron", "jobs.json"), JSON.stringify({ jobs: [{ id: "j1", prompt: "Morning summary" }] }));
  await writeFile(join(profile, "sessions", "s1.json"), "{}");
  await writeFile(join(profile, "state.db"), "not really a database");
  await writeFile(join(profile, "logs", "run.log"), "log");
  return profile;
}
