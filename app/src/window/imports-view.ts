// Bring in from another assistant (docs/decisions/v1-step4.md › 4a), a sheet like Settings: the sources (found on this
// computer, or given: ChatGPT's export, any assistant's memory pasted), the preview as a checklist in the core's own
// words (core/src/imports/preview.ts › previewView), each key asked about once more, what came of each item, and the
// imports made with Undo. Nothing is changed until "Bring in"; the other app's files never are.
import type { PreviewView, SourceName } from "@surehand/core/imports";
import type { ImportKey, ImportResult, ImportSourceView, SurehandBridge } from "../shared/protocol.ts";
import { words } from "../shared/words.ts";
import { button, element } from "./dom.ts";

const said = words.imports;

export function importsView(dialog: HTMLDialogElement, options: { readonly surehand: SurehandBridge }) {
  const { surehand } = options;
  const status = element("p", { className: "settings-help", attributes: { role: "status" } });
  const body = element("div", { className: "imports-body" });

  function show(...rows: (Node | null)[]): void {
    body.replaceChildren(...rows.filter((row): row is Node => row !== null));
    status.textContent = "";
    dialog.querySelector<HTMLElement>("#imports-title")?.focus();
  }
  const failed = (error: unknown) => (status.textContent = error instanceof Error ? error.message : String(error));

  async function sources(): Promise<void> {
    const [found, past] = await Promise.all([surehand.request({ method: "import_sources" }), surehand.request({ method: "imports" })]);
    show(
      element("p", { className: "settings-help", textContent: said.intro }),
      element("ul", { className: "import-sources" }, ...found.map(sourceView)),
      past.length === 0
        ? null
        : element(
            "section",
            { className: "settings-section" },
            element("h3", { textContent: said.past }),
            element(
              "ul",
              { className: "import-past" },
              ...past.map((row) =>
                element(
                  "li",
                  {},
                  element("span", { textContent: `${row.title} · ${capitalized(row.when)} · ${row.broughtIn !== null && row.state === "applied" ? said.broughtIn(row.broughtIn) : said.states[row.state]}` }),
                  row.state === "applied" ? undoButton(row.id) : null,
                  row.state === "stopped" ? button(said.finish, () => void finish(row.id), "primary") : null,
                ),
              ),
            ),
          ),
    );
  }

  function sourceView(source: ImportSourceView): HTMLElement {
    const how = source.how;
    // A heading starts with a capital: "An assistant's memory".
    const rows: (Node | null)[] = [element("h3", { textContent: source.title.charAt(0).toUpperCase() + source.title.slice(1) })];
    if (how.kind === "found") rows.push(element("p", { className: "settings-help", textContent: said.found(how.where) }), button(said.look, () => void preview(source.source), "primary"));
    if (how.kind === "missing") rows.push(element("p", { className: "settings-help", textContent: said.notFoundAt(how.looked) }), button(said.chooseFolder, () => void surehand.app({ method: "choose_import_file", source: source.source }).then((chose) => (chose ? sources() : undefined), failed)));
    if (how.kind === "file") {
      rows.push(
        element("p", { className: "settings-help", textContent: said.exportHelp }),
        button(said.chooseExport, () => void surehand.app({ method: "choose_import_file", source: "chatgpt" }).then((chose) => (chose ? preview("chatgpt") : undefined), failed)),
      );
    }
    if (how.kind === "paste") {
      const answer = element("textarea", { id: "import-paste", rows: 5 });
      // Selecting text in a scrolling box is fiddly, and this is the step most people switching take (4a's review).
      const copy = button(said.copyQuestion, () =>
        void surehand.app({ method: "copy_text", text: how.question }).then(() => {
          copy.textContent = said.copied;
          setTimeout(() => (copy.textContent = said.copyQuestion), 2_000);
        }, failed),
      );
      rows.push(
        element("p", { className: "settings-help", textContent: said.pasteHelp }),
        element("pre", { className: "import-question", textContent: how.question }),
        element("div", { className: "settings-actions" }, copy),
        element("label", { className: "settings-label", htmlFor: "import-paste", textContent: said.pasteLabel }),
        answer,
        button(said.look, () => void preview("memory", answer.value)),
      );
    }
    return element("li", { className: "import-source", dataset: { source: source.source } }, ...rows);
  }

  async function preview(source: SourceName, pasted?: string): Promise<void> {
    show(element("p", { className: "settings-help", textContent: said.reading }));
    let made: Awaited<ReturnType<typeof surehand.request<"import_preview">>>;
    try {
      made = await surehand.request({ method: "import_preview", source, ...(pasted !== undefined ? { pasted } : {}) });
    } catch (error) {
      await sources();
      failed(error);
      return;
    }
    checklist(made.id, made.view, made.keys);
  }

  /** `ticked`: the boxes as the person left them, when they came Back from a key's question (step 4's review, I6). */
  function checklist(id: string, view: PreviewView, keys: readonly ImportKey[], ticked: ReadonlySet<string> | null = null): void {
    const boxes = new Map<string, HTMLInputElement>();
    const go = button(said.bringIn(0), () => {
      const ticked = [...boxes].filter(([, box]) => box.checked).map(([itemId]) => itemId);
      const keysTicked = keys.filter((key) => ticked.includes(key.id) && !key.alreadyKept);
      if (keysTicked.length > 0) askKeys(id, ticked, keysTicked, () => checklist(id, view, keys, new Set(ticked)));
      else void apply(id, ticked, []);
    }, "primary");
    const count = () => (go.textContent = said.bringIn([...boxes.values()].filter((box) => box.checked).length));
    const sections = view.sections.map((section) =>
      element(
        "section",
        { className: "settings-section import-section" },
        element("h3", { textContent: section.title }),
        element("p", { className: "settings-help", textContent: section.note }),
        section.room ? element("p", { className: "settings-help", textContent: section.room }) : null,
        element(
          "ul",
          { className: "import-items" },
          ...section.items.map((item) => {
            const box = element("input", { type: "checkbox", id: `import-${item.id}`, checked: ticked ? ticked.has(item.id) : item.ticked });
            box.addEventListener("change", count);
            boxes.set(item.id, box);
            return element(
              "li",
              {},
              box,
              element("label", { htmlFor: `import-${item.id}` }, element("span", { className: "import-words", textContent: item.words }), element("span", { className: "import-from", textContent: item.from }), item.why ? element("span", { className: "import-why", textContent: said.startsUnticked(item.why) }) : null),
            );
          }),
        ),
      ),
    );
    count();
    show(
      element("h3", { className: "import-title", textContent: view.title }),
      element("p", { className: "settings-help", textContent: view.made }),
      element("p", { className: "settings-help", textContent: said.tickHelp }),
      ...sections,
      view.leftBehind.length === 0
        ? null
        : element("details", { className: "import-details" }, element("summary", { textContent: `${said.leftBehind} (${view.leftBehind.length})` }), element("p", { className: "settings-help", textContent: said.leftBehindNote }), element("ul", {}, ...view.leftBehind.map((left) => element("li", { textContent: `${left.what}: ${left.why}` })))),
      element(
        "section",
        { className: "settings-section" },
        element("h3", { textContent: said.filesRead }),
        element("p", { className: "settings-help", textContent: view.files.summary }),
        view.files.notCopied ? element("p", { className: "settings-help", textContent: view.files.notCopied }) : null,
        ...view.files.unreadable.map((line) => element("p", { className: "settings-warning", textContent: line })),
        view.alreadyImported ? element("p", { className: "settings-help", textContent: view.alreadyImported }) : null,
        element("details", { className: "import-details" }, element("summary", { textContent: said.showFiles }), element("ul", { className: "import-files" }, ...view.files.all.map((file) => element("li", { textContent: `${file.path} · ${file.kept}${file.note ? ` (${file.note})` : ""}` })))),
      ),
      element("div", { className: "settings-actions button-pair" }, go, button(said.back, () => void sources())),
    );
  }

  /** Each key found and ticked, asked about once more before anything is applied, as the command asks. */
  function askKeys(id: string, ticked: readonly string[], keys: readonly ImportKey[], back: () => void): void {
    const yes = new Set<string>();
    const asked = (index: number): void => {
      const key = keys[index];
      if (!key) return void apply(id, ticked, [...yes]);
      show(
        element("h3", { className: "import-title", textContent: keys.length > 1 ? `${said.keysTitle} · ${said.keyCount(index + 1, keys.length)}` : said.keysTitle }),
        element("p", { className: "settings-value import-key", textContent: key.label }),
        key.note ? element("p", { className: "settings-warning", textContent: key.note }) : null,
        element("p", { className: "import-key-question", textContent: said.keepKey }),
        element("div", { className: "settings-actions button-pair" }, button(said.keep, () => (yes.add(key.id), asked(index + 1)), "primary"), button(said.dontKeep, () => asked(index + 1))),
        element("div", { className: "settings-actions" }, button(said.back, back, "link")),
      );
    };
    asked(0);
  }

  /** Undo, pressed once: the button waits while it runs (step 4's review, I9). */
  function undoButton(id: string): HTMLButtonElement {
    const made: HTMLButtonElement = button(said.undo, () => void undo(id, made));
    return made;
  }

  async function finish(id: string): Promise<void> {
    show(element("p", { className: "settings-help", textContent: said.bringing }));
    try {
      outcomes(await surehand.request({ method: "import_finish", id }));
    } catch (error) {
      await sources();
      failed(error);
    }
  }

  async function apply(id: string, ticked: readonly string[], keepKeys: readonly string[]): Promise<void> {
    show(element("p", { className: "settings-help", textContent: said.bringing }));
    let result: ImportResult;
    try {
      result = await surehand.request({ method: "import_apply", id, ticked, keepKeys });
    } catch (error) {
      await sources();
      failed(error);
      return;
    }
    outcomes(result);
  }

  /** What came of an apply: grouped as the preview was, each line in its words; what didn't come over says why (4a's review). */
  function outcomes(result: ImportResult): void {
    const groups = result.view.sections.map((section) =>
      element(
        "section",
        { className: "settings-section" },
        element("h3", { textContent: section.title }),
        section.file ? element("p", { className: "import-from import-file-note", textContent: said.inFile(section.file) }) : null,
        element("ul", { className: "import-outcomes" }, ...section.items.map((item) => element("li", { dataset: { outcome: item.outcome } }, element("span", { className: "import-words", textContent: item.words }), item.note ? element("span", { className: item.outcome === "not_brought_in" ? "import-why" : "import-from", textContent: item.note }) : null))),
      ),
    );
    show(element("p", { className: "settings-value", textContent: result.view.summary }), ...groups, result.note ? element("p", { className: "settings-value", textContent: result.note }) : null, element("div", { className: "settings-actions" }, button(said.past, () => void sources())));
  }

  async function undo(id: string, pressed?: HTMLButtonElement): Promise<void> {
    if (pressed) pressed.disabled = true;
    try {
      const lines = await surehand.request({ method: "import_undo", id });
      await sources();
      status.textContent = lines.join(" ");
    } catch (error) {
      failed(error);
    }
  }

  return {
    async open(): Promise<void> {
      dialog.setAttribute("aria-labelledby", "imports-title");
      dialog.replaceChildren(
        element(
          "div",
          { className: "settings" },
          element("header", { className: "settings-header" }, element("h2", { id: "imports-title", textContent: said.title, tabIndex: -1, className: "screen-heading" }), button(words.settings.done, () => dialog.close(), "primary")),
          status,
          body,
        ),
      );
      if (!dialog.open) dialog.showModal();
      await sources().catch(failed);
    },
  };
}

/** A line as a sentence starts: the core's words ("the schedule …") open lower case, for use inside other sentences. */
function capitalized(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}
