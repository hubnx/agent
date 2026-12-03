// The update line at the top of the window, and What's new once on a new version's first open (docs/decisions/
// v1-step6.md › 1). Never a dialog: a notice in the window's notices, with What's new folded under it. An ordinary
// update: "hubnx Agent 0.2.0 is ready · What's new · Restart to update" (Restart when done while work runs or a card
// waits). A security fix: when it restarts by itself, and "restart now". A copy that can't update itself: where to
// download the new version.
import type { Status } from "@surehand/core/running";
import type { ClockStyle } from "@surehand/core/schedules";
import type { SurehandBridge, UpdateLine } from "../shared/protocol.ts";
import type { ReleaseNote } from "../shared/release-notes.ts";
import { words } from "../shared/words.ts";
import { button, element } from "./dom.ts";

const said = words.updates;

type Notices = { readonly show: (id: string, words: Node | string, actions: readonly HTMLButtonElement[]) => void; readonly close: (id: string) => void };

/** An hour of the day as this computer writes times ("1:00 AM", or "01:00"). */
export function hourWords(hour: number, clock: ClockStyle): string {
  return new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit", hour12: clock === "12_hour" }).format(new Date(2000, 0, 1, hour, 0));
}

/** A version's lines, newest first, as a list; `hidden` until What's new is pressed. */
function notesList(notes: readonly ReleaseNote[], hidden: boolean): HTMLUListElement {
  const list = element("ul", { className: "update-notes" }, ...notes.flatMap((note) => note.lines.map((line) => element("li", { textContent: line }))));
  list.hidden = hidden;
  return list;
}

export function updateView(surehand: SurehandBridge, notices: Notices, openLink: (url: string) => void, status: () => Status) {
  let line: UpdateLine = { kind: "none" };

  function draw(): void {
    if (line.kind === "none") return notices.close("update");
    const notes = notesList(line.notes, true);
    const toggle = button(said.whatsNew, () => {
      notes.hidden = !notes.hidden;
      toggle.textContent = notes.hidden ? said.whatsNew : said.hideWhatsNew;
    }, "quiet");
    if (line.notes.length === 0) toggle.hidden = true;
    if (line.kind === "out_of_reach") {
      const page = line.page;
      return notices.show("update", element("span", {}, element("span", { textContent: said.outOfReach(line.version) }), notes), [toggle, button(said.download, () => openLink(page))]);
    }
    const restart = () => void surehand.app({ method: "restart_to_update" });
    if (line.security) {
      const from = hourWords(line.restartHours.from, surehand.clock);
      const until = hourWords(line.restartHours.until, surehand.clock);
      const now = button(said.restartNow, restart, "link-button");
      // "Tonight" for hours starting in the evening or the small hours (the usual quiet hours); daytime ones "today"
      // while still ahead, else "tomorrow".
      const night = line.restartHours.from >= 18 || line.restartHours.from <= 4;
      const when = night ? "tonight" : new Date().getHours() < line.restartHours.from ? "today" : "tomorrow";
      return notices.show("update", element("span", {}, element("span", { textContent: `${said.security(from, until, when)} ` }), now, notes), [toggle]);
    }
    if (line.restartWhenDone) return notices.show("update", element("span", {}, element("span", { textContent: `${said.ready(line.version)}. ${said.restartingWhenDone}` }), notes), [toggle]);
    const busy = status().kind !== "idle";
    notices.show("update", element("span", {}, element("span", { textContent: said.ready(line.version) }), notes), [toggle, button(busy ? said.restartWhenDone : said.restart, restart, "primary")]);
  }

  void surehand.update().then((first) => {
    line = first;
    draw();
  });
  surehand.onUpdate((next) => {
    line = next;
    draw();
  });

  return {
    /** Work started or ended: the button says whether it restarts now or once that's done. */
    statusChanged: draw,
    /** What's new on this version's first open, once: closing it records it as seen. */
    whatsNew(version: string, notes: readonly ReleaseNote[], previous: string | null): void {
      const close = () => {
        notices.close("whats-new");
        void surehand.app({ method: "whats_new_seen" });
      };
      const body = element("span", {}, element("strong", { textContent: said.whatsNewTitle(version) }), notesList(notes, false), ...(previous ? [element("span", { className: "update-hint", textContent: said.goBackHint(previous) })] : []));
      notices.show("whats-new", body, [button(said.close, close)]);
    },
  };
}
