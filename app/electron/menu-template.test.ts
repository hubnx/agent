// The menu-bar menu with two cards waiting (v1-screens.md › Step 1): one line per card with Open and its no, never a
// yes; Stop while something works. Electron can't take a picture of a menu-bar menu, so its items are read here.
import { describe, expect, it } from "vitest";
import { menuTemplate, type MenuActions } from "./menu-template.ts";

const pressed: string[] = [];
const actions: MenuActions = {
  open: () => void pressed.push("open"),
  openAtWaitingCard: (cardId) => void pressed.push(`open ${cardId}`),
  sayNo: (cardId) => void pressed.push(`no ${cardId}`),
  stopWork: () => void pressed.push("stop"),
  restartToUpdate: () => void pressed.push("restart to update"),
  quit: () => void pressed.push("quit"),
};
const cards = [
  { cardId: "k1", summary: "Send an email to ann@example.com", until: "9:29 AM", no: "Don't send" },
  { cardId: "k2", summary: "Set up a schedule: “Water the plants”, every hour", until: "9:31 AM", no: "Don't set it up" },
];
type Item = { label?: string; enabled?: boolean; type?: string; submenu?: Item[]; click?: () => void };

describe("the menu-bar menu", () => {
  it("lists each waiting card with Open and its no, and no yes anywhere", () => {
    const items = menuTemplate({ kind: "running" }, { kind: "waiting", cards: 2, alsoWorking: false }, cards, actions) as Item[];
    expect(items.map((item) => item.label ?? item.type)).toEqual(["Open hubnx Agent", "Waiting for your yes (2)", "separator", "Stop", "Quit hubnx Agent"]);
    const lines = items[1]!.submenu!;
    expect(lines.map((line) => [line.label, line.submenu!.map((choice) => choice.label)])).toEqual([
      ["Send an email to ann@example.com · until 9:29 AM", ["Open", "Don't send"]],
      ["Set up a schedule: “Water the plants”, every hour · until 9:31 AM", ["Open", "Don't set it up"]],
    ]);
    lines[1]!.submenu![1]!.click!();
    lines[0]!.submenu![0]!.click!();
    expect(pressed).toEqual(["no k2", "open k1"]);
    expect(items[3]).toMatchObject({ enabled: true });
  });

  it("shows the status line as plain text and Stop off when nothing works", () => {
    const items = menuTemplate({ kind: "running" }, { kind: "idle" }, [], actions) as Item[];
    expect(items[1]).toEqual({ label: "Idle", enabled: false });
    expect(items[3]).toMatchObject({ enabled: false });
  });

  it("offers a ready update's restart, saying it waits while work runs (step 6)", () => {
    const idle = menuTemplate({ kind: "running" }, { kind: "idle" }, [], actions, { version: "0.2.0", busy: false, overdue: false }) as Item[];
    expect(idle.map((item) => item.label ?? item.type)).toEqual(["Open hubnx Agent", "Idle", "Restart to update to 0.2.0", "separator", "Stop", "Quit hubnx Agent"]);
    const busy = menuTemplate({ kind: "running" }, { kind: "waiting", cards: 1, alsoWorking: false }, cards.slice(0, 1), actions, { version: "0.2.0", busy: true, overdue: false }) as Item[];
    expect(busy[2]!.label).toBe("Update to 0.2.0 when done");
    busy[2]!.click!();
    expect(pressed.at(-1)).toBe("restart to update");
  });
});
