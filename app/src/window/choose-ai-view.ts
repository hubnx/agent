// The first run, and switching AI (docs/decisions/v1-step2.md › 2b): a welcome on the very first open (with any setup
// to bring over), then "Choose the AI hubnx Agent uses": three compact choices side by side, each with what it costs
// (v1-step2.md › Review of 2b, 1: one choice per screen). Your ChatGPT plan starts from its card; a key from an AI
// company, or this computer, opens that choice alone, with its details (the key's monthly limit; Ollama and the model
// chosen by this computer's memory, its size and time said before it downloads; LM Studio's own AIs first when it's
// running: roadmap › Now and next 6). A button that connects or spends never answers Return (v1-step2.md › Notes).
import iconUrl from "../../brand/icon.svg";
import type { AiChoice, AiChoices, KeyedOffer, SurehandBridge, TierOffer } from "../shared/protocol.ts";
import { tierCost, tierName, tierSpeed, words } from "../shared/words.ts";
import { anyModelPicker } from "./any-model-view.ts";
import { button, element } from "./dom.ts";

const said = words.firstRun;

/** A button that takes a click or Space, never a reflex Return. */
function deliberate(label: string, onClick: () => void, className = ""): HTMLButtonElement {
  const made = button(label, onClick, className);
  made.addEventListener("keydown", (event) => {
    if (event.key === "Enter") event.preventDefault();
  });
  return made;
}

function errorLine(): { readonly line: HTMLElement; say(text: string | null): void } {
  const line = element("p", { className: "choose-error", attributes: { role: "alert" } });
  line.hidden = true;
  return {
    line,
    say(text) {
      line.textContent = text ?? "";
      line.hidden = text === null;
    },
  };
}

/**
 * A screen's heading, focused when the screen opens: a screen reader starts there and Tab goes on to its first
 * button, while a mouse-opened window shows no focus ring on a button nobody chose.
 */
function heading(text: string): HTMLHeadingElement {
  return element("h1", { textContent: text, tabIndex: -1, className: "screen-heading" });
}

export type ChooseAiOptions = {
  readonly surehand: SurehandBridge;
  readonly openLink: (url: string) => void;
  /** The first open: the welcome comes first. */
  readonly firstRun: boolean;
  /** Why the AI must be chosen again (its key gone, its sign-in expired). */
  readonly reason: string | null;
  /** From Settings: a switch, which can be canceled, and starts a fresh conversation. */
  readonly switching: { readonly cancel: () => void } | null;
  /** Download progress, as the core sends it (main.ts passes `pull` events on). */
  readonly onPull: (listener: (model: string, completed: number, total: number) => void) => void;
  /** The welcome's "Bring over your OpenClaw setup": the import sheet (v1-step4.md › 4a). */
  readonly bringOver: () => void;
};

export async function chooseAiView(container: HTMLElement, options: ChooseAiOptions): Promise<void> {
  const choices = await options.surehand.request({ method: "ai_choices" });
  if (options.firstRun) welcome(container, choices, () => chooser(container, choices, options), options.bringOver);
  else chooser(container, choices, options);
}

function welcome(container: HTMLElement, choices: AiChoices, next: () => void, bringOver: () => void): void {
  const found = choices.found.openclaw ? "OpenClaw" : choices.found.hermes ? "Hermes" : null;
  const title = heading(words.app.name);
  container.replaceChildren(
    element(
      "section",
      { className: "welcome-screen" },
      element("img", { src: iconUrl, alt: "", width: 72, height: 72 }),
      title,
      element("p", { className: "welcome-line", textContent: said.welcomeLine }),
      element("p", { className: "choose-help", textContent: said.awake }),
      element("div", { className: "welcome-actions" }, deliberate(said.getStarted, next, "primary"), found ? button(said.bringOver(found), bringOver, "quiet") : null),
    ),
  );
  title.focus();
}

type Choice = "plan" | "key" | "computer";

