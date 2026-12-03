// The opt-in daily count (docs/decisions/v1-step8.md › Decided 4): once a day, only when the person chose it, one
// request with a random number that isn't linked to them, the version and the kind of computer, counted from the
// site's access log into week-two use, the launch's health measure. Nothing else is sent; the number is made when the
// count is turned on and deleted when it's turned off, so turning it on again starts a new one. A check never sends
// to the real address: it's given a stand-in (SUREHAND_COUNT_FOR_THIS_RUN) or sends nothing.
import { randomBytes } from "node:crypto";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";

const realAddress = "https://agent.hubnx.com/c";
/** Sent at most once in this long, checked every hour while hubnx Agent runs. */
const everyMs = 20 * 3_600_000;

export type CountSystem = "mac" | "windows" | "linux";

export function countSystem(platform: NodeJS.Platform): CountSystem {
  return platform === "darwin" ? "mac" : platform === "win32" ? "windows" : "linux";
}

/** The one request: the number, the version and the computer's kind, as its query. */
export function countAddress(base: string, given: { readonly id: string; readonly version: string; readonly system: CountSystem }): string {
  const address = new URL(base);
  address.search = new URLSearchParams({ i: given.id, v: given.version, s: given.system }).toString();
  return address.toString();
}

/** Whether a day's count is due: never sent, or last sent long enough ago (a clock set back counts as due). */
export function countDue(lastSent: string | null, now: Date): boolean {
  if (lastSent === null) return true;
  const sent = Date.parse(lastSent);
  return Number.isNaN(sent) || now.getTime() - sent >= everyMs || sent > now.getTime();
}

/**
 * Starts the count's hourly look. `address` is null for a check without a stand-in, which sends nothing; `on` is read
 * at each look, so turning it off stops the next send.
 */
export function startDailyCount(given: { readonly folder: string; readonly address: string | null; readonly version: string; readonly system: CountSystem; readonly on: () => boolean }): { readonly stop: () => void; readonly forget: () => Promise<void>; readonly lookNow: () => Promise<void> } {
  const idFile = path.join(given.folder, "count-id");
  const sentFile = path.join(given.folder, "count-sent");
  // Turning it off mid-look ends that look: nothing sent after "off", no number left behind, and the next "Yes, count
  // me" starts a new number and sends at once (step 8's review, privacy: the count turned off during a check).
  let generation = 0;
  let sending = false;
  let lookAgain = false;
  const forgetFiles = async () => {
    await rm(idFile, { force: true });
    await rm(sentFile, { force: true });
  };
  const look = async (): Promise<void> => {
    if (sending) {
      lookAgain = true;
      return;
    }
    if (!given.on() || given.address === null) return;
    sending = true;
    const started = generation;
    const stillOn = () => started === generation && given.on();
    try {
      const lastSent = await readFile(sentFile, "utf8").then((text) => text.trim(), () => null);
      if (!countDue(lastSent, new Date()) || !stillOn()) return;
      await mkdir(given.folder, { recursive: true, mode: 0o700 });
      const id = await readFile(idFile, "utf8").then((text) => text.trim(), async () => {
        const made = randomBytes(16).toString("hex");
        await writeFile(idFile, `${made}\n`, { mode: 0o600 });
        return made;
      });
      if (!stillOn()) return void (await forgetFiles());
      const answer = await fetch(countAddress(given.address, { id, version: given.version, system: given.system }), { method: "GET", credentials: "omit", cache: "no-store", signal: AbortSignal.timeout(15_000) });
      if (!answer.ok) throw new Error(`HTTP ${answer.status}`);
      if (!stillOn()) return void (await forgetFiles());
      await writeFile(sentFile, `${new Date().toISOString()}\n`, { mode: 0o600 });
    } catch (error) {
      // Tried again at the next look; the count is a measure, never worth troubling the person over.
      console.error(`surehand_daily_count_failed: ${String(error)}`);
    } finally {
      sending = false;
      if (lookAgain) {
        lookAgain = false;
        void look();
      }
    }
  };
  const timer = setInterval(() => void look(), 3_600_000);
  timer.unref();
  void look();
  return {
    stop: () => clearInterval(timer),
    /** Just turned on: the day's count goes now, not at the next hourly look. */
    lookNow: look,
    /** Turned off: the number and the last send are deleted, so a later yes starts a new number. */
    forget: async () => {
      generation += 1;
      await forgetFiles();
    },
  };
}

/**
 * Where a run's count goes: the real address for an install; a check's stand-in; nowhere for a check without one or a
 * copy run from the repo (`pnpm dev`), as its feedback goes as dry runs (step 8's review, privacy).
 */
export function countAddressFor(given: { readonly checking: boolean; readonly standIn: string | undefined }): string | null {
  if (given.checking) return given.standIn || null;
  return realAddress;
}
