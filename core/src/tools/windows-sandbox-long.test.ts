// Step 7's long run (docs/decisions/v1-step7.md › Built in order, 4): 2,000 commands through `sandbox.ts` on Windows,
// measuring the time each takes and how Windows' kernel memory (its non-paged pool, where MXC's containers leak until
// a restart: mxc#1486) grows per command. The numbers decide whether the "restart Windows" notice can come a day early
// and whether the first wait ever needs words. Run only when asked (SUREHAND_LONG_RUN=1, windows-sandbox.yml's
// `long_run`), on Windows.
import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const commands = 2_000;

/** Windows' non-paged pool, in bytes, from its own counter. */
function nonPagedPool(): number {
  const said = execFileSync("typeperf", ["\\Memory\\Pool Nonpaged Bytes", "-sc", "1"], { encoding: "utf8" });
  const value = said.split(/\r?\n/).find((line) => /^"\d/.test(line))?.split(",")[1]?.replaceAll('"', "");
  return Number(value);
}

describe.runIf(process.platform === "win32" && process.env["SUREHAND_LONG_RUN"] === "1")("2,000 commands in Windows' sandbox", () => {
  it("measures the time per command and the kernel memory each leaves", async () => {
    const api = await import("./sandbox.ts");
    const { checkFolders } = await import("./folders.ts");
    const run = Math.random().toString(36).slice(2, 8);
    const tools = join(homedir(), `hubnx Agent long ${run}`);
    const data = join(process.env["APPDATA"]!, `hubnx Agent long ${run}`);
    mkdirSync(tools, { recursive: true });
    mkdirSync(data, { recursive: true });
    try {
      const sandbox = await api.startSandbox(await checkFolders({ data, tools }));
      if (sandbox.kind !== "ready") throw new Error(sandbox.reason);
      const signal = new AbortController().signal;
      const times: number[] = [];
      const pool: { readonly after: number; readonly bytes: number }[] = [{ after: 0, bytes: nonPagedPool() }];
      let failed = 0;
      for (let done = 1; done <= commands; done++) {
        const started = performance.now();
        const result = await api.runSandboxed(sandbox, "echo x", { timeoutMs: 30_000, signal });
        times.push(performance.now() - started);
        if (result.exitCode !== 0) {
          failed++;
          if (failed <= 3) console.log(`command ${done} failed: ${result.output.slice(0, 200)}`);
        }
        if (done % 250 === 0) pool.push({ after: done, bytes: nonPagedPool() });
      }
      const sorted = [...times].sort((a, b) => a - b);
      const at = (share: number) => Math.round(sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * share))]!);
      const grown = pool.at(-1)!.bytes - pool[0]!.bytes;
      console.log(`surehand_long_run commands=${commands} failed=${failed} median_ms=${at(0.5)} p95_ms=${at(0.95)} max_ms=${Math.round(sorted.at(-1)!)} first_ms=${Math.round(times[0]!)}`);
      console.log(`surehand_long_run pool_start=${pool[0]!.bytes} pool_end=${pool.at(-1)!.bytes} grown_bytes=${grown} per_command_bytes=${Math.round(grown / commands)}`);
      console.log(`surehand_long_run pool_by_250=${pool.map((each) => `${each.after}:${each.bytes}`).join(" ")}`);
      await api.stopSandbox();
      expect(failed).toBe(0);
    } finally {
      rmSync(tools, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
      rmSync(data, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
    }
  }, 3_600_000);
});
