// hubnx Agent's own log, for "Send the log" (docs/decisions/v1-step8.md › 2): what the main process and the core print,
// with its time, kept in the data folder's app/logs/: the newest megabyte and the one before. It never leaves the
// computer by itself; sent only when the person presses Send, redacted first (log-redaction.ts), and crash reports
// only as their dates (they stay on the computer: Decided 3).
import { appendFileSync, existsSync, mkdirSync, readdirSync, renameSync, statSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";

const largestBytes = 1_000_000;

export function appLog(folder: string) {
  const current = path.join(folder, "surehand.log");
  const previous = path.join(folder, "surehand.1.log");
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  return {
    write(text: string): void {
      try {
        if (existsSync(current) && statSync(current).size > largestBytes) renameSync(current, previous);
        const stamp = new Date().toISOString();
        appendFileSync(current, text.replace(/\n$/, "").split("\n").map((line) => `${stamp} ${line}`).join("\n") + "\n", { mode: 0o600 });
      } catch {
        // A log that can't be written mustn't stop hubnx Agent; what it would have said still reached the console.
      }
    },
    /** The log's end, at most `limit` characters, oldest first. */
    async tail(limit: number): Promise<string> {
      const text = [await readFile(previous, "utf8").catch(() => ""), await readFile(current, "utf8").catch(() => "")].join("");
      return text.length > limit ? text.slice(text.indexOf("\n", text.length - limit) + 1) : text;
    },
  };
}

export type AppLog = ReturnType<typeof appLog>;

/**
 * Whole lines from a stream that arrives in chunks: a line split across two chunks is passed on once, whole, so it's
 * stamped once and a secret in it is never redacted in halves (step 8's review, privacy: the core's output). A line
 * longer than 64 KB is passed on as it is.
 */
export function wholeLines(emit: (lines: string) => void): { add(chunk: string): void; flush(): void } {
  let pending = "";
  return {
    add(chunk) {
      pending += chunk;
      const end = pending.lastIndexOf("\n");
      if (end >= 0) {
        emit(pending.slice(0, end + 1));
        pending = pending.slice(end + 1);
      }
      if (pending.length > 65_536) this.flush();
    },
    flush() {
      if (pending !== "") emit(pending);
      pending = "";
    },
  };
}

/** Copies what the main process prints into the log too: its own events (surehand_…) and errors. */
export function logConsole(log: AppLog): void {
  for (const method of ["log", "warn", "error"] as const) {
    const original = console[method].bind(console);
    console[method] = (...parts: unknown[]) => {
      original(...parts);
      log.write(parts.map(shown).join(" "));
    };
  }
}

/** A part of a console line as text; an object JSON can't write (a loop, a BigInt) mustn't throw into its caller. */
function shown(part: unknown): string {
  if (part instanceof Error) return part.stack ?? part.message;
  if (typeof part === "string") return part;
  try {
    return JSON.stringify(part) ?? String(part);
  } catch {
    return String(part);
  }
}

/** The crash reports Electron kept on this computer, as dates only. */
export function crashDates(folder: string): string[] {
  try {
    return readdirSync(path.join(folder, "completed")).filter((name) => name.endsWith(".dmp")).map((name) => statSync(path.join(folder, "completed", name)).mtime.toISOString()).sort();
  } catch {
    return [];
  }
}
