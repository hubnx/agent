// Step 9d's proof: hubnx Agent's importer on a real OpenClaw install's folder, the artifact of the workflow
// `.github/workflows/openclaw-real-install.yml` (an official release, set up and used on GitHub's runner). Plans an
// import into a throwaway data folder, applies everything with a stand-in keychain, and prints what came over, what
// was left and why, every file read, and which of the planted (fake) keys were found. Nothing is sent anywhere.
//
//   pnpm exec node scripts/check-openclaw-real.ts <the extracted .openclaw folder>
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { applyImport, importsFolder, readTicks, renderPreview, savePlan } from "../core/src/imports/index.ts";
import { findOpenClaw, planOpenClaw, readOpenClawKeys } from "../core/src/imports/openclaw.ts";
import { searchImports } from "../core/src/imports/search.ts";
import { checkFolders } from "../core/src/tools/folders.ts";

const given = process.argv[2];
if (!given) throw new Error("Name the extracted .openclaw folder");
const state = resolve(given);
const scratch = await mkdtemp(join(tmpdir(), "surehand-real-openclaw-"));
try {
  const data = join(scratch, "data");
  const roots = findOpenClaw({}, scratch, state);
  if (typeof roots === "string") throw new Error(roots);
  const plan = await planOpenClaw({ dataFolder: data, roots, timeZone: "America/Los_Angeles", now: new Date(), given: state });
  await savePlan(data, plan);
  const preview = renderPreview(plan, { room: { "USER.md": 4_000, "MEMORY.md": 12_000 }, applyCommand: `surehand import apply ${plan.id}` });
  console.log(preview.replaceAll(state, "~/.openclaw"));

  // Everything ticked, keys kept in a stand-in, so what each one becomes can be seen.
  const ticks = readTicks(preview, plan);
  if ("problem" in ticks) throw new Error(ticks.problem);
  const kept = new Map<string, string>();
  const folders = await checkFolders({ data, tools: join(scratch, "hubnx Agent") });
  const outcomes = await applyImport({
    dataFolder: data,
    folders,
    id: plan.id,
    ticked: new Set(plan.items.map((item) => item.id)),
    readKeys: (locators) => readOpenClawKeys(plan, locators, join(importsFolder(data), ".reading")),
    keepKey: async (key, label, value) => {
      kept.set(label, value);
      return "kept";
    },
    setModel: async () => undefined,
  });
  console.log("\n## Applied, everything ticked\n");
  for (const outcome of outcomes) console.log(`- ${outcome.outcome}: ${outcome.what}${outcome.detail ? ` (${outcome.detail})` : ""}`);
  console.log("\n## Keys kept (the run plants only fake ones, each holding FAKEFAKE)\n");
  for (const [label, value] of kept) console.log(`- ${label}: ${value.includes("FAKEFAKE") ? "the planted fake key, read whole" : "NOT the planted key"}`);
  console.log("\n## A search of what came over\n");
  for (const word of ["vegetarian", "Portland", "hike"]) {
    const found = (await searchImports(data, word)).length;
    console.log(`- "${word}": ${found} ${found === 1 ? "passage" : "passages"}`);
  }
} finally {
  await rm(scratch, { recursive: true, force: true });
}
