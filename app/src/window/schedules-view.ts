// The Schedules sheet (docs/decisions/v1-step3.md › 3b), like the Log's: each schedule in the core's fixed words
// (schedules/manage.ts, the chat's own), with the person's own actions on it: Pause or Resume, Run now, Check only (a
// schedule with a page or feed to look at), Delete with a confirmation in place. None asks a card: the person is the
// one acting.
import type { ScheduleView } from "@surehand/core/schedules";
import type { ScheduleAction, SurehandBridge } from "../shared/protocol.ts";
import { words } from "../shared/words.ts";
import { button, element } from "./dom.ts";

const said = words.schedules;

export function schedulesView(dialog: HTMLDialogElement, options: { readonly surehand: SurehandBridge }) {
  const list = element("ul", { className: "schedule-list" });
  const status = element("p", { className: "settings-help", attributes: { role: "status" } });
  // What the last action said, by schedule, shown under it until the next one.
  const results = new Map<string, string>();

  /** The list drawn again; false when it couldn't be read, the old one left as it was. */
  async function load(): Promise<boolean> {
    try {
      const schedules = await options.surehand.request({ method: "schedules" });
      list.replaceChildren(...schedules.map(scheduleView));
      if (schedules.length === 0) list.replaceChildren(element("li", { className: "schedule-empty" }, element("p", { textContent: said.none }), element("p", { className: "settings-help", textContent: said.example })));
      status.textContent = "";
      return true;
    } catch (error) {
      status.textContent = error instanceof Error ? error.message : String(error);
      return false;
    }
  }

  async function act(schedule: ScheduleView, action: ScheduleAction, pressed: HTMLButtonElement): Promise<void> {
    const row = pressed.closest(".schedule");
    const buttons = [...(row?.querySelectorAll("button") ?? [])];
    const resultLine = row?.querySelector<HTMLElement>(".schedule-result") ?? null;
    for (const each of buttons) each.disabled = true;
    // Said at once in the row, since a page can take a while to answer (step 3's review, app 10).
    if (action === "check_only" && resultLine) resultLine.textContent = said.checking;
    try {
      const result = await options.surehand.request({ method: "schedule_action", id: schedule.id, action });
      results.set(schedule.id, result.text);
    } catch (error) {
      results.set(schedule.id, error instanceof Error ? error.message : String(error));
    }
    if (!(await load())) {
      // The list couldn't be read again: this row says what came of it, and its buttons work again (app 11).
      for (const each of buttons) each.disabled = false;
      if (resultLine) resultLine.textContent = results.get(schedule.id) ?? "";
      return;
    }
    // A deleted schedule's words have nowhere to show: they're said at the top instead, where focus goes.
    if (action === "delete") {
      status.textContent = results.get(schedule.id) ?? "";
      list.querySelector<HTMLElement>("button")?.focus();
      return;
    }
    // The keyboard's place, kept: this schedule's same button, Pause and Resume counting as one (app 7).
    const slot = action === "pause" || action === "resume" ? "toggle" : action;
    list.querySelector<HTMLElement>(`[data-focus="${CSS.escape(`${schedule.id}:${slot}`)}"]`)?.focus();
  }

  function scheduleView(schedule: ScheduleView): HTMLElement {
    const result = element("p", { className: "schedule-result", textContent: results.get(schedule.id) ?? "", attributes: { role: "status" } });
    const actions = element("div", { className: "schedule-actions" });
    const item = element(
      "li",
      { className: "schedule", dataset: { paused: String(schedule.pausedBy !== null) } },
      element("h3", { textContent: schedule.name }),
      element("p", { className: "schedule-what", textContent: schedule.what }),
      element("p", { className: "schedule-status", textContent: schedule.status }),
      ...[schedule.lastRun, schedule.quietToday, schedule.spending].filter((line) => line !== null).map((line) => element("p", { className: "schedule-fact", textContent: line })),
      actions,
      result,
    );
    const press = (label: string, action: ScheduleAction, className = "", slot: string = action) => {
      const made = button(label, () => void act(schedule, action, made), className);
      made.dataset["focus"] = `${schedule.id}:${slot}`;
      return made;
    };
    const confirmDelete = () => {
      const keep = button(said.keep, () => {
        actions.classList.remove("button-pair");
        actions.replaceChildren(...normal());
        actions.querySelector<HTMLElement>(`[data-focus="${CSS.escape(`${schedule.id}:delete`)}"]`)?.focus();
      });
      actions.classList.add("button-pair");
      actions.replaceChildren(element("p", { className: "schedule-confirm", textContent: said.confirmDelete(schedule.name) }), press(said.delete, "delete", "danger", "confirm-delete"), keep);
      // The safe choice first: a second Enter keeps the schedule (step 3's review, app 12).
      keep.focus();
    };
    const normal = () => {
      const remove = button(said.delete, confirmDelete);
      remove.dataset["focus"] = `${schedule.id}:delete`;
      return [
        schedule.pausedBy === null ? press(said.pause, "pause", "", "toggle") : press(said.resume, "resume", "primary", "toggle"),
        schedule.pausedBy === null ? press(said.runNow, "run_now") : null,
        schedule.hasCheck ? press(said.checkOnly, "check_only") : null,
        remove,
      ].filter((each) => each !== null);
    };
    actions.replaceChildren(...normal());
    return item;
  }

  return {
    async open(): Promise<void> {
      results.clear();
      // Named for a screen reader by its heading (step 3's review, app 9).
      dialog.setAttribute("aria-labelledby", "schedules-title");
      dialog.replaceChildren(
        element(
          "div",
          { className: "settings" },
          element("header", { className: "settings-header" }, element("h2", { id: "schedules-title", textContent: said.title, tabIndex: -1, className: "screen-heading" }), button(words.settings.done, () => dialog.close(), "primary")),
          element("section", { className: "settings-section" }, status, list),
        ),
      );
      if (!dialog.open) dialog.showModal();
      dialog.querySelector<HTMLElement>("#schedules-title")?.focus();
      await load();
    },
  };
}
