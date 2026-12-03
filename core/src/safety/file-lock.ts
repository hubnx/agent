// A lock across processes on one computer, for work two of them must never do at once: refreshing a ChatGPT
// sign-in (two refreshes sign the person out), the spending ledger's check-and-reserve, changing the standing
// yeses or a memory line.
//
// The lock is held by the operating system, not by a file's contents: a write transaction on a tiny SQLite
// database (Node's built-in `node:sqlite`, no package), whose lock the system releases the instant its holder
// dies. Three reviews (2026-11-13) broke every lock built from lock files: a slow holder taken for abandoned,
// two waiters taking over one dead holder, a dead waiter's half-written claim letting two in or spinning every
// waiter. With a lock the system releases, there's no takeover to get wrong: a dead holder's lock is simply
// gone, and a live holder, however slow, asleep or stopped, keeps it.

import { DatabaseSync } from "node:sqlite";

// Within one process, waiters for a lock queue in order and only the first asks the system for it: polling
// the system with growing pauses made a dozen waiters in one window take seconds (the memory test, under load).
// The tail of each lock's queue in this process; a lock with no entry is free here.
const queues = new Map<string, Promise<void>>();

export async function withFileLock<T>(path: string, work: () => Promise<T>, options: { readonly waitMs?: number } = {}): Promise<T> {
  const waitMs = options.waitMs ?? 30_000;
  const started = Date.now();
  // Said for what it is: something else in hubnx Agent (this window or another) was using it all that time.
  const tooLong = () => new Error(`hubnx Agent waited ${waitMs < 1_000 ? `${waitMs} ms` : `${Math.round(waitMs / 1000)} s`} for ${path}, which something else in hubnx Agent was using, and gave up`);
  const { ahead, leave } = joinQueue(path);
  try {
    if (!(await settlesWithin(ahead, waitMs))) throw tooLong();
    const database = openLockDatabase(path);
    try {
      for (let delay = 10; !take(database); delay = Math.min(delay * 2, 500)) {
        if (Date.now() - started > waitMs) throw tooLong();
        await new Promise((resolve) => setTimeout(resolve, delay));
      }
      return await holding(database, work);
    } finally {
      database.close();
    }
  } finally {
    leave();
  }
}

/**
 * Runs `work` holding the lock, or says at once that someone else holds it: for work that's simply skipped
 * when it's already under way elsewhere (a schedule's run).
 */
export async function tryFileLock<T>(path: string, work: () => Promise<T>): Promise<{ readonly held: true; readonly value: T } | { readonly held: false }> {
  if (queues.has(path)) return { held: false };
  const { leave } = joinQueue(path);
  try {
    const database = openLockDatabase(path);
    try {
      if (!take(database)) return { held: false };
      return { held: true, value: await holding(database, work) };
    } finally {
      database.close();
    }
  } finally {
    leave();
  }
}

/** A place in this process's queue for the lock: what's ahead, and how to leave (always called). */
function joinQueue(path: string): { readonly ahead: Promise<void>; leave(): void } {
  const ahead = queues.get(path) ?? Promise.resolve();
  let leave!: () => void;
  const mine = new Promise<void>((resolve) => (leave = resolve));
  // Whoever comes next waits for those ahead of this one too, even if this one gives up waiting.
  const tail = ahead.then(() => mine);
  queues.set(path, tail);
  return {
    ahead,
    leave() {
      leave();
      if (queues.get(path) === tail) queues.delete(path);
    },
  };
}

async function settlesWithin(promise: Promise<void>, ms: number): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<boolean>((resolve) => (timer = setTimeout(() => resolve(false), ms)));
  try {
    return await Promise.race([promise.then(() => true), late]);
  } finally {
    clearTimeout(timer);
  }
}

/** Takes the database's write lock, or returns false at once (busy_timeout 0), so a wait never blocks this process's other work. */
function take(database: DatabaseSync): boolean {
  try {
    database.exec("BEGIN IMMEDIATE");
    return true;
  } catch (error) {
    if (busy(error)) return false;
    throw error;
  }
}

async function holding<T>(database: DatabaseSync, work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } finally {
    // Nothing was written: the transaction exists only to hold the lock.
    database.exec("ROLLBACK");
  }
}

function openLockDatabase(path: string): DatabaseSync {
  // A name of its own, so a lock file left by the earlier kind of lock is never opened, and never deleted:
  // deleting a lock file while someone holds it would let the next opener lock a different file.
  const database = new DatabaseSync(`${path}.db`);
  try {
    database.exec("PRAGMA busy_timeout = 0");
    return database;
  } catch (error) {
    database.close();
    throw error;
  }
}

function busy(error: unknown): boolean {
  return (error as { errcode?: number }).errcode === 5 || /database is locked|SQLITE_BUSY/i.test(String(error));
}
