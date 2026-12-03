// The app's one window: the conversation (src/window/). Closing it keeps hubnx Agent running in the menu bar; each load
// gets a new port to the core, which the preload keeps (the page never holds a port or Node itself).
import { BrowserWindow, MessageChannelMain, nativeTheme } from "electron";
import { ipcChannels, type CoreState, type UpdateLine } from "../src/shared/protocol.ts";
import { words } from "../src/shared/words.ts";
import type { CoreProcess } from "./core-process.ts";
import { clockArgument, systemClockStyle } from "./clock.ts";
import { built } from "./paths.ts";
import { anyCheck } from "./check-run.ts";
import { windowShowing } from "./window-showing.ts";

/** The page's background before it has drawn (src/window/styles.css › --background). */
const background = { light: "#ffffff", dark: "#16191c" };

/**
 * `startInBackground`: opened with --background or at login: the first window shows without taking the screen (macOS's
 * `open -g` launches an app behind, and showing a window would bring it in front). A check never shows it at all
 * (window-showing.ts).
 */
export function appWindow(core: CoreProcess, handlers: { readonly onClosed: () => void; readonly startInBackground: boolean }) {
  let window: BrowserWindow | null = null;
  let firstShow = true;

  /** A port to the core, for the page that's loaded: on each load, and whenever a new core starts. */
  function connect(to: BrowserWindow): void {
    const { port1, port2 } = new MessageChannelMain();
    core.connectWindow(port1);
    to.webContents.postMessage(ipcChannels.corePort, null, [port2]);
  }

  function open(): BrowserWindow {
    if (window) {
      if (windowShowing({ check: anyCheck, startInBackground: false, firstShow: false }) === "hidden") return window;
      if (window.isMinimized()) window.restore();
      window.show();
      window.focus();
      return window;
    }
    const made = new BrowserWindow({
      width: 760,
      height: 820,
      minWidth: 360,
      minHeight: 520,
      title: words.app.name,
      show: false,
      backgroundColor: nativeTheme.shouldUseDarkColors ? background.dark : background.light,
      // The preload reads how this computer shows the time from its arguments (clock.ts).
      // A check's hidden window still draws and runs at full speed, for the check to read and picture.
      webPreferences: { preload: built.preload, contextIsolation: true, sandbox: true, nodeIntegration: false, additionalArguments: [`${clockArgument}${systemClockStyle()}`], ...(anyCheck ? { backgroundThrottling: false, paintWhenInitiallyHidden: true } : {}) },
    });
    window = made;
    made.once("ready-to-show", () => {
      const showing = windowShowing({ check: anyCheck, startInBackground: handlers.startInBackground, firstShow });
      if (showing === "behind") made.showInactive();
      else if (showing === "in_front") made.show();
      firstShow = false;
    });
    made.webContents.on("did-finish-load", () => connect(made));
    // Only its own page: a link opens in the browser through the main process (electron/main.ts › open_link), and
    // nothing navigates the window elsewhere.
    made.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    made.webContents.on("will-navigate", (event) => event.preventDefault());
    made.on("closed", () => {
      if (window === made) window = null;
      handlers.onClosed();
    });
    void made.loadFile(built.window);
    return made;
  }

  return {
    open,
    /** A new core started: the loaded page connects to it (one still loading connects when it has). */
    reconnect(): void {
      if (window && !window.webContents.isLoading()) connect(window);
    },
    /** Opens the window at Settings (the app's menu). */
    showSettings(): void {
      const shown = open();
      const ask = () => shown.webContents.send(ipcChannels.openSettings);
      if (shown.webContents.isLoading()) shown.webContents.once("did-finish-load", ask);
      else ask();
    },
    /** The update line changed: said to a loaded page (one still loading asks for it when it starts). */
    tellUpdate(line: UpdateLine): void {
      if (window && !window.webContents.isLoading()) window.webContents.send(ipcChannels.updateChanged, line);
    },
    /** Says to the page what only the main process knows: the core is starting again, or has gone. */
    tellState(state: CoreState): void {
      window?.webContents.send(ipcChannels.coreState, state);
    },
    /** Open, on screen and not minimized: a waiting card is seen there, so no notification. */
    shown: () => window !== null && window.isVisible() && !window.isMinimized(),
    /** Opens the window at a waiting card: the one named, or the first (the menu bar, a notification). */
    showWaitingCard(cardId?: string): void {
      const shown = open();
      const ask = () => shown.webContents.send(ipcChannels.showWaitingCard, cardId ?? null);
      if (shown.webContents.isLoading()) shown.webContents.once("did-finish-load", ask);
      else ask();
    },
  };
}
