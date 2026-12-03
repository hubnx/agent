// hubnx Agent's own log (app-log.ts): step 8's fresh review, privacy, the core's output and the console's.
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { appLog, logConsole, wholeLines } from "./app-log.ts";

describe("step 8's review: the log", () => {
  it("privacy, the core's output: a line split across chunks is passed on once, whole, so a key is never redacted in halves", () => {
    const emitted: string[] = [];
    const lines = wholeLines((text) => emitted.push(text));
    lines.add("surehand_model_failed: a call with sk-proj-abcd");
    lines.add("efghij1234567890 failed\nsurehand_next: ");
    lines.add("ok\n");
    lines.add("tail without an end");
    lines.flush();
    expect(emitted).toEqual(["surehand_model_failed: a call with sk-proj-abcdefghij1234567890 failed\n", "surehand_next: ok\n", "tail without an end"]);
  });

  it("privacy, the console: an object JSON can't write (a loop, a BigInt) is logged as text, never thrown at its caller", async () => {
    const folder = await mkdtemp(path.join(tmpdir(), "surehand-log-"));
    const originals = { log: console.log, warn: console.warn, error: console.error };
    try {
      logConsole(appLog(folder));
      const loop: Record<string, unknown> = {};
      loop["self"] = loop;
      console.log = ((..._: unknown[]) => undefined) as typeof console.log;
      expect(() => console.error("surehand_odd:", loop, 10n)).not.toThrow();
      expect(await readFile(path.join(folder, "surehand.log"), "utf8")).toContain("surehand_odd: [object Object] 10");
    } finally {
      Object.assign(console, originals);
      await rm(folder, { recursive: true, force: true });
    }
  });
});
