// Each start's sandbox in the Log's Details (v1-step7.md › Decided 7, 8): what commands may read beyond hubnx Agent's
// folder, or why they're off, checkable after the fact.
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { logRows, sandboxStartRow } from "./log.ts";
import { readSandboxStarts, recordSandboxStart } from "./sandbox-starts.ts";

let folder: string | null = null;
afterEach(async () => {
  if (folder) await rm(folder, { recursive: true, force: true });
  folder = null;
});

describe("each start's sandbox, in the Log", () => {
  it("lists the folders commands may read, each under Details, and says when commands are off", () => {
    const given = sandboxStartRow({ at: "2026-11-18T14:00:00.000Z", ready: true, readOnly: ["C:\\Program Files\\nodejs", "C:\\Users\\Sam\\scoop\\shims"] }, "UTC");
    expect(given).toMatchObject({ mark: "done", text: "hubnx Agent started; commands can read, not change, 2 folders of programs on your PATH" });
    expect(given?.details.map((item) => item.text)).toEqual(["Commands can read, not change: C:\\Program Files\\nodejs", "Commands can read, not change: C:\\Users\\Sam\\scoop\\shims"]);
    expect(sandboxStartRow({ at: "2026-11-18T14:00:00.000Z", ready: false, reason: "commands don't run on Windows Server; everything else works" }, "UTC")).toMatchObject({ mark: "not_done", text: "hubnx Agent started; commands are off: commands don't run on Windows Server; everything else works" });
  });

  it("says nothing for a start with nothing to tell (a Mac's)", () => {
    expect(sandboxStartRow({ at: "2026-11-18T14:00:00.000Z", ready: true, readOnly: [] }, "UTC")).toBeNull();
  });

  it("skips a line of another shape, so it never breaks the Log, and merges the rest into the day's rows (step 7's review, K10)", async () => {
    folder = await mkdtemp(join(tmpdir(), "surehand-starts-"));
    const lines = [{ at: "2026-11-18T14:00:00.000Z", ready: true }, { at: "not a time", ready: false, reason: "x" }, { at: "2026-11-18T15:00:00.000Z", ready: true, readOnly: ["C:\\Program Files\\nodejs"] }, { at: "2026-11-18T16:00:00.000Z", ready: false, reason: "commands don't run on Windows Server; everything else works" }];
    await writeFile(join(folder, "sandbox-starts.jsonl"), `${lines.map((line) => JSON.stringify(line)).join("\n")}\nnot json\n`);
    expect(await readSandboxStarts(folder)).toHaveLength(2);
    const rows = await logRows({ dataFolder: folder, timeZone: "UTC", day: "2026-11-18", tools: [], turnUnderWay: null, schedule: async () => null, waitingCalls: new Set(), scheduleRecords: async () => [] });
    expect(rows.map((row) => row.text)).toEqual(["hubnx Agent started; commands are off: commands don't run on Windows Server; everything else works", "hubnx Agent started; commands can read, not change, 1 folder of programs on your PATH"]);
  });

  it("keeps every start, then only the last 200 once there are twice as many", async () => {
    folder = await mkdtemp(join(tmpdir(), "surehand-starts-"));
    for (let start = 0; start < 401; start++) await recordSandboxStart(folder, { at: new Date(Date.UTC(2026, 10, 18, 0, 0, start)).toISOString(), ready: true, readOnly: [] });
    const kept = await readSandboxStarts(folder);
    expect(kept).toHaveLength(200);
    expect(kept.at(-1)?.at).toBe("2026-11-18T00:06:40.000Z");
    expect((await readFile(join(folder, "sandbox-starts.jsonl"), "utf8")).endsWith("\n")).toBe(true);
    // 401 starts, each read back once: under a second alone, but over 20 s in the whole suite's throttled disk access
    // (vitest.config.ts) on a busy machine. A start is recorded once a launch, so the time is the test's, not a person's.
  }, 90_000);
});
