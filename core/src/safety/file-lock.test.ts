import { execFile, spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { withFileLock } from "./file-lock.ts";

let folder: string;
beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), "surehand-lock-"));
});
afterEach(async () => {
  await rm(folder, { recursive: true, force: true });
});

const node = process.execPath;
const lockModule = new URL("./file-lock.ts", import.meta.url).pathname;

/** Runs several holders at once in this process and returns the most that were ever inside together. */
async function mostInside(lock: string, holders: number, workMs: number): Promise<number> {
  let inside = 0;
  let most = 0;
  await Promise.all(
    Array.from({ length: holders }, () =>
      withFileLock(lock, async () => {
        most = Math.max(most, ++inside);
        await new Promise((resolve) => setTimeout(resolve, workMs));
        inside--;
      }, { waitMs: 10_000 }),
    ),
  );
  return most;
}

describe("withFileLock", () => {
  it("runs one holder at a time in one process", async () => {
    expect(await mostInside(join(folder, "refresh.lock"), 4, 20)).toBe(1);
  });

  // In order is the proof: waiters polling the system would get in in any order. The time bound is loose,
  // since the suite runs at background priority beside heavier tests.
  it("lets waiters in one process take turns in the order they came, without polling", async () => {
    const lock = join(folder, "queue.lock");
    const order: number[] = [];
    const started = performance.now();
    await Promise.all(Array.from({ length: 50 }, (_, index) => withFileLock(lock, async () => void order.push(index))));
    expect(order).toEqual(Array.from({ length: 50 }, (_, index) => index));
    expect(performance.now() - started).toBeLessThan(15_000);
    // Room past its own 15 s bound, so that bound is what's checked, not Vitest's 5 s (the full suite, under load).
  }, 20_000);

  it("gives up on a holder in its own process that holds too long, and the queue still moves on", async () => {
    const lock = join(folder, "queue.lock");
    let finish = () => undefined as void;
    const slow = withFileLock(lock, () => new Promise<void>((resolve) => (finish = resolve)));
    await expect(withFileLock(lock, async () => "late", { waitMs: 50 })).rejects.toThrow("waited 50 ms");
    const next = withFileLock(lock, async () => "next");
    finish();
    await slow;
    expect(await next).toBe("next");
  });

  it("keeps the lock for a holder however slow it is", async () => {
    expect(await mostInside(join(folder, "refresh.lock"), 3, 200)).toBe(1);
  });

  it("is released the instant its holder dies, with nothing left to take over (the third review)", async () => {
    const lock = join(folder, "refresh.lock");
    // A separate process takes the lock, says so, then waits forever; it's killed while holding it.
    const holder = spawn(node, ["--input-type=module", "-e", `import { withFileLock } from ${JSON.stringify(lockModule)}; await withFileLock(${JSON.stringify(lock)}, async () => { console.log("holding"); setInterval(() => {}, 1000); await new Promise(() => {}); });`]);
    await new Promise<void>((resolve) => holder.stdout.on("data", (data: Buffer) => data.toString().includes("holding") && resolve()));
    await expect(withFileLock(lock, async () => "too early", { waitMs: 200 })).rejects.toThrow("which something else in hubnx Agent was using");
    holder.kill("SIGKILL");
    await new Promise((resolve) => holder.on("exit", resolve));
    expect(await withFileLock(lock, async () => "ran", { waitMs: 2_000 })).toBe("ran");
  });

  it("lets one process in at a time across real processes", async () => {
    const lock = join(folder, "refresh.lock");
    const log = join(folder, "inside.log");
    const worker = `import { appendFileSync } from "node:fs"; import { withFileLock } from ${JSON.stringify(lockModule)}; await withFileLock(${JSON.stringify(lock)}, async () => { appendFileSync(${JSON.stringify(log)}, "in\\n"); await new Promise((r) => setTimeout(r, 30)); appendFileSync(${JSON.stringify(log)}, "out\\n"); }, { waitMs: 20000 });`;
    await Promise.all(Array.from({ length: 4 }, () => new Promise((resolve, reject) => execFile(node, ["--input-type=module", "-e", worker], (error) => (error ? reject(error) : resolve(undefined))))));
    const { readFile } = await import("node:fs/promises");
    const lines = (await readFile(log, "utf8")).trim().split("\n");
    // Strictly alternating: nobody went in while another was inside.
    expect(lines).toEqual(Array.from({ length: 8 }, (_, i) => (i % 2 === 0 ? "in" : "out")));
  }, 30_000);

  it("ignores a lock file left by the earlier kind of lock, never deleting it", async () => {
    const lock = join(folder, "refresh.lock");
    await writeFile(lock, "12345 old-token\n");
    expect(await withFileLock(lock, async () => "ran")).toBe("ran");
  });
});
