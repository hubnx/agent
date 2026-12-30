// The system's notices, once the person has turned them on in the window, or set up a schedule there (the window explains
// it before macOS asks: docs/decisions/v1-app.md › 6). Two kinds:
// - A card waiting while the window is closed, once per card. It opens the card and has no yes of its own: a yes to text
//   not seen is the rubber stamp (docs/decisions/v1-screens.md › Step 1). Quiet hours hold it; the menu bar's dot still shows.
// - What a schedule says, a reminder, a brief, a watch's find, each one, whether the window is open or not: a reminder
//   nobody sees is one missed. Without a sound in quiet hours, unless the person chose this very hour for it (0.3.1).
import { Notification } from "electron";
import type { ScheduleSaid } from "@surehand/core/running";
import { scheduleNotice } from "../src/shared/notice-text.ts";
import type { WaitingCard } from "../src/shared/protocol.ts";
import { words } from "../src/shared/words.ts";
import { anyCheck } from "./check-run.ts";

/** How many of a schedule's notices still open the window when pressed; an older one opens the app as the system does. */
const pressable = 50;

/**
 * When a system refuses a schedule's notice, it's shown again after each of these: macOS refuses the first while its own
 * question to the person is still open.
 */
const againAfterMs = [20_000, 60_000, 180_000];

export function systemNotices(options: {
  readonly allowed: () => boolean;
  readonly windowShown: () => boolean;
  readonly openAtWaitingCard: (cardId: string) => void;
  readonly openConversation: () => void;
  /** A check shows none; it's told what would have been shown for a schedule. */
  readonly toldCheck: ((notice: { readonly title: string; readonly body: string; readonly silent: boolean }) => void) | null;
}) {
  const shown = new Map<string, Notification>();
  const told = new Set<string>();
  // Held until they're pressed or closed: one the program lets go of can't be pressed any more.
  const fromSchedules = new Set<Notification>();

  function showFromSchedule(notice: { readonly title: string; readonly body: string; readonly silent: boolean }, triedBefore: number): void {
    const notification = new Notification(notice);
    const letGo = () => void fromSchedules.delete(notification);
    notification.on("click", () => {
      letGo();
      options.openConversation();
    });
    notification.on("close", letGo);
    notification.on("failed", (_event, error) => {
      letGo();
      const wait = againAfterMs[triedBefore];
      if (wait === undefined) return console.error(`surehand_notice_failed: ${error}`);
      setTimeout(() => (options.allowed() ? showFromSchedule(notice, triedBefore + 1) : undefined), wait);
    });
    fromSchedules.add(notification);
    for (const oldest of [...fromSchedules].slice(0, -pressable)) fromSchedules.delete(oldest);
    notification.show();
  }

  // `Notification.isSupported()` is asked last, everywhere: on a Mac it's what brings macOS's own question to the person.
  return {
    /** Windows shows notices by the app's Start-menu entry, which Electron sets right the first time it's asked: before a reminder needs it. */
    prepare(): void {
      if (process.platform === "win32" && !anyCheck && options.allowed()) void Notification.isSupported();
    },
    waiting(card: WaitingCard, quiet: boolean): void {
      const { cardId } = card;
      if (anyCheck || told.has(cardId) || quiet || !options.allowed() || options.windowShown() || !Notification.isSupported()) return;
      told.add(cardId);
      const notification = new Notification({ title: words.notifications.cardTitle, body: card.summary });
      notification.on("click", () => options.openAtWaitingCard(cardId));
      notification.show();
      shown.set(cardId, notification);
    },
    ended(cardId: string): void {
      shown.get(cardId)?.close();
      shown.delete(cardId);
      told.delete(cardId);
    },
    said(said: ScheduleSaid): void {
      if (!options.allowed()) return;
      const notice = { ...scheduleNotice(said), silent: said.silent };
      if (anyCheck) return options.toldCheck?.(notice);
      if (Notification.isSupported()) showFromSchedule(notice, 0);
    },
    /** The first one, which makes macOS ask; shown when the person turns notifications on. */
    turnedOn(): void {
      if (!anyCheck && Notification.isSupported()) new Notification({ title: words.notifications.onTitle, body: words.notifications.onBody }).show();
    },
  };
}
