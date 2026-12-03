// A card as the window draws it (docs/decisions/v1-screens.md › Step 1): the action in the gate's words, exactly what
// would go, the facts row in fixed words (where the step came from, or the amber line after outside content), a pair
// of verb buttons with no default, "always" set apart, the deadline as a clock time, and, once answered, the card
// settled in place with what came of it. Return never says yes; Esc says no.
import { cardLines, cardOutcomeWords } from "@surehand/core/channels";
import type { CardChoice, ThreadEntry } from "@surehand/core/channels/app";
import { words } from "../shared/words.ts";
import { button, element } from "./dom.ts";

type CardEntry = Extract<ThreadEntry, { kind: "card" }>;

export function cardView(entry: CardEntry, actions: { readonly answer: (choice: CardChoice) => void; readonly askAgain: () => void; readonly openSetting?: (setting: "monthly_cap") => void }): HTMLElement {
  const { answer } = actions;
  const { card, ended } = entry;
  const lines = cardLines(card);
  const waiting = ended === null;
  // A "⚠" fact (an address or link that came from an email: v1-step5.md › 2) gets a line of its own, in amber.
  const warnings = lines.facts.filter((fact) => fact.startsWith("⚠"));
  const facts = [...lines.facts.filter((fact) => !fact.startsWith("⚠")), ...(lines.source ? [lines.source] : [])];
  const view = element(
    "article",
    { className: "card", id: `card-${entry.id}`, tabIndex: -1, dataset: { waiting: String(waiting), outcome: ended?.kind ?? "waiting" }, attributes: { "aria-label": card.summary } },
    element("h2", { className: "card-summary", textContent: card.summary }),
    card.lead ? element("p", { className: "card-lead", textContent: card.lead }) : null,
    card.batch && waiting ? batchList(card.batch) : null,
    card.content ? element("pre", { className: "card-content", textContent: card.content }) : null,
    card.recipient && !card.summary.includes(card.recipient) && !facts.some((fact) => fact.startsWith("To: ")) ? element("p", { className: "card-detail", textContent: `To: ${card.recipient}` }) : null,
    facts.length > 0 ? element("p", { className: "card-facts", textContent: facts.join(" · ") }) : null,
    ...warnings.map((warning) => element("p", { className: "card-warning", textContent: warning })),
    lines.warning ? element("p", { className: "card-warning", textContent: lines.warning }) : null,
    ...(waiting ? choices() : [element("p", { className: "card-ended", textContent: cardOutcomeWords(card, ended, entry.answeredOn ?? null) })]),
    // A card that got no answer can be asked again: a fresh card, a fresh deadline, never a late yes on this one.
    // Only where it can be: the person's conversation's cards, not a schedule's run or the cap's (step 3's review, core 10).
    ended?.kind === "no_answer" && card.askAgain === true ? element("div", { className: "card-again" }, button(words.card.askAgain, actions.askAgain)) : null,
  );
  if (waiting) {
    view.addEventListener("keydown", (event) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      answer("no");
    });
  }
  return view;

  /** A batch's items, each as its own card would show it, ticked; the yes says how many go (v1-screens.md › Step 5). */
  function batchList(items: NonNullable<typeof card.batch>): HTMLElement {
    return element(
      "ol",
      { className: "card-batch" },
      ...items.map((item) => {
        const box = element("input", { type: "checkbox", checked: true, dataset: { callId: item.callId }, attributes: { "aria-label": item.summary } });
        box.addEventListener("change", () => {
          const ticked = view.querySelectorAll<HTMLInputElement>(".card-batch input:checked").length;
          const yes = view.querySelector<HTMLButtonElement>(".card-actions button");
          if (yes) {
            yes.textContent = card.yes.replace(/\d+/, String(ticked));
            yes.disabled = ticked === 0;
          }
        });
        return element(
          "li",
          {},
          box,
          element(
            "div",
            { className: "card-batch-item" },
            element("p", { className: "card-batch-summary", textContent: item.summary }),
            item.lead ? element("p", { className: "card-lead", textContent: item.lead }) : null,
            item.content ? element("pre", { className: "card-content", textContent: item.content }) : null,
            // Every fact, as the item's own card would show it: a Cc or Bcc is never hidden (step 5's review, S2).
            item.facts.some((fact) => !fact.startsWith("⚠")) ? element("p", { className: "card-facts", textContent: item.facts.filter((fact) => !fact.startsWith("⚠")).join(" · ") }) : null,
            ...item.facts.filter((fact) => fact.startsWith("⚠")).map((fact) => element("p", { className: "card-warning", textContent: fact })),
          ),
        );
      }),
    );
  }

  /** The answer a batch's ticks give: all of them, the ticked ones, or (none ticked) nothing to say yes to. */
  function batchAnswer(): CardChoice {
    const boxes = [...view.querySelectorAll<HTMLInputElement>(".card-batch input")];
    const ticked = boxes.filter((box) => box.checked).map((box) => box.dataset["callId"] ?? "");
    return ticked.length === boxes.length ? "yes_once" : { kind: "chosen", callIds: ticked };
  }

  function choices(): HTMLElement[] {
    // Edit… turns the text into a box the person writes in; the yes then sends what they wrote (v1-screens.md › Step 5).
    let editor: HTMLTextAreaElement | null = null;
    const yes = button(card.yes, () => answer(card.batch ? batchAnswer() : editor ? { kind: "yes_edited", content: editor.value } : "yes_once"), "card-yes");
    const editButton = card.editable && card.content !== null
      ? button(words.card.edit, () => {
          if (editor) return;
          editor = element("textarea", { className: "card-editor", value: card.content ?? "", attributes: { "aria-label": words.card.editLabel } });
          editor.rows = Math.min(12, Math.max(3, (card.content ?? "").split("\n").length + 1));
          view.querySelector(".card-content")?.replaceWith(editor);
          yes.textContent = words.card.sendEdited(card.yes);
          editButton!.hidden = true;
          editor.focus();
        }, "quiet")
      : null;
    // A yes is a click or Space, never a reflex Return (Claude's Return-approves cards: the study's §1).
    yes.addEventListener("keydown", (event) => {
      if (event.key === "Enter") event.preventDefault();
    });
    return [
      element("div", { className: "card-actions" }, yes, button(card.no, () => answer("no"))),
      ...(card.offerAlways ? [element("div", { className: "card-always" }, button(card.offerAlways, () => answer("yes_always"), "quiet"))] : []),
      ...(editButton || card.offerDraft ? [element("div", { className: "card-always card-more" }, editButton ?? "", card.offerDraft ? button(words.card.saveDraft, () => answer("draft"), "quiet") : "")] : []),
      element("p", { className: "card-deadline", textContent: words.card.waiting(lines.deadline) }),
      // A link to the setting the card is about: not an answer, so the two buttons stay as they are.
      ...(card.changeSetting && actions.openSetting ? [element("p", { className: "card-link" }, button(words.card.changeCap, () => actions.openSetting?.("monthly_cap"), "link"))] : []),
    ];
  }
}
