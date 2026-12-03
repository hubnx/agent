// The empty window (docs/decisions/v1-step2.md › 2c): what hubnx Agent does, five starter jobs none of which needs an
// account, and an example card that teaches the card and its receipt with nothing sent. Gone once the first real
// message is (main.ts replaces it with the conversation).
import type { ThreadEntry } from "@surehand/core/channels/app";
import { clockTime } from "@surehand/core/schedules";
import { words } from "../shared/words.ts";
import { assistantShown } from "./assistant.ts";
import { cardView } from "./card-view.ts";
import { element } from "./dom.ts";
import { receiptView } from "./receipt-view.ts";

const said = words.empty;

/** `start` puts a job's words in the message box, for the person to finish and send. */
export function emptyWindow(start: (text: string) => void): HTMLElement {
  return element(
    "div",
    { className: "welcome" },
    // In the assistant's voice: its name (assistant.ts); main.ts keeps it current.
    element("h1", { className: "welcome-title", textContent: words.assistant.welcomeTitle(assistantShown().name) }),
    element("p", { textContent: words.window.welcomeLine }),
    element(
      "ul",
      { className: "starters", attributes: { "aria-label": said.startersLabel } },
      ...said.starters.map((job) =>
        element("li", {}, element("button", { type: "button", className: "starter", onclick: () => start(job.text) }, element("span", { className: "starter-title", textContent: job.title }), element("span", { className: "starter-line", textContent: job.line }))),
      ),
    ),
    exampleCard(),
  );
}

/** A card as hubnx Agent shows one, marked as an example: its buttons settle it in place, and nothing is sent. */
function exampleCard(): HTMLElement {
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const now = new Date();
  const entry: Extract<ThreadEntry, { kind: "card" }> = {
    kind: "card",
    id: "example",
    at: now.toISOString(),
    ended: null,
    card: {
      summary: said.example.summary,
      content: said.example.content,
      recipient: said.example.recipient,
      costUsd: null,
      undoable: false,
      cameAfter: null,
      yes: said.example.yes,
      no: said.example.no,
      done: said.example.done,
      notDone: said.example.notDone,
      object: said.example.object,
      facts: [],
      offerAlways: null,
      callId: "example",
      answerBy: new Date(now.getTime() + 15 * 60_000).toISOString(),
      timeZone: zone,
      source: { kind: "person", at: now.toISOString(), words: said.example.asked },
    },
  };
  const when = clockTime(now.toISOString(), zone);
  const holder = element("div", { className: "example-card" });
  const show = (ended: Extract<ThreadEntry, { kind: "card" }>["ended"]) => {
    const card = cardView({ ...entry, ended }, { answer: (choice) => show(choice === "no" ? { kind: "said_no" } : { kind: "done", at: new Date().toISOString() }), askAgain: () => undefined });
    // Never taken for a real waiting card (the menu bar's Open, a notification): it's marked as the example it is.
    card.id = "example-card";
    card.dataset.waiting = "example";
    holder.replaceChildren(
      element("p", { className: "example-label", textContent: said.exampleLabel }),
      card,
      // The receipt it teaches: a done line beside a not-done one, as a real reply's would read.
      receiptView({ lines: [{ kind: "done", what: said.example.sentLine, when, why: null }, { kind: "not_done", what: said.example.notSentLine, when, why: said.example.saidNo }], cost: said.example.cost }),
      element("p", { className: "example-note", textContent: said.receiptNote }),
    );
  };
  show(null);
  return holder;
}
