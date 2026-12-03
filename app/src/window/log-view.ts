// The Log (docs/decisions/v1-step3.md › 3a and its review), a sheet like Settings: "Waiting for you" pinned on top,
// then a day's requests, newest first, in fixed words from what was recorded (core/src/running/log.ts): each one row
// with the receipts' mark and what its AI calls cost, jumping to its place in the conversation; under it what was done
// or not, failures and searches; every step behind "Details". "Earlier" goes back a day at a time.
import { marks, type Mark } from "@surehand/core/channels";
import type { LogItem, LogRow } from "@surehand/core/running";
import type { SurehandBridge } from "../shared/protocol.ts";
import { words } from "../shared/words.ts";
import { button, element } from "./dom.ts";

const said = words.log;

export type LogViewOptions = {
  readonly surehand: SurehandBridge;
  /** The cards waiting now, as the thread shows them. */
  readonly waiting: () => readonly { readonly id: string; readonly summary: string }[];
  /** Shows a waiting card in the conversation. */
  readonly openCard: (id: string) => void;
  /** Shows the conversation where this moment was. */
  readonly jumpTo: (at: string) => void;
};

export function logView(dialog: HTMLDialogElement, options: LogViewOptions) {
  const rowsList = element("ol", { className: "log-rows" });
  const status = element("p", { className: "settings-help", attributes: { role: "status" } });
  let earlier: string | null = null;
  // Each opening's loads, counted: one still loading from the last opening adds nothing to this one (app 13).
  let opening = 0;
  const more = button(said.earlier, () => void load(earlier));

  async function load(day: string | null): Promise<void> {
    const mine = opening;
    more.disabled = true;
    try {
      const page = await options.surehand.request({ method: "log", day });
      if (mine !== opening) return;
      earlier = page.earlier;
      rowsList.append(element("li", { className: "log-day" }, element("h3", { textContent: page.today ? said.today : page.title })));
      if (page.rows.length === 0) rowsList.append(element("li", { className: "log-empty", textContent: said.nothing }));
      for (const row of page.rows) rowsList.append(rowView(row));
      status.textContent = "";
    } catch (error) {
      if (mine === opening) status.textContent = error instanceof Error ? error.message : String(error);
    } finally {
      if (mine === opening) more.disabled = earlier === null;
    }
  }

  function rowView(row: LogRow): HTMLElement {
    const jump = element(
      "button",
      { type: "button", className: "log-row", onclick: () => (dialog.close(), options.jumpTo(row.at)) },
      markView(row.mark),
      element("span", { className: "log-time", textContent: row.time }),
      element("span", { className: "log-words" }, element("span", { textContent: row.text }), row.cost === null ? null : element("span", { className: "log-cost", textContent: row.cost })),
    );
    return element(
      "li",
      { className: "log-request", dataset: { mark: row.mark } },
      jump,
      row.items.length === 0 ? null : element("ul", { className: "log-items" }, ...row.items.map(itemView)),
      element("details", { className: "log-details" }, element("summary", { textContent: said.details }), element("ol", {}, ...row.details.map(itemView))),
    );
  }

  function itemView(item: LogItem): HTMLElement {
    return element("li", { dataset: { mark: item.mark ?? "none" } }, item.mark === null ? element("span", { className: "log-mark" }) : markView(item.mark), element("span", { className: "log-time", textContent: item.time }), element("span", { className: "log-text", textContent: item.text }));
  }

  /** The receipts' mark, named for a screen reader. */
  function markView(mark: Mark): HTMLElement {
    return element("span", { className: "log-mark", textContent: marks[mark], attributes: { role: "img", "aria-label": said.marks[mark] } });
  }

  function waitingSection(): HTMLElement {
    const cards = options.waiting();
    return element(
      "section",
      { className: "settings-section log-waiting" },
      element("h3", { textContent: said.waiting }),
      cards.length === 0
        ? element("p", { className: "settings-help", textContent: said.nothingWaiting })
        : element("ul", { className: "log-waiting-list" }, ...cards.map((card) => element("li", {}, element("span", { textContent: card.summary }), button(said.openCard, () => (dialog.close(), options.openCard(card.id)), "primary")))),
    );
  }

  return {
    /** Today, or `day` ("2026-11-17"): where a memory line hubnx Agent wrote came from. */
    async open(day: string | null = null): Promise<void> {
      opening++;
      earlier = null;
      rowsList.replaceChildren();
      // Named for a screen reader by its heading (step 3's review, app 9).
      dialog.setAttribute("aria-labelledby", "log-title");
      dialog.replaceChildren(
        element(
          "div",
          { className: "settings" },
          element("header", { className: "settings-header" }, element("h2", { id: "log-title", textContent: said.title, tabIndex: -1, className: "screen-heading" }), button(words.settings.done, () => dialog.close(), "primary")),
          waitingSection(),
          element("section", { className: "settings-section" }, rowsList, status, element("div", { className: "settings-actions" }, more)),
        ),
      );
      if (!dialog.open) dialog.showModal();
      dialog.querySelector<HTMLElement>("#log-title")?.focus();
      await load(day);
    },
  };
}
