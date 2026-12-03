// The local models hubnx Agent itself downloaded (docs/decisions/v1-step6.md › 3): Delete all offers just these.
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { notePulledModel, pulledModels } from "./pulled-models.ts";

let folder: string | null = null;
afterEach(async () => {
  if (folder) await rm(folder, { recursive: true, force: true });
  folder = null;
});

describe("the models hubnx Agent downloaded", () => {
  it("are recorded once each, and none when nothing was", async () => {
    folder = await mkdtemp(join(tmpdir(), "surehand-pulled-"));
    expect(await pulledModels(folder)).toEqual([]);
    await notePulledModel(folder, "qwen3.5:4b");
    await notePulledModel(folder, "qwen3.5:4b");
    expect(await pulledModels(folder)).toEqual(["qwen3.5:4b"]);
  });
});
