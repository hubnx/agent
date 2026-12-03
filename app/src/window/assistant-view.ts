// Settings › Your assistant (docs/decisions/v1-step3.md › 3b): its name (with a name from OpenClaw offered), its picture
// (eight drawn ones or the person's own), how it talks (three ways written into SOUL.md, its own way, or Edit), and for
// Telegram, how to give the bot the same picture. Each choice saves as it's made, one after another, and says so; a
// way of talking the person edited by hand in SOUL.md is replaced only with their yes.
import type { Assistant, AssistantPicture, DrawnPicture, Tone } from "@surehand/core/running";
import type { AppSettings, SurehandBridge } from "../shared/protocol.ts";
import { words } from "../shared/words.ts";
import { drawnPictureUrls, pictureUrlOf, showAssistant } from "./assistant.ts";
import { button, element, withFocus } from "./dom.ts";
import { radioGroup } from "./radio-group.ts";

const said = words.settings;
const drawn = Object.keys(drawnPictureUrls) as DrawnPicture[];

export type AssistantSectionOptions = {
  readonly surehand: SurehandBridge;
  readonly app: AppSettings;
  readonly telegramConnected: boolean;
  readonly section: (title: string, ...rows: (Node | null)[]) => HTMLElement;
  readonly feedback: () => { readonly line: HTMLElement; say(text: string, kind: "saved" | "failed"): void };
  readonly fail: (error: unknown) => string;
};

