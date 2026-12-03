// What the updates remember between runs (docs/decisions/v1-step6.md › 1), kept as `app/updates.json` in the data
// folder: the version last opened (for What's new once), since when an update has waited (for the menu-bar dot), a
// version the person went back from (never installed again), the security restart made (said in the thread once the
// new version opens), the feed's notes for a downloaded version, and whether a restart began with hubnx Agent in front.
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { isVersion, type ReleaseNote } from "../src/shared/release-notes.ts";

export type UpdateRecord = {
  readonly lastOpened: string | null;
  readonly readySince: { readonly version: string; readonly at: string } | null;
  readonly skipped: string | null;
  readonly securityRestart: { readonly version: string; readonly at: string; readonly told: boolean } | null;
  /** The notes the feed brought for a downloaded version: its What's new on first open, whatever this copy's own notes hold. */
  readonly notesFor: { readonly version: string; readonly notes: readonly ReleaseNote[] } | null;
  /**
   * A restart into another version (an update, or Go back), when it began and whether hubnx Agent was in front: one made
   * from behind (a security fix at night, a check) opens without its window, so it never takes the person's screen
   * (update-rules.ts › opensBehind).
   */
  readonly restart: { readonly version: string; readonly front: boolean; readonly at: string } | null;
};

export const emptyRecord: UpdateRecord = { lastOpened: null, readySince: null, skipped: null, securityRestart: null, notesFor: null, restart: null };

const versionAt = (value: unknown): { version: string; at: string } | null => {
  const given = value as { version?: unknown; at?: unknown } | null;
  return given && isVersion(given.version) && typeof given.at === "string" && !Number.isNaN(Date.parse(given.at)) ? { version: given.version, at: given.at } : null;
};

/** Release notes as kept in the record: only well-formed ones survive a hand-edited file. */
function notesOf(value: unknown): ReleaseNote[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((each) => {
    const note = each as { version?: unknown; lines?: unknown; security?: unknown };
    if (!isVersion(note.version) || !Array.isArray(note.lines) || !note.lines.every((line) => typeof line === "string")) return [];
    return [{ version: note.version, lines: note.lines as string[], ...(note.security === true ? { security: true as const } : {}) }];
  });
}

/** The record in `folder`, or an empty one: an unreadable record only means What's new and the dot start over. */
export async function readUpdateRecord(folder: string): Promise<UpdateRecord> {
  try {
    const saved = JSON.parse(await readFile(path.join(folder, "updates.json"), "utf8")) as Record<string, unknown>;
    const security = versionAt(saved["securityRestart"]);
    const notesFor = saved["notesFor"] as { version?: unknown; notes?: unknown } | null | undefined;
    const restart = saved["restart"] as { version?: unknown; front?: unknown; at?: unknown } | null | undefined;
    return {
      lastOpened: isVersion(saved["lastOpened"]) ? saved["lastOpened"] : null,
      readySince: versionAt(saved["readySince"]),
      skipped: isVersion(saved["skipped"]) ? saved["skipped"] : null,
      securityRestart: security ? { ...security, told: (saved["securityRestart"] as { told?: unknown }).told === true } : null,
      notesFor: notesFor && isVersion(notesFor.version) ? { version: notesFor.version, notes: notesOf(notesFor.notes) } : null,
      restart: restart && isVersion(restart.version) && typeof restart.front === "boolean" && typeof restart.at === "string" ? { version: restart.version, front: restart.front, at: restart.at } : null,
    };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") console.error(`surehand_update_record_unreadable: ${String(error)}`);
    return emptyRecord;
  }
}

// One write after another, each its own temporary file: two writes in one tick (a security update ready in quiet hours)
// had shared one temporary name and left a broken record (step 6's review, A5).
let writing: Promise<void> = Promise.resolve();
let written = 0;

export function writeUpdateRecord(folder: string, record: UpdateRecord): Promise<void> {
  const write = writing.then(async () => {
    await mkdir(folder, { recursive: true, mode: 0o700 });
    const file = path.join(folder, "updates.json");
    const temporary = `${file}.${process.pid}.${++written}.tmp`;
    await writeFile(temporary, `${JSON.stringify(record, null, 2)}\n`, { mode: 0o600 });
    await rename(temporary, file);
  });
  writing = write.catch(() => undefined);
  return write;
}
