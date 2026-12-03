// Each start's sandbox, for the Log's Details (v1-step7.md › Decided 7, 8): the folders commands were given
// read-only beyond hubnx Agent's own (on Windows, the folders of programs on the person's PATH), or why commands are off,
// so what the sandbox may read is checkable after the fact. One line per start in `sandbox-starts.jsonl`, the last
// `keptStarts` kept.
import { appendFile, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

export type SandboxStart = { readonly at: string; readonly ready: true; readonly readOnly: readonly string[] } | { readonly at: string; readonly ready: false; readonly reason: string };

const keptStarts = 200;
const fileOf = (dataFolder: string) => join(dataFolder, "sandbox-starts.jsonl");

export async function recordSandboxStart(dataFolder: string, start: SandboxStart): Promise<void> {
  await appendFile(fileOf(dataFolder), `${JSON.stringify(start)}\n`, { mode: 0o600 });
  const lines = (await readFile(fileOf(dataFolder), "utf8")).split("\n").filter((line) => line !== "");
  if (lines.length > keptStarts * 2) await writeFile(fileOf(dataFolder), `${lines.slice(-keptStarts).join("\n")}\n`, { mode: 0o600 });
}

/** Every start kept, oldest first; a line that can't be read is skipped. */
export async function readSandboxStarts(dataFolder: string): Promise<readonly SandboxStart[]> {
  const text = await readFile(fileOf(dataFolder), "utf8").catch(() => "");
  return text.split("\n").flatMap((line): SandboxStart[] => {
    try {
      const start = JSON.parse(line) as Record<string, unknown>;
      // Only a line of the shape this version reads: one from another version is skipped, never breaks the Log
      // (step 7's review, K10).
      if (typeof start["at"] !== "string" || Number.isNaN(Date.parse(start["at"]))) return [];
      if (start["ready"] === true && Array.isArray(start["readOnly"]) && start["readOnly"].every((folder) => typeof folder === "string")) return [{ at: start["at"], ready: true, readOnly: start["readOnly"] as string[] }];
      if (start["ready"] === false && typeof start["reason"] === "string") return [{ at: start["at"], ready: false, reason: start["reason"] }];
      return [];
    } catch {
      return [];
    }
  });
}
