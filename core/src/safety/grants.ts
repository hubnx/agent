// The person's standing yeses ("Always send to Ann"), kept as structured data in one file they can read,
// listed in one place, revocable, and lapsing after 90 days unused (docs/port/asks-first.md). Never raw text:
// a saved command can carry a password.

import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { withFileLock } from "./file-lock.ts";
import type { Grant } from "./gate.ts";

const lapseAfterDays = 90;

type StoredGrant = Grant & { readonly createdAt: string; readonly lastUsedAt: string };

export function grantsPath(dataFolder: string): string {
  return join(dataFolder, "grants.json");
}

export type GrantStore = {
  /** The grants in force on this day; lapsed ones are left out (and dropped at the next save). */
  active(now: Date): Promise<readonly Grant[]>;
  add(grant: Grant, now: Date): Promise<void>;
  /** Marks a grant as used, so it doesn't lapse while it's in use. */
  touch(grant: Grant, now: Date): Promise<void>;
  revoke(grant: Grant): Promise<void>;
  list(): Promise<readonly StoredGrant[]>;
};

export function fileGrantStore(path: string): GrantStore {
  async function load(): Promise<StoredGrant[]> {
    try {
      const parsed = JSON.parse(await readFile(path, "utf8")) as unknown;
      if (!Array.isArray(parsed)) throw new Error(`${path} isn't a list of grants`);
      return parsed as StoredGrant[];
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      // A grants file hubnx Agent can't read grants nothing: fail closed, and say so.
      throw new Error(`The standing approvals in ${path} couldn't be read, so none apply: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  async function save(grants: readonly StoredGrant[]): Promise<void> {
    // Written beside under a name of its own, then moved into place: a crash mid-write never leaves a half
    // file, and two writes never share a temporary file.
    const temporary = `${path}.${randomUUID()}.tmp`;
    await writeFile(temporary, `${JSON.stringify(grants, null, 2)}\n`, { mode: 0o600 });
    await rename(temporary, path);
  }
  /**
   * Every change reads, changes and writes the file under one lock, shared with other processes: without it a
   * revoke racing a touch was undone 87 times in 200, and two "always" answers at once lost one (step 3's
   * review, 2026-11-13).
   */
  async function change(update: (grants: StoredGrant[]) => StoredGrant[]): Promise<void> {
    await mkdir(dirname(path), { recursive: true });
    await withFileLock(`${path}.lock`, async () => save(update(await load())));
  }
  const same = (a: Grant, b: Grant) => a.effect === b.effect && a.tool === b.tool && a.recipient === b.recipient;
  const fresh = (grant: StoredGrant, now: Date) => now.getTime() - Date.parse(grant.lastUsedAt) < lapseAfterDays * 86_400_000;

  return {
    async active(now) {
      return (await load()).filter((grant) => fresh(grant, now)).map(({ effect, tool, recipient }) => ({ effect, tool, recipient }));
    },
    add: (grant, now) => change((grants) => [...grants.filter((stored) => fresh(stored, now) && !same(stored, grant)), { ...grant, createdAt: now.toISOString(), lastUsedAt: now.toISOString() }]),
    // Touching a grant revoked meanwhile leaves it revoked: only grants still in the file are marked.
    touch: (grant, now) => change((grants) => grants.filter((stored) => fresh(stored, now)).map((stored) => (same(stored, grant) ? { ...stored, lastUsedAt: now.toISOString() } : stored))),
    revoke: (grant) => change((grants) => grants.filter((stored) => !same(stored, grant))),
    list: load,
  };
}
