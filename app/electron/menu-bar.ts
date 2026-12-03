// The menu-bar icon and its menu (docs/decisions/v1-app.md › 6, v1-screens.md › Step 1): Open hubnx Agent · a status
// line · Stop · Quit. The status line reads "Waiting for your yes (2)", "Working: <the task>" or "Idle"; waiting, it
// opens to one line per card ("Send an email to Ann · until 9:29 AM"), each with Open and its no. Never a yes: that
// needs the whole card. Stop works only while something is working; the icon gains a dot while a yes waits, since a
// yes nobody sees stalls the agent silently.
import path from "node:path";
import { Menu, nativeImage, Tray } from "electron";
import type { Status } from "@surehand/core/running";
import type { CoreState, WaitingCard } from "../src/shared/protocol.ts";
import { menuTemplate, type MenuActions, type MenuUpdate } from "./menu-template.ts";
import { built } from "./paths.ts";

export function menuBar(actions: MenuActions) {
  // Template images: macOS draws them in the menu bar's own color, light or dark.
  const icons = {
    idle: nativeImage.createFromPath(path.join(built.brand, "tray", "idleTemplate.png")),
    waiting: nativeImage.createFromPath(path.join(built.brand, "tray", "waitingTemplate.png")),
  };
  const tray = new Tray(icons.idle);
  tray.setToolTip("hubnx Agent");

  // The dot also marks an ordinary update left waiting 7 days (docs/decisions/v1-step6.md › Decided 1).
  function show(state: CoreState, status: Status, cards: readonly WaitingCard[], update: MenuUpdate = null): void {
    tray.setImage((state.kind === "running" && cards.length > 0) || update?.overdue ? icons.waiting : icons.idle);
    tray.setContextMenu(Menu.buildFromTemplate(menuTemplate(state, status, cards, actions, update)));
  }

  show({ kind: "starting" }, { kind: "idle" }, []);
  return { show, destroy: () => tray.destroy() };
}
