// The menu-bar menu's items (docs/decisions/v1-app.md › 6, v1-screens.md › Step 1), apart from Electron so a test can
// read them: Open hubnx Agent · the status line (waiting, it opens to one line per card, each with Open and its no,
// never a yes) · Restart to update, once one is ready (step 6: "when done" while work runs) · Stop, only while
// something works · Quit hubnx Agent.
import type { MenuItemConstructorOptions } from "electron";
import type { Status } from "@surehand/core/running";
import type { CoreState, WaitingCard } from "../src/shared/protocol.ts";
import { statusLine } from "../src/shared/status-line.ts";
import { words } from "../src/shared/words.ts";

export type MenuActions = {
  readonly open: () => void;
  readonly openAtWaitingCard: (cardId: string) => void;
  readonly sayNo: (cardId: string) => void;
  readonly stopWork: () => void;
  readonly restartToUpdate: () => void;
  readonly quit: () => void;
};

/** A ready update, as the menu shows it: `busy` while work runs or a card waits, so it restarts once that's done. */
export type MenuUpdate = { readonly version: string; readonly busy: boolean; readonly overdue: boolean } | null;

export function menuTemplate(state: CoreState, status: Status, cards: readonly WaitingCard[], actions: MenuActions, update: MenuUpdate = null): MenuItemConstructorOptions[] {
  const waiting = state.kind === "running" && cards.length > 0;
  const line = statusLine(state, status);
  return [
    { label: words.menuBar.open, click: actions.open },
    waiting
      ? {
          label: line,
          submenu: cards.map((card) => ({
            label: words.menuBar.card(card.summary, card.until),
            submenu: [
              { label: words.menuBar.openCard, click: () => actions.openAtWaitingCard(card.cardId) },
              { label: card.no, click: () => actions.sayNo(card.cardId) },
            ],
          })),
        }
      : { label: line, enabled: false },
    ...(update ? [{ label: update.busy ? words.menuBar.updateWhenDone(update.version) : words.menuBar.restartToUpdate(update.version), click: actions.restartToUpdate }] : []),
    { type: "separator" },
    { label: words.menuBar.stop, enabled: state.kind === "running" && status.kind !== "idle", click: actions.stopWork },
    { label: words.menuBar.quit, click: actions.quit },
  ];
}