/** `opening`: straight to that choice's details (this computer again, once Ollama is checked for afresh). */
function chooser(container: HTMLElement, choices: AiChoices, options: ChooseAiOptions, opening: Choice | null = null): void {
  const { surehand } = options;
  const busy = (on: boolean) => container.querySelectorAll("button, input, select").forEach((control) => ((control as HTMLButtonElement).disabled = on));
  // A ChatGPT sign-in waits in the browser for minutes: only its own button waits with it, and moving on to another
  // choice ends it, so it can't switch the AI later (step 2's review, app 7). A key or a download locks the screen.
  let movedOn = false;
  const choose = async (choice: AiChoice, error: ReturnType<typeof errorLine>, locking: HTMLButtonElement | null = null) => {
    error.say(null);
    movedOn = false;
    if (locking) locking.disabled = true;
    else busy(true);
    try {
      await surehand.request({ method: "choose_ai", choice });
      // hubnx Agent starts; its state replaces this view.
    } catch (failure) {
      if (locking) locking.disabled = false;
      else busy(false);
      if (!movedOn) error.say(failure instanceof Error ? failure.message : String(failure));
      throw failure;
    }
  };
  const moveOn = () => {
    movedOn = true;
    void surehand.request({ method: "cancel_choice" }).catch(() => undefined);
  };
  const inUse: Choice | null = !options.switching || choices.current === null ? null : choices.current === "chatgpt" ? "plan" : choices.current === "ollama" || choices.current === "lmstudio" ? "computer" : choices.keyed.some((each) => each.route === choices.current) ? "key" : null;
  // Each screen gets its own: one element can't sit on three screens.
  const cancel = () => (options.switching ? element("div", { className: "choose-actions" }, button(said.cancel, () => (moveOn(), options.switching!.cancel()), "quiet")) : null);
  const show = (screen: HTMLElement, focus: HTMLElement) => {
    container.replaceChildren(screen);
    container.closest("main")?.scrollTo({ top: 0 });
    focus.focus();
  };

  // The three choices.
  const planError = errorLine();
  const waiting = element("p", { className: "choose-help", textContent: said.signingIn, attributes: { role: "status" } });
  waiting.hidden = true;
  const recovery = element("div", { className: "choose-actions" });
  recovery.hidden = true;
  const signIn = deliberate(
    said.signIn,
    () => {
      waiting.hidden = false;
      recovery.hidden = true;
      void choose({ kind: "plan" }, planError, signIn).catch((failure: unknown) => {
        waiting.hidden = true;
        if (movedOn) return;
        // The failure path is first-class: another way on, right here (v1-step2.md › Decided 1).
        const copy = button(said.copyWhatHappened, () => void navigator.clipboard.writeText(failure instanceof Error ? failure.message : String(failure)).then(() => (copy.textContent = said.copied)));
        recovery.replaceChildren(button(said.useKeyInstead, () => openKey()), button(said.useComputerInstead, () => openComputer()), copy);
        recovery.hidden = false;
      });
    },
    "primary",
  );
  const option = (which: Choice, title: string, cost: string, line: string, action: HTMLButtonElement) =>
    element(
      "article",
      { className: "choose-card choose-option" },
      element("h2", { textContent: title }),
      element("p", { className: "choose-cost", textContent: cost }),
      element("p", { className: "choose-help", textContent: line }),
      element("div", { className: "choose-option-action" }, inUse === which ? element("p", { className: "choose-in-use", textContent: said.inUse }) : null, action),
    );
  const title = heading(said.chooseTitle);
  const choicesScreen = element(
    "section",
    { className: "choose-screen" },
    title,
    element("p", { className: "choose-help", textContent: options.switching ? said.switchingNote : said.chooseLine }),
    options.reason ? element("p", { className: "choose-reason", textContent: options.reason }) : null,
    // The sign-in's waiting line and its failure, above the choices, so they're seen at every width.
    waiting,
    planError.line,
    recovery,
    element(
      "div",
      { className: "choose-options" },
      option("plan", said.planTitle, said.planCost, said.planLine, signIn),
      option("key", said.keyTitle, said.keyCost, said.keyLine, button(said.useKey, () => openKey())),
      option("computer", said.computerTitle, said.computerCost, said.computerLine, button(said.useComputer, () => openComputer())),
    ),
    cancel(),
  );

  /** One choice, alone, with its details in one card or more; "All choices" goes back. */
  const detail = (detailTitle: string, line: string, cards: readonly (Node | null)[]) => {
    const back = button(`← ${said.allChoices}`, () => show(choicesScreen, title), "quiet back");
    const own = heading(detailTitle);
    return { screen: element("section", { className: "choose-screen" }, element("div", { className: "choose-actions" }, back), own, element("p", { className: "choose-help", textContent: line }), ...cards, cancel()), heading: own };
  };
  const card = (...body: (Node | null)[]) => element("article", { className: "choose-card" }, ...body);

  // A key from an AI company.
  const keyError = errorLine();
  const company = element("select", { id: "choose-company" }, ...choices.keyed.map((each: KeyedOffer) => element("option", { value: each.route, textContent: each.company, selected: each.route === choices.current })));
  const chosen = () => choices.keyed.find((each) => each.route === company.value)!;
  // Which AI from the company, prefilled with where a key starts (Balanced), so nobody has to touch it.
  const whichLabel = element("label", { className: "choose-label", htmlFor: "choose-model" });
  const which = element("select", { id: "choose-model", className: "choose-wide" });
  // The chosen model's cost, under the field, so a narrow window never cuts it off.
  const whichCost = element("p", { className: "choose-cost-line", attributes: { "aria-live": "polite" } });
  // OpenRouter's "Any model…": its catalog searched, read only once chosen; the model picked there is the one used.
  const anyModel = element("div");
  let pickedAny: string | null = null;
  const fillWhich = () => {
    const offer = chosen();
    whichLabel.textContent = said.whichAi(offer.company);
    which.replaceChildren(
      ...offer.tiers.map((tier) => element("option", { value: tier.model, textContent: tierName(tier), selected: tier.model === offer.startingModel })),
      ...(offer.route === "openrouter" ? [element("option", { value: "", textContent: said.anyModel })] : []),
    );
    anyModel.replaceChildren();
    pickedAny = null;
    sayCost();
  };
  const sayCost = () => {
    const tier = chosen().tiers.find((each) => each.model === which.value);
    whichCost.textContent = tier ? tierCost(tier) : "";
  };
  fillWhich();
  company.addEventListener("change", fillWhich);
  which.addEventListener("change", () => {
    anyModel.replaceChildren(which.value === "" ? anyModelPicker(options.surehand, "choose-any-model", (model) => (pickedAny = model)) : "");
    pickedAny = null;
    sayCost();
  });
  const getKey = button(`${said.getKey} ↗`, () => options.openLink(chosen().keyPage), "quiet");
  const key = element("input", { type: "password", id: "choose-key", autocomplete: "off", spellcheck: false });
  const limit = element("input", { type: "number", id: "choose-limit", min: "0", max: "10000", step: "1", value: "20" });
  const save = deliberate(said.saveAndStart, () => void choose({ kind: "key", route: chosen().route, key: key.value, model: which.value === "" ? (pickedAny ?? "") : which.value, monthlyCapUsd: limit.value.trim() === "" ? Number.NaN : Number(limit.value) }, keyError).catch(() => undefined), "primary");
  const keyScreen = detail(said.keyTitle, said.keyDetail, [card(
    element("label", { className: "choose-label", htmlFor: "choose-company", textContent: said.company }),
    element("div", { className: "choose-inline" }, company, getKey),
    element("label", { className: "choose-label", htmlFor: "choose-key", textContent: said.keyLabel }),
    key,
    element("p", { className: "choose-help", textContent: said.keyHelp }),
    whichLabel,
    which,
    whichCost,
    anyModel,
    element("p", { className: "choose-help", textContent: said.estimates }),
    element("label", { className: "choose-label", htmlFor: "choose-limit", textContent: said.limitLabel }),
    element("div", { className: "choose-inline" }, element("span", { textContent: "$" }), limit),
    element("p", { className: "choose-help", textContent: said.limitHelp }),
    element("div", { className: "choose-actions" }, save),
    keyError.line,
  )]);
  const openKey = () => {
    moveOn();
    show(keyScreen.screen, keyScreen.heading);
  };

  // This computer.
  const computerError = errorLine();
  const local = choices.local;
  const lmStudio = local.lmStudio;
  const lmStudioUsable = lmStudio !== null && lmStudio.offers.length > 0;
  const progress = element("progress", { max: 1, value: 0 });
  const progressLine = element("p", { className: "choose-help", attributes: { role: "status" } });
  progress.hidden = true;
  progressLine.hidden = true;
  options.onPull((model, completed, total) => {
    if (model !== local.model) return;
    progress.hidden = false;
    progressLine.hidden = false;
    progress.max = total;
    progress.value = completed;
    progressLine.textContent = said.downloading(Number((completed / 1024 ** 3).toFixed(1)), Number((total / 1024 ** 3).toFixed(1)));
  });
  const startLocal = deliberate(
    local.downloaded ? said.start : said.downloadAndStart,
    () =>
      void (async () => {
        computerError.say(null);
        if (!local.downloaded) {
          busy(true);
          try {
            await surehand.request({ method: "pull_model", model: local.model });
          } catch (failure) {
            busy(false);
            computerError.say(failure instanceof Error ? failure.message : String(failure));
            return;
          }
        }
        await choose({ kind: "local", runner: "ollama", model: local.model }, computerError).catch(() => undefined);
      })(),
    // The first step when Ollama is the only way here; beside LM Studio's AI, ready now, it's the other one.
    lmStudioUsable ? "" : "primary",
  );
  // Said before anything is downloaded, Ollama installed or not, beside the other notes: the choice stays the person's.
  const slowLine = local.slowHere ? element("p", { className: "choose-help", textContent: said.slowHere }) : null;
  const computerBody = local.running
    ? [
        // The quickest good tier first, never a long download before the first reply; a stronger one is offered later.
        element("p", { className: "choose-model" }, element("strong", { textContent: local.downloaded ? said.ready(local.fit) : said.fits[local.fit](local.downloadGb, local.minutes) }), element("span", { className: "choose-help", textContent: local.name })),
        local.stronger ? element("p", { className: "choose-help", textContent: said.strongerFits }) : null,
        local.fit === "light" ? element("p", { className: "choose-help", textContent: said.lightNote(local.memoryGb) }) : null,
        slowLine,
        element("div", { className: "choose-actions" }, startLocal),
        progress,
        progressLine,
      ]
    : [
        element("p", { className: "choose-detail", textContent: said.needsOllama }),
        slowLine,
        // Asks this computer afresh, once Ollama is installed, and comes back to this choice.
        element("div", { className: "choose-actions" }, button(`${said.getOllama} ↗`, () => options.openLink("https://ollama.com/download")), button(said.checkAgain, () => void recheck())),
      ];
  // LM Studio, found running: its own AIs to pick from, ready without a download. Ollama's card follows only when Ollama
  // runs too, or when LM Studio has nothing hubnx Agent can use; not running, the screen is Ollama's alone, as before.
  const lmStudioCard = lmStudio === null ? null : lmStudioChoice(lmStudio.offers, lmStudio.withoutTools);
  function lmStudioChoice(offers: readonly TierOffer[], withoutTools: number): HTMLElement {
    const titled = (...body: (Node | null)[]) => card(element("h2", { textContent: said.lmStudioTitle }), ...body);
    if (offers.length === 0) {
      return titled(element("p", { className: "choose-detail", textContent: withoutTools > 0 ? said.lmStudioNoTools : said.lmStudioEmpty }), element("div", { className: "choose-actions" }, button(said.checkAgain, () => void recheck())));
    }
    const pick = element("select", { id: "choose-lm-studio", className: "choose-wide" }, ...offers.map((offer) => element("option", { value: offer.model, textContent: tierName(offer) })));
    // Whether it's loaded, and how slow it is here when measured so, under the field (never cut off inside it).
    const state = element("p", { className: "choose-cost-line", attributes: { "aria-live": "polite" } });
    const sayState = () => {
      const offer = offers.find((each) => each.model === pick.value)!;
      const slow = tierSpeed(offer, offers, "");
      state.textContent = slow ? `${tierCost(offer)} · ${slow}` : tierCost(offer);
    };
    pick.addEventListener("change", sayState);
    sayState();
    const start = deliberate(said.startWithLmStudio, () => void choose({ kind: "local", runner: "lmstudio", model: pick.value }, computerError).catch(() => undefined), "primary");
    return titled(
      element("p", { className: "choose-help", textContent: said.lmStudioLine }),
      element("label", { className: "choose-label", htmlFor: "choose-lm-studio", textContent: said.lmStudioWhich }),
      pick,
      state,
      // An older LM Studio doesn't say which can use tools: the person picks, knowing what it needs.
      offers.some((offer) => offer.offer.kind === "lm_studio" && offer.offer.toolUse === null) ? element("p", { className: "choose-help", textContent: said.lmStudioTools }) : null,
      element("div", { className: "choose-actions" }, start),
    );
  }
  const ollamaShown = !lmStudioUsable || local.running;
  const ollamaCard = !ollamaShown ? null : lmStudioCard === null ? card(...computerBody) : card(element("h2", { textContent: said.ollamaTitle }), ...computerBody);
  const computerScreen = detail(said.computerTitle, said.computerDetail, [lmStudioCard, ollamaCard, computerError.line, element("p", { className: "choose-help", textContent: said.rulesHold })]);
  const openComputer = () => {
    moveOn();
    show(computerScreen.screen, computerScreen.heading);
  };
  const recheck = async () => chooser(container, await surehand.request({ method: "ai_choices" }), options, "computer");

  if (opening === "computer") openComputer();
  else show(choicesScreen, title);
}
