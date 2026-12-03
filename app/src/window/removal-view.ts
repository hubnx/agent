// "Delete all of hubnx Agent's data on this computer" (docs/decisions/v1-step6.md › 3), in Settings' sheet: what goes, each
// with its size (the files folder and each model hubnx Agent downloaded can be unticked; the files folder says it may hold
// the person's own files), what stays outside the computer, then Delete everything. After: that it's done as hubnx Agent
// quits, the last step for this system, and Quit.
import type { SurehandBridge } from "../shared/protocol.ts";
import { words } from "../shared/words.ts";
import { button, element } from "./dom.ts";

const said = words.removal;

export async function removalView(dialog: HTMLDialogElement, surehand: SurehandBridge, back: () => void): Promise<void> {
  const plan = await surehand.app({ method: "removal_plan" });
  const problem = element("p", { className: "settings-warning", attributes: { role: "alert" } });
  problem.hidden = true;
  // What always goes is said as plain lines, never as ticks that can't be changed; the choices have real ticks.
  const always = plan.items.filter((item) => item.choice === "always");
  // A folder that isn't hubnx Agent's own (the home folder chosen as the files folder) is said, never offered (step 6's review, A4).
  const leftAlone = plan.items.filter((item) => item.choice === "left_alone");
  const sized = (bytes: number | null, note: string | null) => [said.size(bytes), note].filter(Boolean).join(" · ");
  const choices = plan.items.filter((item) => item.choice === "ticked").map((item) => {
    const box = element("input", { type: "checkbox", id: `remove-${item.id.replace(/[^a-z0-9]/gi, "-")}`, checked: true });
    const label = element("label", { htmlFor: box.id }, element("span", { textContent: item.label }), ...(sized(item.bytes, item.note) ? [element("span", { className: "import-from", textContent: sized(item.bytes, item.note) })] : []));
    return { item, box, row: element("li", {}, box, label) };
  });
  const body = element("div", { className: "settings-section" });
  // The button says what it deletes: everything only when every choice is ticked, else the total.
  const remove = button("", () => {
    remove.disabled = true;
    remove.textContent = said.deleting;
    problem.hidden = true;
    const keep = choices.filter(({ box }) => !box.checked).map(({ item }) => item.id);
    void surehand.app({ method: "remove_everything", keep }).then(
      ({ lastStep }) => {
        // hubnx Agent is stopped now: only Quit is left, which deletes the folders.
        const quit = button(said.quit, () => void surehand.app({ method: "quit" }), "primary");
        body.replaceChildren(element("p", { className: "settings-value", textContent: said.done }), element("p", { textContent: lastStep }), element("div", { className: "settings-actions" }, quit));
        dialog.querySelector(".settings-header button")?.remove();
        quit.focus();
      },
      (error: unknown) => {
        remove.disabled = false;
        sayWhat();
        problem.textContent = error instanceof Error ? error.message : String(error);
        problem.hidden = false;
      },
    );
  }, "danger");
  const sayWhat = () => {
    const all = choices.every(({ box }) => box.checked);
    const total = [...always, ...choices.filter(({ box }) => box.checked).map(({ item }) => item)].reduce((sum, item) => sum + (item.bytes ?? 0), 0);
    remove.textContent = all ? said.confirmAll : said.confirmSome(total >= 1_000_000 ? said.size(total) : "");
  };
  for (const { box } of choices) box.addEventListener("change", sayWhat);
  sayWhat();
  body.replaceChildren(
    element("p", { textContent: said.always }),
    element("ul", { className: "removal-always" }, ...always.map((item) => element("li", {}, element("span", { textContent: item.label }), ...(sized(item.bytes, item.note) ? [element("span", { className: "import-from", textContent: ` · ${sized(item.bytes, item.note)}` })] : [])))),
    ...(choices.length > 0 ? [element("p", { textContent: said.choose }), element("ul", { className: "memory-copy-list removal-list" }, ...choices.map(({ row }) => row))] : []),
    ...(leftAlone.length > 0 ? [element("p", { textContent: said.leftAlone }), element("ul", { className: "removal-always" }, ...leftAlone.map((item) => element("li", {}, element("span", { textContent: item.label }), element("span", { className: "import-from", textContent: ` · ${item.note ?? ""}` }))))] : []),
    ...(plan.outside.length > 0 ? [element("p", { textContent: said.outsideTitle }), element("ul", { className: "removal-outside" }, ...plan.outside.map((line) => element("li", { textContent: line })))] : []),
    problem,
    element("div", { className: "settings-actions button-pair" }, remove, button(said.cancel, back)),
  );
  dialog.replaceChildren(element("div", { className: "settings" }, element("header", { className: "settings-header" }, element("h2", { id: "settings-title", textContent: said.title, tabIndex: -1, className: "screen-heading" }), button(words.calendar.back, back, "quiet")), body));
  dialog.querySelector<HTMLElement>("#settings-title")?.focus();
}
