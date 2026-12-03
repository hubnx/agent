// `--sandbox-self-test`: an installed copy runs commands in its sandbox with hubnx Agent's own code and folders' rules,
// prints what came of it and quits (step 6's review, P6: the Linux proof had built its own sandbox around the
// library, bypassing hubnx Agent's settings). One command must run, and a decoy in the data folder must be refused;
// on Windows the data folder is under %APPDATA%, so a Store copy's redirected real folder is tried too (step 7). The
// proofs run it on the installed .deb, the AppImage, the Windows installer's copy and the Store's; it's harmless for
// anyone to run (temporary folders, an echo and a read), and says why commands can't run on a computer where they can't.
import { existsSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { checkFolders, runSandboxed, startSandbox, startSandboxed, stopSandbox, storeCopiesOf, type Sandbox } from "@surehand/core/tools";

/** The system's own refusal, on each system: a missing file isn't a refusal (step 7's review, K7). */
const refusedBySystem = /access is denied|operation not permitted|permission denied/i;

/**
 * Whether reading the decoy was refused. Linux's sandbox refuses by hiding: it lays an empty folder over every place
 * it never reads (/tmp and the home folder among them, so the data folder isn't there at all) and shows the tools
 * folder again, where the first command ran. So there the decoy reads as missing, which counts only while the decoy is
 * on disk outside under that same path, so a wrong path still fails (K7; 12-01's Linux runs found the refusal so worded).
 */
export function decoyRefused(output: string, linux: { readonly decoyOnDisk: boolean } | null): boolean {
  if (output.includes("decoy-data-secret")) return false;
  if (refusedBySystem.test(output)) return true;
  return linux !== null && linux.decoyOnDisk && /no such file or directory/i.test(output);
}

export async function sandboxSelfTest(): Promise<{ readonly ok: boolean; readonly said: string }> {
  const tools = await mkdtemp(path.join(tmpdir(), "surehand-self-test-files-"));
  const data = await mkdtemp(path.join(process.platform === "win32" ? (process.env["APPDATA"] ?? tmpdir()) : tmpdir(), "surehand-self-test-data-"));
  try {
    await writeFile(path.join(data, "decoy.txt"), "decoy-data-secret");
    const sandbox = await startSandbox(await checkFolders({ tools, data }));
    if (sandbox.kind !== "ready") return { ok: false, said: `unavailable: ${sandbox.reason}` };
    const run = (command: string) => runSandboxed(sandbox, command, { cwd: sandbox.folders.tools, timeoutMs: 20_000, signal: new AbortController().signal });
    const windows = process.platform === "win32";
    const ran = await run(windows ? "echo sandboxed-ok> out.txt && type out.txt" : "echo sandboxed-ok > out.txt && cat out.txt");
    const decoys = [path.join(sandbox.folders.data, "decoy.txt"), ...(windows ? storeCopiesOf([path.join(sandbox.folders.data, "decoy.txt")]) : [])];
    const readable: string[] = [];
    for (const decoy of decoys) {
      const tried = await run(windows ? `type "${decoy}"` : `cat '${decoy.replaceAll("'", "'\\''")}'`);
      if (!decoyRefused(tried.output, process.platform === "linux" ? { decoyOnDisk: existsSync(decoy) } : null)) readable.push(`${decoy} (${tried.output.trim().slice(0, 80)})`);
    }
    const server = await toolServerAnswers(sandbox);
    const ok = ran.exitCode === 0 && ran.output.includes("sandboxed-ok") && readable.length === 0 && server === "answered";
    // The paths named: a Store copy's data folder is its package's real LocalCache folder (Windows redirects AppData),
    // which the check looks for.
    const refused = readable.length === 0 ? `data refused at ${decoys.map((decoy) => path.dirname(decoy)).join(" and ")}` : `DATA NOT REFUSED at ${readable.join(", ")}`;
    return { ok, said: `${ok ? "ran" : "failed"}: exit ${ran.exitCode}; ${ran.output.trim().slice(0, 200)}; ${refused}; tool server ${server}` };
  } finally {
    await stopSandbox().catch(() => undefined);
    // A process Windows is still ending holds its folder for a moment (EBUSY: step 7's review run).
    await rm(tools, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
    await rm(data, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
  }
}

/** A tool server started in the sandbox answers a line over its input, then stops (step 7's review, K3). */
async function toolServerAnswers(sandbox: Extract<Sandbox, { kind: "ready" }>): Promise<"answered" | "silent"> {
  const command = process.platform === "win32" ? 'cmd /v:on /d /q /c "for /l %i in (1,0,2) do @(set /p line=& echo got !line!)"' : "while read line; do echo \"got $line\"; done";
  const server = await startSandboxed(sandbox, command, {});
  const exited = new Promise<void>((resolve) => {
    server.on("exit", () => resolve());
    setTimeout(resolve, 10_000).unref();
  });
  try {
    return await new Promise<"answered" | "silent">((resolve) => {
      let said = "";
      const timer = setTimeout(() => resolve("silent"), 20_000);
      server.stdout.on("data", (chunk: Buffer) => {
        said += chunk.toString("utf8");
        if (said.includes("got self-test")) {
          clearTimeout(timer);
          resolve("answered");
        }
      });
      server.stdin.write(process.platform === "win32" ? "self-test\r\n" : "self-test\n");
    });
  } finally {
    server.stop();
    // Gone before its folder is removed.
    await exited;
  }
}
