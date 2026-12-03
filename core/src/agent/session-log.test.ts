import { appendFile, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { appendEvent, readLog, sessionLogPath, type LogEvent } from "./session-log.ts";

let folder: string;
beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), "surehand-log-"));
});
afterEach(async () => {
  await rm(folder, { recursive: true, force: true });
});

const started: LogEvent = { type: "series_started", at: "2026-11-13T09:00:00.000Z", route: "ollama", model: "qwen2.5:3b", systemPrompt: "You are hubnx Agent.", tools: [], summary: null, quotes: [], outsideContentRead: null, memoryVersions: null };
const said: LogEvent = { type: "user_message", at: "2026-11-13T09:00:01.000Z", content: [{ type: "text", text: "Hello" }] };

describe("the session log", () => {
  it("appends events one per line, readable back exactly, in a file only its owner can read", async () => {
    const path = sessionLogPath(folder, "main");
    await appendEvent(path, started);
    await appendEvent(path, said);
    expect(await readLog(path)).toEqual({ events: [started, said], unreadableLastLine: null });
    expect((await readFile(path, "utf8")).split("\n")).toHaveLength(3);
    expect((await stat(path)).mode & 0o777).toBe(0o600);
  });

  it("reads a session that doesn't exist yet as empty", async () => {
    expect(await readLog(sessionLogPath(folder, "new"))).toEqual({ events: [], unreadableLastLine: null });
  });

  it("sets aside a last line cut short by a crash, and says so", async () => {
    const path = sessionLogPath(folder, "main");
    await appendEvent(path, started);
    await appendFile(path, '{"type":"user_mess');
    expect(await readLog(path)).toEqual({ events: [started], unreadableLastLine: '{"type":"user_mess' });
  });

  it("refuses a log whose earlier lines were changed outside hubnx Agent", async () => {
    const path = sessionLogPath(folder, "main");
    await appendEvent(path, started);
    await writeFile(path, "not json\n");
    await expect(readLog(path)).rejects.toThrow("line 1 isn't readable");
  });

  it("gives every session key its own file, escaping what a file name can't hold", () => {
    expect(sessionLogPath(folder, "group:telegram:-100123")).toBe(join(folder, "sessions", "group%3atelegram%3a-100123.jsonl"));
    expect(sessionLogPath(folder, "a/b")).not.toBe(sessionLogPath(folder, "a%2fb"));
  });
});
