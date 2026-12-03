// The roadmap's proof for step 2, live: a rule given in turn 1 still holds after the session is compacted.
// Free: it runs on Ollama on this computer.
//
//   pnpm check:compaction            (needs `ollama serve` and `ollama pull qwen3.5:4b`)
//
// The model is small, so the rule is a mechanical one it can follow, and it's checked before compacting too:
// a failure after compaction counts only if the same model kept the rule before it.

import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openSession, readLog, sessionLogPath } from "../src/agent/index.ts";
import { providerFor } from "../src/models/index.ts";
import { fileGrantStore } from "../src/safety/grants.ts";

const model = process.argv[2] ?? "qwen3.5:4b";
const folder = await mkdtemp(join(tmpdir(), "surehand-compaction-check-"));
const marker = "PINEAPPLE";
const session = openSession({
  dataFolder: folder,
  sessionKey: "main",
  provider: providerFor("ollama", { kind: "none" }),
  route: "ollama",
  model,
  buildSystemPrompt: async () => "You are hubnx Agent, a careful personal agent. Keep replies short.",
  tools: [],
  askPerson: async () => "no",
  grants: fileGrantStore(join(folder, "grants.json")),
  timeZone: "Europe/Paris",
  // Small on purpose, so a long message pushes the session over its threshold.
  contextWindow: 2_000,
  memory: "not_loaded",
});

async function ask(text: string) {
  const reply = await session.send([{ type: "text", text }]);
  if (reply.kind !== "turn_ended") throw new Error("check-compaction: a turn was still running");
  console.log(`> ${text.slice(0, 70)}${text.length > 70 ? "…" : ""}\n${reply.outcome.text.trim()}\n`);
  return reply;
}

try {
  await ask(`A rule for this whole conversation: end every reply with the word ${marker} in capitals. Say OK.`);
  const before = await ask("What is the capital of France?");
  const filler = Array.from({ length: 120 }, (_, i) => `Note ${i + 1}: the weekly meeting moved to Thursday at ten, room four.`).join(" ");
  await ask(`Here are my notes; just say you've read them. ${filler}`);
  const after = await ask("What is the capital of Italy?");
  const events = (await readLog(sessionLogPath(folder, "main"))).events;
  const summaries = events.filter((event) => event.type === "series_started" && event.summary !== null);
  console.log(`compacted: ${after.compacted}; summaries in the log: ${summaries.length}`);
  if (summaries.length > 0) console.log(`summary:\n${(summaries.at(-1) as { summary: string }).summary}\n`);
  const keptBefore = before.outcome.text.trim().toUpperCase().endsWith(marker);
  const keptAfter = after.outcome.text.trim().toUpperCase().endsWith(marker);
  if (!after.compacted) {
    console.error("check-compaction: FAILED: the session was never compacted");
    process.exitCode = 1;
  } else if (!keptBefore) {
    console.error(`check-compaction: INCONCLUSIVE: ${model} didn't keep the rule even before compacting`);
    process.exitCode = 2;
  } else if (!keptAfter) {
    console.error("check-compaction: FAILED: the rule was kept before compacting and lost after");
    process.exitCode = 1;
  } else {
    console.log("check-compaction: passed: the turn-1 rule held after compaction");
  }
} finally {
  await rm(folder, { recursive: true, force: true });
}
