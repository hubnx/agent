// The local models hubnx Agent itself downloaded through Ollama (docs/decisions/v1-step6.md › 3): "Delete all of
// hubnx Agent's data" offers exactly these, never a model the person already had. Kept as `pulled-models.json` in the data
// folder, read before that folder is deleted.
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

const fileOf = (dataFolder: string) => join(dataFolder, "pulled-models.json");

export async function pulledModels(dataFolder: string): Promise<readonly string[]> {
  try {
    const saved = JSON.parse(await readFile(fileOf(dataFolder), "utf8")) as unknown;
    return Array.isArray(saved) ? saved.filter((each): each is string => typeof each === "string") : [];
  } catch {
    return [];
  }
}

export async function notePulledModel(dataFolder: string, model: string): Promise<void> {
  const known = await pulledModels(dataFolder);
  if (known.includes(model)) return;
  await mkdir(dataFolder, { recursive: true, mode: 0o700 });
  await writeFile(fileOf(dataFolder), `${JSON.stringify([...known, model])}\n`, { mode: 0o600 });
}
