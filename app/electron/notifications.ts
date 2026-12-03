// A system notification for a card waiting while the window is closed, once per card, and only once the person has
// turned them on in the window (the window explains it before macOS asks: docs/decisions/v1-app.md › 6). It opens the
// card and has no yes of its own: a yes to text not seen is the rubber stamp (docs/decisions/v1-screens.md › Step 1).
// Quiet hours hold the banner; the menu bar's dot still shows.
import { Notification } from "electron";
import type { WaitingCard } from "../src/shared/protocol.ts";
import { words } from "../src/shared/words.ts";
import { anyCheck } from "./check-run.ts";

export function cardNotifications(options: { readonly allowed: () => boolean; readonly windowShown: () => boolean; readonly openAtWaitingCard: (cardId: string) => void }) {
  const shown = new Map<string, Notification>();
  const told = new Set<string>();
  return {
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
    /** The first one, which makes macOS ask; shown when the person turns notifications on. */
    turnedOn(): void {
      if (!anyCheck && Notification.isSupported()) new Notification({ title: words.notifications.onTitle, body: words.notifications.onBody }).show();
    },
  };
}