export async function assistantSection(options: AssistantSectionOptions): Promise<HTMLElement> {
  const { surehand, feedback, fail } = options;
  const state = await surehand.request({ method: "assistant" });
  let current = state.assistant;
  let ownPicture = options.app.ownPicture;
  let toneEdited = state.tone === "edited";
  const saved = feedback();
  const holder = element("div", { className: "assistant-settings" });
  // One change after another, each built from the last one's result: a name typed, then a picture clicked, can't put
  // the old name back (step 3's review, app 2).
  let changes: Promise<unknown> = Promise.resolve();

  /** Saves a change made to the latest choices; "edited" when SOUL.md's way of talking was edited by hand and kept. */
  function change(update: (now: Assistant) => Assistant, replaceEdited = false): Promise<"done" | "edited" | "failed"> {
    const result = changes.then(async (): Promise<"done" | "edited" | "failed"> => {
      const next = update(current);
      try {
        const answer = await surehand.request({ method: "change_assistant", assistant: next, replaceEdited });
        if (answer.kind === "edited_by_you") return "edited";
        // A new way of talking written, or the person's edit replaced with their yes: SOUL.md's part is as set again.
        if (replaceEdited || next.tone !== current.tone) toneEdited = false;
        current = next;
        showAssistant({ name: next.name, pictureUrl: pictureUrlOf(next, ownPicture) });
        saved.say(words.settings.saved, "saved");
        return "done";
      } catch (error) {
        saved.say(fail(error), "failed");
        return "failed";
      }
    });
    changes = result;
    return result;
  }

  /** Draws the section again, with the keyboard's place kept: the control that had focus has it again (app 7). */
  function draw(): void {
    const focused = (document.activeElement as HTMLElement | null)?.dataset["focus"] ?? null;
    holder.replaceChildren(nameRow(), pictureRow(), toneRow(), telegramRow() ?? "", saved.line);
    if (focused) holder.querySelector<HTMLElement>(`[data-focus="${focused}"]`)?.focus();
  }

  function nameRow(): HTMLElement {
    const input = element("input", { type: "text", id: "assistant-name", value: current.name, maxLength: 40, autocomplete: "off", spellcheck: false, dataset: { focus: "name" } });
    // A name that can't be kept puts the saved one back, so the field never shows what isn't saved (app 18).
    input.addEventListener("change", () => void change((now) => ({ ...now, name: input.value.trim() })).then((result) => (result === "done" ? draw() : (input.value = current.name))));
    const suggestion = state.suggestion && state.suggestion.name !== current.name ? state.suggestion : null;
    return element(
      "div",
      { className: "settings-field" },
      element("label", { className: "settings-label", htmlFor: "assistant-name", textContent: said.assistantName }),
      input,
      element("p", { className: "settings-help", textContent: said.assistantNameHelp }),
      suggestion
        ? element("p", { className: "assistant-suggestion" }, element("span", { textContent: said.suggestedName(suggestion.from, suggestion.name) }), withFocus(button(said.useIt, () => void change((now) => ({ ...now, name: suggestion.name })).then(draw), "link"), "use-suggestion"))
        : null,
    );
  }

  function pictureRow(): HTMLElement {
    const choices: { readonly key: string; readonly picture: AssistantPicture; readonly url: string; readonly label: string }[] = [
      ...drawn.map((id) => ({ key: id, picture: { kind: "drawn", id } as const, url: drawnPictureUrls[id], label: said.pictureNames[id] })),
      ...(ownPicture ? [{ key: "own", picture: { kind: "own" } as const, url: ownPicture, label: said.pictureNames.own }] : []),
    ];
    const chosen = (picture: AssistantPicture) => (picture.kind === "own" ? current.picture.kind === "own" : current.picture.kind === "drawn" && current.picture.id === picture.id);
    const own = withFocus(
      button(said.ownPicture, () => {
        void surehand
          .app({ method: "choose_picture" })
          .then(async (chose) => {
            // The dialog closed without one: nothing changes (app 5).
            if (!chose) return;
            ownPicture = (await surehand.appSettings()).ownPicture;
            if (ownPicture) await change((now) => ({ ...now, picture: { kind: "own" } }));
            draw();
          })
          .catch((error: unknown) => saved.say(fail(error), "failed"));
      }),
      "own-picture",
    );
    return element(
      "div",
      { className: "settings-field" },
      element("p", { className: "settings-label", id: "assistant-picture-label", textContent: said.picture }),
      radioGroup(
        { className: "assistant-pictures", labelledBy: "assistant-picture-label" },
        choices.map((choice) => ({
          key: `picture-${choice.key}`,
          checked: chosen(choice.picture),
          label: choice.label,
          className: "assistant-picture-choice",
          content: element("img", { src: choice.url, alt: "" }),
          choose: () => void change((now) => ({ ...now, picture: choice.picture })).then(draw),
        })),
      ),
      element("div", { className: "settings-actions" }, own),
    );
  }

  function toneRow(): HTMLElement {
    const confirm = element("div", { className: "assistant-confirm button-pair" });
    const pick = (tone: Tone | null) =>
      void change((now) => ({ ...now, tone })).then((result) => {
        if (result !== "edited") return draw();
        const name = said.tones[tone ?? "none"];
        const keep = withFocus(button(said.keepMine, () => (confirm.replaceChildren(), holder.querySelector<HTMLElement>(`[data-focus="tone-${tone ?? "none"}"]`)?.focus())), "keep-mine");
        confirm.replaceChildren(
          element("p", { textContent: said.replaceEdited(name) }),
          // Only a replace that saved clears the note: a failed one leaves the person's edit, and says so (app 19).
          button(said.replace, () => void change((now) => ({ ...now, tone }), true).then((done) => done === "done" && ((toneEdited = false), draw())), "primary"),
          keep,
        );
        keep.focus();
      });
    const tones: (Tone | null)[] = [null, "plain", "warm", "detailed"];
    return element(
      "div",
      { className: "settings-field" },
      element("p", { className: "settings-label", id: "assistant-tone-label", textContent: said.howItTalks }),
      radioGroup(
        { className: "assistant-tones", labelledBy: "assistant-tone-label" },
        tones.map((tone) => ({ key: `tone-${tone ?? "none"}`, checked: current.tone === tone, label: said.tones[tone ?? "none"], className: "assistant-tone", content: said.tones[tone ?? "none"], choose: () => pick(tone) })),
      ),
      toneEdited ? element("p", { className: "settings-help", textContent: said.editedByYou }) : null,
      confirm,
      personaRow(),
      element("p", { className: "settings-help", textContent: said.toneHelp }),
      element("div", { className: "settings-actions" }, withFocus(button(said.editPersona, () => void surehand.app({ method: "edit_persona" }).catch((error: unknown) => saved.say(fail(error), "failed"))), "edit-persona")),
    );
  }

  /** Hermes's persona offered (v1-step4.md › 4b): brought into SOUL.md on "Use it", the person's own lines replaced only with their yes. */
  function personaRow(): HTMLElement | null {
    const persona = state.persona;
    if (!persona) return null;
    const asking = element("div", { className: "assistant-confirm button-pair" });
    const use = (replaceOwn: boolean) =>
      void surehand.request({ method: "use_persona", replaceOwn }).then(
        (result) => {
          if (result === "has_own") {
            const keep = withFocus(button(said.keepMine, () => asking.replaceChildren()), "keep-own");
            asking.replaceChildren(element("p", { textContent: said.replaceOwn(persona.from) }), button(said.replace, () => use(true), "primary"), keep);
            keep.focus();
            return;
          }
          asking.replaceChildren();
          saved.say(said.personaUsed(persona.from), "saved");
        },
        (error: unknown) => saved.say(fail(error), "failed"),
      );
    return element("div", { className: "assistant-persona" }, element("p", { className: "assistant-suggestion" }, element("span", { textContent: said.suggestedPersona(persona.from, persona.start) }), withFocus(button(said.useIt, () => use(false), "link"), "use-persona")), asking);
  }

  /** For BotFather: the chosen picture drawn as a PNG, saved where the person picks. */
  async function savePicture(): Promise<void> {
    const image = new Image();
    image.src = pictureUrlOf(current, ownPicture);
    await image.decode();
    const canvas = element("canvas", { width: 512, height: 512 });
    canvas.getContext("2d")?.drawImage(image, 0, 0, 512, 512);
    await surehand.app({ method: "save_picture", png: canvas.toDataURL("image/png"), name: current.name });
  }

  function telegramRow(): HTMLElement | null {
    if (!options.telegramConnected) return null;
    return element(
      "div",
      { className: "settings-field" },
      element("p", { className: "settings-help", textContent: said.botPicture }),
      element("div", { className: "settings-actions" }, withFocus(button(said.savePicture, () => void savePicture().catch((error: unknown) => saved.say(fail(error), "failed"))), "save-picture")),
    );
  }

  draw();
  showAssistant({ name: current.name, pictureUrl: pictureUrlOf(current, ownPicture) });
  return options.section(said.assistantTitle, holder);
}
