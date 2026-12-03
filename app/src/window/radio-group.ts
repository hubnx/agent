// A row of choices as one radio group, as screen readers announce it (WAI-ARIA's radio pattern): one tab stop (the
// chosen choice, or the first), and the arrow keys move to the next and choose it, as native radio buttons do (step 3's
// review, app 8). Each choice carries `data-focus`, so a view that redraws can give the keyboard's place back.
import { element } from "./dom.ts";

export type RadioChoice = {
  readonly key: string;
  readonly checked: boolean;
  readonly label: string;
  readonly className: string;
  readonly content: Node | string;
  readonly choose: () => void;
};

export function radioGroup(group: { readonly className: string; readonly labelledBy: string }, choices: readonly RadioChoice[]): HTMLElement {
  const buttons = choices.map((choice) =>
    element("button", { type: "button", className: choice.className, title: choice.label, dataset: { focus: choice.key }, attributes: { role: "radio", "aria-checked": String(choice.checked), "aria-label": choice.label }, onclick: choice.choose }, choice.content),
  );
  const stop = Math.max(0, choices.findIndex((choice) => choice.checked));
  buttons.forEach((made, index) => (made.tabIndex = index === stop ? 0 : -1));
  const container = element("div", { className: group.className, attributes: { role: "radiogroup", "aria-labelledby": group.labelledBy } }, ...buttons);
  container.addEventListener("keydown", (event) => {
    const step = event.key === "ArrowRight" || event.key === "ArrowDown" ? 1 : event.key === "ArrowLeft" || event.key === "ArrowUp" ? -1 : 0;
    const at = buttons.indexOf(document.activeElement as HTMLButtonElement);
    if (step === 0 || at === -1) return;
    event.preventDefault();
    const next = (at + step + buttons.length) % buttons.length;
    buttons[next]!.focus();
    choices[next]!.choose();
  });
  return container;
}
