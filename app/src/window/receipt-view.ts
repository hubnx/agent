// A reply's receipt as the window draws it (docs/decisions/v1-app.md › 8): what hubnx Agent did, from the log, one line
// each, and what it cost. The words are the ones Telegram shows (core's channels › receiptLineWords).
import { receiptLineWords, type Receipt } from "@surehand/core/channels";
import { words } from "../shared/words.ts";
import { element } from "./dom.ts";

export function receiptView(receipt: Receipt): HTMLElement {
  return element(
    "section",
    { className: "receipt", attributes: { "aria-label": words.receipt.label } },
    element(
      "ul",
      {},
      ...receipt.lines.map((line) => {
        const { mark, words: said } = receiptLineWords(line);
        return element("li", { dataset: { kind: line.kind } }, element("span", { className: "receipt-mark", textContent: mark, attributes: { "aria-hidden": "true" } }), element("span", { textContent: said }));
      }),
    ),
    element("p", { className: "receipt-cost", textContent: receipt.cost }),
  );
}
