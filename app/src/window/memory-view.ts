// The Memory screen (docs/decisions/v1-step4.md › 4c), a sheet of its own from the header: everything hubnx Agent
// remembers, each line with who wrote it, when and where from (core/src/memory/view.ts); edit and forget, line by line,
// a forget undoable for 30 days; SOUL.md's persona as its own part; the changes, newest first, each with Undo; and at its
// foot, "Bring in from another assistant".
import type { MemoryLineFile, MemoryLineView, MemoryView } from "@surehand/core/memory";
import type { FoundCopyView, KeptRow, MemoryLineChange, SurehandBridge } from "../shared/protocol.ts";
import { words } from "../shared/words.ts";
import { button, element, withFocus } from "./dom.ts";

const said = words.memory;

export type MemorySheetOptions = {
  readonly surehand: SurehandBridge;
  /** That day's Log, where a line hubnx Agent wrote came from. */
  readonly openLog: (day: string) => void;
  readonly openImports: () => void;
  /** Settings › Your assistant, where the assistant's name and way of talking are set. */
  readonly openSettings: () => void;
  /** "Delete those too" edited the conversation: the window shows it again as it is now. */
  readonly conversationEdited: () => void;
};

export function memoryView(dialog: HTMLDialogElement, options: MemorySheetOptions) {
  const { surehand } = options;
  const status = element("div", { className: "memory-status", attributes: { role: "status" } });
  const body = element("div", { className: "memory-body" });
  // Which line is being edited, by its file and words, or which file a line is being added to; kept across a redraw.
  let editing: { readonly file: MemoryLineFile; readonly text: string } | null = null;
  let adding: MemoryLineFile | null = null;

  const failed = (error: unknown) => say(error instanceof Error ? error.message : String(error));
  function say(text: string, undo?: { readonly id: string }): void {
    status.replaceChildren(element("p", { textContent: text }), undo ? button(said.undo, () => void undoChange(undo.id), "link") : "");
  }

  /** Draws the sheet again; `focusOn`: the control to give the keyboard to (a line just saved), else the one that had it. */
  async function draw(focusOn: string | null = null): Promise<void> {
    let view: MemoryView & { readonly kept: readonly KeptRow[] };
    try {
      view = await surehand.request({ method: "memory" });
    } catch (error) {
      failed(error);
      return;
    }
    const focused = focusOn ?? (document.activeElement as HTMLElement | null)?.dataset["focus"] ?? null;
    body.replaceChildren(
      element("p", { className: "settings-help", textContent: said.intro }),
      view.recordUnreadable ? element("p", { className: "settings-warning", textContent: said.recordUnreadable }) : "",
      ...view.files.map((file) =>
        element(
          "section",
          { className: "settings-section memory-file", dataset: { file: file.file } },
          element("h3", { textContent: file.title }),
          element("p", { className: "import-from memory-room", textContent: file.unreadable ? file.file : `${file.file} · ${file.room}` }),
          file.unreadable
            ? element("p", { className: "settings-warning", textContent: said.unreadable(file.file) })
            : file.lines.length === 0
              ? element("p", { className: "settings-help", textContent: said.empty })
              : element("ul", { className: "memory-lines" }, ...file.lines.map((line) => lineView(file.file, line))),
          file.unreadable ? null : addView(file.file),
        ),
      ),
      notesView(view.notes),
      personaView(view.persona),
      keptView(view.kept),
      changesView(view),
      element("section", { className: "settings-section" }, element("h3", { textContent: words.imports.title }), element("p", { className: "settings-help", textContent: words.imports.intro }), element("div", { className: "settings-actions" }, button(words.imports.open, () => (dialog.close(), options.openImports())))),
    );
    if (focused) body.querySelector<HTMLElement>(`[data-focus="${CSS.escape(focused)}"]`)?.focus();
  }

  function lineView(file: MemoryLineFile, line: MemoryLineView): HTMLElement {
    const key = `${file}:${line.text}`;
    if (editing && editing.file === file && editing.text === line.text) {
      const input = element("input", { type: "text", value: line.text, className: "memory-edit", attributes: { "aria-label": said.editLabel } });
      // The same words aren't a change: nothing is saved, and the line keeps its story (step 4's review, memory 3).
      const save = () => (input.value.trim() === line.text ? void cancel() : void change(file, { kind: "replace", old: line.text, new: input.value.trim() }, null));
      fieldKeys(input, save, () => void cancel());
      const cancel = async () => {
        editing = null;
        await draw(`edit:${key}`);
      };
      queueMicrotask(() => input.focus());
      return element("li", { className: "memory-line" }, input, element("div", { className: "settings-actions button-pair" }, button(said.save, save, "primary"), button(said.cancel, () => void cancel())));
    }
    const source = line.source;
    const story = element("span", { className: "import-from" }, element("span", { textContent: [line.who, line.when].filter(Boolean).join(" · ") }));
    if (source?.kind === "log") story.append(" · ", button(said.showInLog, () => (dialog.close(), options.openLog(source.day)), "link"));
    if (source?.kind === "imports") story.append(" · ", button(said.showImports, () => (dialog.close(), options.openImports()), "link"));
    return element(
      "li",
      { className: "memory-line" },
      element("span", { className: "memory-words", textContent: line.text }),
      story,
      element(
        "div",
        { className: "memory-actions" },
        withFocus(button(said.edit, () => ((editing = { file, text: line.text }), (adding = null), void draw()), "link"), `edit:${key}`),
        withFocus(button(said.forget, () => void change(file, { kind: "remove", line: line.text }, line.text), "link"), `forget:${key}`),
      ),
    );
  }

  /** "Add a line" (v1-step4.md › Decided 4): a field in place, saved as the person's own line. */
  function addView(file: MemoryLineFile): HTMLElement {
    if (adding !== file) return element("div", { className: "memory-actions" }, withFocus(button(said.addLine, () => ((adding = file), (editing = null), void draw()), "link"), `add:${file}`));
    const input = element("input", { type: "text", className: "memory-edit", attributes: { "aria-label": said.addLabel } });
    const save = () => (input.value.trim() === "" ? say(said.emptyAdd) : void change(file, { kind: "add", line: input.value.trim() }, null));
    const cancel = () => ((adding = null), void draw(`add:${file}`));
    fieldKeys(input, save, cancel);
    queueMicrotask(() => input.focus());
    return element("div", { className: "memory-add" }, input, element("div", { className: "settings-actions button-pair" }, button(said.save, save, "primary"), button(said.cancel, cancel)));
  }

  async function change(file: MemoryLineFile, lineChange: MemoryLineChange, forgotten: string | null): Promise<void> {
    if (lineChange.kind === "replace" && lineChange.new === "") return say(said.emptyLine);
    try {
      const result = await surehand.request({ method: "memory_change", file, change: lineChange });
      if (result.kind === "refused") return say(result.reason);
      editing = null;
      adding = null;
      const saved = lineChange.kind === "replace" ? lineChange.new : lineChange.kind === "add" ? lineChange.line : null;
      await draw(saved === null ? null : `edit:${file}:${saved}`);
      if (forgotten !== null) {
        say(said.forgotten(result.until ?? ""), { id: result.changeId });
        status.querySelector<HTMLElement>("button")?.focus();
        await offerCopies(forgotten);
      } else say(said.saved);
    } catch (error) {
      failed(error);
    }
  }

  /**
   * Where else the forgotten line still is (v1-step4.md › Decided 2): "Also in 3 past conversations · Show",
   * each copy ticked, then "Delete those too" after saying it can't be undone. Nothing goes unseen.
   */
  async function offerCopies(line: string): Promise<void> {
    let copies: Awaited<ReturnType<typeof surehand.request<"memory_copies">>>;
    try {
      copies = await surehand.request({ method: "memory_copies", line });
    } catch (error) {
      return failed(error);
    }
    if (copies.notSearched.length > 0) status.append(element("p", { className: "memory-also settings-help", textContent: said.notSearched(copies.notSearched) }));
    if (copies.found.length === 0) return;
    const list = element("div", { className: "memory-copies", hidden: true });
    const toggle = button(said.show, () => {
      list.hidden = !list.hidden;
      toggle.textContent = list.hidden ? said.show : said.hide;
    }, "link");
    status.append(element("p", { className: "memory-also" }, element("span", { textContent: said.alsoIn(copies.words) }), " ", toggle));
    // A file that would go whole starts unticked: the person ticks it themselves (step 4's review, F10).
    const boxes = copies.found.map((copy) => ({ copy, box: element("input", { type: "checkbox", id: `copy-${copy.id}`, checked: copy.startsTicked }) }));
    const confirm = element("div", { className: "memory-confirm" });
    const ask = () => {
      const ticked = boxes.filter(({ box }) => box.checked).map(({ copy }) => copy.id);
      if (ticked.length === 0) return confirm.replaceChildren(element("p", { textContent: said.noneTicked }));
      const cancel = button(said.cancel, () => confirm.replaceChildren());
      confirm.replaceChildren(
        element("p", { textContent: said.confirmDelete(ticked.length) }),
        copies.chats.length > 0 ? element("p", { className: "settings-help", textContent: said.chatsStay(copies.chats) }) : "",
        element("div", { className: "settings-actions button-pair" }, button(said.deleteNow, () => void deleteCopies(line, ticked), "danger"), cancel),
      );
      cancel.focus();
    };
    list.append(
      element("ul", { className: "memory-copy-list" }, ...boxes.map(({ copy, box }) => copyRow(copy, box))),
      element("div", { className: "settings-actions" }, button(said.deleteToo, ask)),
      confirm,
    );
    status.append(list);
  }

  function copyRow(copy: FoundCopyView, box: HTMLInputElement): HTMLElement {
    return element("li", {}, box, element("label", { htmlFor: box.id }, element("span", { className: "memory-words", textContent: copy.sentence }), element("span", { className: "import-from", textContent: [copy.where, copy.when].filter(Boolean).join(" · ") })));
  }

  async function deleteCopies(line: string, ids: readonly string[]): Promise<void> {
    try {
      const done = await surehand.request({ method: "memory_delete_copies", line, ids });
      options.conversationEdited();
      await draw();
      say(done);
    } catch (error) {
      failed(error);
    }
  }

  async function undoChange(id: string): Promise<void> {
    try {
      const result = await surehand.request({ method: "memory_undo", id });
      if (result.kind === "refused") return say(result.reason);
      await draw();
      say(said.undone);
    } catch (error) {
      failed(error);
    }
  }

  /** Notes (decision 6): each day collapsed, newest first; its lines edited and forgotten like memory's. */
  function notesView(notes: MemoryView["notes"]): HTMLElement | string {
    if (notes.length === 0) return "";
    return element(
      "section",
      { className: "settings-section memory-notes" },
      element("h3", { textContent: said.notesTitle }),
      element("p", { className: "settings-help", textContent: said.notesHelp }),
      ...notes.map((day) => {
        const open = editing !== null && editing.file === day.file;
        const details = element("details", { className: "import-details memory-day", open, dataset: { file: day.file } }, element("summary", { textContent: `${day.title} · ${said.noteCount(day.lines.length)}` }), element("ul", { className: "memory-lines" }, ...day.lines.map((line) => lineView(day.file, line))));
        return details;
      }),
    );
  }

  /** Kept to search (decision 6): one row per import, with Remove after saying it can't be undone. */
  function keptView(kept: readonly KeptRow[]): HTMLElement | string {
    if (kept.length === 0) return "";
    return element(
      "section",
      { className: "settings-section memory-kept" },
      element("h3", { textContent: said.keptTitle }),
      element("p", { className: "settings-help", textContent: said.keptHelp }),
      element(
        "ul",
        { className: "memory-lines" },
        ...kept.map((row) => {
          const asking = element("div", { className: "memory-confirm" });
          const remove = button(said.remove, () => {
            const cancel = button(said.cancel, () => asking.replaceChildren());
            asking.replaceChildren(element("p", { textContent: said.confirmRemove(row.title) }), element("div", { className: "settings-actions button-pair" }, button(said.remove, () => void removeKept(row.id), "danger"), cancel));
            cancel.focus();
          }, "link");
          return element("li", { className: "memory-line", dataset: { kept: row.id } }, element("span", { className: "memory-words", textContent: `${row.title} · ${row.what}` }), element("span", { className: "import-from", textContent: row.when }), element("div", { className: "memory-actions" }, remove), asking);
        }),
      ),
    );
  }

  async function removeKept(id: string): Promise<void> {
    try {
      const done = await surehand.request({ method: "memory_remove_kept", id });
      await draw();
      say(done);
    } catch (error) {
      failed(error);
    }
  }

  function personaView(persona: MemoryView["persona"]): HTMLElement {
    return element(
      "section",
      { className: "settings-section memory-persona" },
      element("h3", { textContent: said.personaTitle }),
      element("p", { className: "import-from memory-room", textContent: "SOUL.md" }),
      persona.fromSettings ? element("p", { className: "settings-help" }, element("span", { textContent: said.fromSettings }), " ", button(said.openSettings, () => (dialog.close(), options.openSettings()), "link")) : null,
      persona.own ? element("pre", { className: "memory-persona-text", textContent: persona.own }) : element("p", { className: "settings-help", textContent: said.noPersona }),
      element("div", { className: "settings-actions" }, button(words.settings.editPersona, () => void surehand.app({ method: "edit_persona" }).catch(failed))),
    );
  }

  function changesView(view: MemoryView): HTMLElement {
    return element(
      "details",
      { className: "import-details memory-changes" },
      element("summary", { textContent: `${said.changes} (${view.changeCount.toLocaleString("en")})` }),
      view.changes.length === 0
        ? element("p", { className: "settings-help", textContent: said.noChanges })
        : element(
            "ul",
            { className: "memory-change-list" },
            ...view.changes.map((each) =>
              element(
                "li",
                { dataset: { change: each.id } },
                element("span", { className: "memory-words", textContent: each.words }),
                element("span", { className: "import-from", textContent: [each.file, each.when, each.until ? said.undoUntil(each.until) : null, each.undo === "undone" ? said.wasUndone : null].filter(Boolean).join(" · ") }),
                each.undo === "offered" ? withFocus(button(said.undo, () => void undoChange(each.id), "link"), `undo:${each.id}`) : null,
              ),
            ),
          ),
    );
  }

  return {
    async open(): Promise<void> {
      editing = null;
      adding = null;
      status.replaceChildren();
      dialog.setAttribute("aria-labelledby", "memory-title");
      dialog.replaceChildren(
        element(
          "div",
          { className: "settings" },
          element("header", { className: "settings-header" }, element("h2", { id: "memory-title", textContent: said.title, tabIndex: -1, className: "screen-heading" }), button(words.settings.done, () => dialog.close(), "primary")),
          status,
          body,
        ),
      );
      if (!dialog.open) dialog.showModal();
      dialog.querySelector<HTMLElement>("#memory-title")?.focus();
      await draw();
    },
  };
}

/**
 * A field's keys: Enter saves once a composition (Japanese, Chinese input) has ended, never mid-word; Escape closes
 * the field and stops there, never closing the whole sheet (step 4's review, memory 11 and 12).
 */
function fieldKeys(input: HTMLInputElement, save: () => void, cancel: () => void): void {
  input.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && !event.isComposing) {
      event.preventDefault();
      save();
    }
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      cancel();
    }
  });
}
