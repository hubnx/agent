// The window: the person's conversation with hubnx Agent (docs/decisions/v1-app.md › 6). The thread with its cards, the
// line saying what's working with its Stop, the message box, and notices. Everything goes through `window.surehand`
// (electron/preload.ts); the page holds no port, key or file.
import type { ThreadEntry } from "@surehand/core/channels/app";
import type { SavedAttachment } from "@surehand/core/channels";
import type { Status } from "@surehand/core/running";
import { clockTime, useClockStyle } from "@surehand/core/schedules";
import iconUrl from "../../brand/icon.svg";
import type { CoreState, Meter, SurehandBridge } from "../shared/protocol.ts";
import { statusLine } from "../shared/status-line.ts";
import { words } from "../shared/words.ts";
import { attachmentTray, savedChips } from "./attachment-view.ts";
import { cardView } from "./card-view.ts";
import { emptyWindow } from "./empty-view.ts";
import { logView } from "./log-view.ts";
import { assistantShown, onAssistantShown, pictureUrlOf, showAssistant } from "./assistant.ts";
import { schedulesView } from "./schedules-view.ts";
import { importsView } from "./imports-view.ts";
import { memoryView } from "./memory-view.ts";
import { chooseAiView } from "./choose-ai-view.ts";
import { button, element, required } from "./dom.ts";
import { receiptView } from "./receipt-view.ts";
import { replyView } from "./reply-view.ts";
import { settingsView } from "./settings-view.ts";
import { updateView } from "./update-view.ts";

declare global {
  interface Window {
    readonly surehand: SurehandBridge;
  }
}

const surehand = window.surehand;
// Every time this window words, its own and the cards' (cardLines), as the computer's clock shows it.
useClockStyle(surehand.clock);
const localZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
const thread = required<HTMLElement>("#thread");
const scroller = required<HTMLElement>("#scroller");
const notices = required<HTMLElement>("#notices");
const working = required<HTMLElement>("#working");
const workingText = required<HTMLElement>("#working-text");
const message = required<HTMLTextAreaElement>("#message");
const send = required<HTMLButtonElement>("#send");
const attach = required<HTMLButtonElement>("#attach");

let state: CoreState = { kind: "starting" };
let status: Status = { kind: "idle" };
const shown = new Map<string, HTMLElement>();
// A card the menu bar or a notification asked to show before the thread had loaded (null: the first waiting one).
let showWhenLoaded: { readonly cardId: string | null } | null = null;

required<HTMLImageElement>("#app-icon").src = iconUrl;
// The page's own words, from the one table (shared/words.ts).
document.title = words.app.name;
required<HTMLElement>("#app-name").textContent = words.app.name;
thread.setAttribute("aria-label", words.window.conversationLabel);
message.setAttribute("aria-label", words.assistant.messageLabel(assistantShown().name));
send.textContent = words.window.send;
required<HTMLButtonElement>("#stop").textContent = words.window.stop;
const meter = required<HTMLElement>("#meter");
const composerBar = required<HTMLElement>(".composer-bar");
// Pictures and files with the message: the paperclip, paste and drop. Only while there is a box to send from.
const attachments = attachmentTray({
  surehand,
  list: required<HTMLUListElement>("#attached"),
  attach,
  box: message,
  dropTarget: composerBar,
  allowed: () => state.kind === "running" && !composerBar.hidden,
  say: (line) => (line === null ? closeNotice("files") : notice("files", line, [button(words.window.dismiss, () => closeNotice("files"))])),
});
// Download progress for "Choose your AI", passed on from the core's `pull` events.
// One per place showing a download, replaced as it's shown again: each knows the model it's for (app finding 12).
const pullListeners = new Map<string, (model: string, completed: number, total: number) => void>();
const onPull = (place: string, listener: (model: string, completed: number, total: number) => void) => void pullListeners.set(place, listener);
const settings = settingsView(required<HTMLDialogElement>("#settings"), surehand, openLink, () => {
  // A switch from Settings: the chooser in place of the thread (and the message box), until chosen or kept.
  composerBar.hidden = true;
  void chooseAiView(thread, { surehand, openLink, firstRun: false, reason: null, switching: { cancel: () => showState(state) }, onPull: (listener) => onPull("chooser", listener), bringOver: () => void imports.open() }).then(atTop);
}, onPull);
/** The chooser opens at its top, and stays put: following the newest message is the conversation's alone. */
function atTop(): void {
  conversationShown = false;
  scroller.scrollTop = 0;
}
/**
 * A header button: its word beside its icon from tablet width up, its icon alone on a phone, named there by its
 * tooltip and its label, since a clock beside a list doesn't say which is which (v1-step3.md › 3b: what follows).
 */
function headerButton(selector: string, word: string, open: () => void): void {
  const made = required<HTMLButtonElement>(selector);
  made.setAttribute("aria-label", word);
  made.title = word;
  const label = made.querySelector(".icon-label");
  if (label) label.textContent = word;
  made.addEventListener("click", open);
}
headerButton("#open-settings", words.settings.open, () => void settings.open());
surehand.onOpenSettings(() => void settings.open());
// The Log: the cards waiting now, as the thread shows them, and each row's place in the conversation.
const log = logView(required<HTMLDialogElement>("#log"), {
  surehand,
  waiting: () => [...thread.querySelectorAll<HTMLElement>('.card[data-waiting="true"]')].map((card) => ({ id: card.id.replace(/^card-/, ""), summary: card.querySelector(".card-summary")?.textContent ?? "" })),
  openCard: (id) => showWaitingCard(id),
  jumpTo: (at) => jumpTo(at),
});
headerButton("#open-log", words.log.open, () => void log.open());
// Bring in from another assistant: from the Memory sheet's foot, and the welcome's "Bring over your OpenClaw setup"
// (v1-step4.md › 4a).
const imports = importsView(required<HTMLDialogElement>("#imports"), { surehand });
// Memory: a door of its own, Schedules · Log · Memory · Settings (v1-step4.md › Decided 1).
const memory = memoryView(required<HTMLDialogElement>("#memory"), { surehand, openLog: (day) => void log.open(day), openImports: () => void imports.open(), openSettings: () => void settings.open(), conversationEdited: () => conversationShown && void loadThread() });
headerButton("#open-memory", words.memory.open, () => void memory.open());
// Schedules: the person's own actions on each, none of them a card.
const schedules = schedulesView(required<HTMLDialogElement>("#schedules"), { surehand });
headerButton("#open-schedules", words.schedules.open, () => void schedules.open());

/** Shows the conversation where this moment was: the last entry at or before it, held in view. */
function jumpTo(at: string): void {
  const entries = [...thread.querySelectorAll<HTMLElement>("[data-at]")];
  const target = entries.filter((entry) => (entry.dataset.at ?? "") <= at).at(-1) ?? entries[0];
  if (!target) return;
  following = false;
  target.scrollIntoView({ block: "center" });
  target.classList.add("jumped");
  setTimeout(() => target.classList.remove("jumped"), 1_600);
}
function openLink(url: string): void {
  void surehand.app({ method: "open_link", url });
}
/** A saved file's chip pressed: the main process opens a picture or a PDF and shows any other kind in its folder, or says why not. */
function openAttachment(file: SavedAttachment): void {
  void surehand.app({ method: "open_attachment", savedPath: file.savedPath, sha256: file.sha256 }).catch((error: unknown) => notice("files", error instanceof Error ? error.message : String(error), [button(words.window.dismiss, () => closeNotice("files"))]));
}

/** Said in a notice at the top, with its own way to close it. */
function notice(id: string, words: Node | string, actions: readonly HTMLButtonElement[]): void {
  notices.querySelector(`[data-notice="${id}"]`)?.remove();
  notices.append(element("div", { className: "notice", dataset: { notice: id }, attributes: { role: "status" } }, element("p", {}, words), element("div", { className: "notice-actions" }, ...actions)));
}
const closeNotice = (id: string) => notices.querySelector(`[data-notice="${id}"]`)?.remove();

// The update line and What's new (step 6): the line's button says whether it restarts now or once work is done.
let lastStatus: Status = { kind: "idle" };
const updates = updateView(surehand, { show: notice, close: closeNotice }, openLink, () => lastStatus);
void surehand.appSettings().then((app) => {
  if (app.whatsNew) updates.whatsNew(app.version, app.whatsNew, app.previous?.version ?? null);
});

const nearBottom = () => scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 80;
// The newest message stays in view unless the person scrolled up themselves. Only their own scrolling counts: the
// scroll a resize causes would otherwise read as leaving the bottom, and the thread stopped short of it.
let following = true;
// Whether the conversation is what's shown: a click in the chooser, which fits without scrolling, would otherwise
// read as being at the bottom, and a resize then carry the chooser to its end.
let conversationShown = false;
const personScrolled = () => requestAnimationFrame(() => (following = conversationShown && nearBottom()));
for (const kind of ["wheel", "touchmove", "pointerup"] as const) scroller.addEventListener(kind, personScrolled, { passive: true });
window.addEventListener("keyup", personScrolled);
// The window's size, and the thread's own (text rewrapped narrower, a card settling taller).
const follow = new ResizeObserver(() => {
  if (following && conversationShown) scroller.scrollTop = scroller.scrollHeight;
});
follow.observe(scroller);
follow.observe(thread);

// Lines in the assistant's voice already drawn (the fresh-start dividers), with how to say each again by its name.
const voiced = new Map<HTMLElement, () => string>();

// A new name or picture from Settings › Your assistant: every place in the conversation that shows them, at once.
onAssistantShown((assistant) => {
  for (const picture of thread.querySelectorAll<HTMLImageElement>("img.assistant-picture")) {
    picture.src = assistant.pictureUrl;
    picture.alt = assistant.name;
  }
  for (const [line, say] of voiced) {
    if (line.isConnected) line.textContent = say();
    else voiced.delete(line);
  }
  const welcome = thread.querySelector(".welcome-title");
  if (welcome) welcome.textContent = words.assistant.welcomeTitle(assistant.name);
  message.setAttribute("aria-label", words.assistant.messageLabel(assistant.name));
  if (!message.disabled) message.placeholder = words.assistant.messageLabel(assistant.name);
});

function entryView(entry: ThreadEntry): HTMLElement {
  if (entry.kind === "notice") return element("div", { className: "fresh-start app-note", attributes: { role: "note" } }, element("span", { textContent: entry.text }));
  if (entry.kind === "fresh_start") {
    const time = clockTime(entry.at, localZone);
    const line = () => (entry.switched ? words.assistant.switched(assistantShown().name, entry.switched.ai, time, entry.switched.handedOver) : words.assistant.freshStart(assistantShown().name, time));
    const said = element("span", { textContent: line() });
    voiced.set(said, line);
    return element("div", { className: "fresh-start", attributes: { role: "separator" } }, said);
  }
  if (entry.kind === "card") {
    return cardView(entry, {
      answer: (choice, reason) => {
        // A yes to a reminder is a yes to its notice, where the person hasn't said otherwise (read now: Settings may have
        // changed since the card came): macOS asks them itself now, never first at the reminder's own time.
        if (choice === "yes_once" && entry.card.setsSchedule) void surehand.preferences().then(({ notifications }) => (notifications === "not_asked" ? chooseNotifications("on") : undefined));
        void surehand.request({ method: "answer_card", cardId: entry.id, choice, ...(reason ? { reason } : {}) });
      },
      askAgain: () => void surehand.request({ method: "ask_again", callId: entry.card.callId }),
      openSetting: (setting) => void settings.open(setting),
    });
  }
  const body = entry.by === "person" ? element("p", { className: "said", textContent: entry.text }) : replyView(entry.text, openLink);
  // The assistant's replies carry its picture, named for a screen reader (Settings › Your assistant).
  const picture = entry.by === "surehand" ? element("img", { className: "assistant-picture", src: assistantShown().pictureUrl, alt: assistantShown().name }) : null;
  return element(
    "div",
    { className: `message ${entry.by}`, title: new Date(entry.at).toLocaleString() },
    picture,
    element(
      "div",
      { className: "message-body" },
      entry.via ? element("p", { className: "via", textContent: words.window.onChannel(entry.via) }) : null,
      entry.attachments && entry.attachments.length > 0 ? savedChips(entry.attachments, openAttachment) : null,
      entry.text.trim() !== "" ? body : null,
      entry.receipt ? receiptView(entry.receipt) : null,
    ),
  );
}

// The reply as it's being written: one at a time, at the thread's end, never kept (core/src/running/reply-draft.ts).
let draft: HTMLElement | null = null;

/** Shows the reply so far where the finished one will go; null takes it away (the finished reply comes as an entry). */
function showDraft(text: string | null): void {
  if (text === null || !conversationShown || arrivedWhileLoading !== null) {
    draft?.remove();
    draft = null;
    return;
  }
  const atBottom = following || nearBottom();
  thread.querySelector(".welcome")?.remove();
  const view = entryView({ kind: "message", id: "draft", at: new Date().toISOString(), by: "surehand", text, via: null });
  view.classList.add("draft");
  // Read once, finished: a screen reader isn't made to follow every word as it comes.
  view.setAttribute("aria-hidden", "true");
  if (draft?.isConnected) draft.replaceWith(view);
  else thread.append(view);
  draft = view;
  if (atBottom) {
    scroller.scrollTop = scroller.scrollHeight;
    following = true;
  }
}

/** A new entry goes at the end; a changed one (a card answered) replaces itself where it is. */
function show(entry: ThreadEntry): void {
  const atBottom = following || nearBottom();
  // The finished reply takes the draft's place; a card or a message the person sends meanwhile goes before it.
  if (entry.kind === "message" && entry.by === "surehand") showDraft(null);
  thread.querySelector(".welcome")?.remove();
  const view = entryView(entry);
  // Its moment, for the Log's rows to find their place.
  view.dataset.at = entry.at;
  const before = shown.get(entry.id);
  if (before) before.replaceWith(view);
  else thread.append(view);
  if (draft?.isConnected && !before) thread.append(draft);
  shown.set(entry.id, view);
  if (entry.kind === "card" && entry.ended === null) offerNotificationsUnder(view, entry.card.setsSchedule === true);
  if (atBottom || (entry.kind === "message" && entry.by === "person" && !entry.via)) {
    scroller.scrollTop = scroller.scrollHeight;
    following = true;
  }
}

/** Scrolls to a waiting card and focuses the card itself, never its yes: Return must not approve (card-view.ts). */
function showWaitingCard(cardId: string | null): void {
  const card = (cardId ? thread.querySelector<HTMLElement>(`#card-${CSS.escape(cardId)}[data-waiting="true"]`) : null) ?? thread.querySelector<HTMLElement>('.card[data-waiting="true"]');
  if (!card) return;
  card.scrollIntoView({ block: "center" });
  card.focus();
}

// Entries that arrive while the thread loads: shown again once it has, so the loaded copy can't hide them.
let arrivedWhileLoading: ThreadEntry[] | null = null;

/** The assistant's name and picture, before anything is drawn in its voice; the defaults stay if they can't be read. */
async function loadAssistant(): Promise<void> {
  try {
    const [{ assistant }, app] = await Promise.all([surehand.request({ method: "assistant" }), surehand.appSettings()]);
    showAssistant({ name: assistant.name, pictureUrl: pictureUrlOf(assistant, app.ownPicture) });
  } catch (error) {
    console.error(`surehand_assistant_not_loaded: ${String(error)}`);
  }
}

async function loadThread(): Promise<void> {
  await loadAssistant();
  const arrived: ThreadEntry[] = [];
  arrivedWhileLoading = arrived;
  let entries: readonly ThreadEntry[];
  try {
    entries = await surehand.request({ method: "thread" });
  } finally {
    arrivedWhileLoading = null;
  }
  thread.replaceChildren();
  shown.clear();
  if (entries.length === 0) thread.append(emptyWindow(startJob));
  for (const entry of entries) show(entry);
  for (const entry of arrived) show(entry);
  conversationShown = true;
  // An empty window opens at its top, the starter jobs in view; a conversation at its newest message.
  following = entries.length > 0;
  scroller.scrollTop = entries.length > 0 ? scroller.scrollHeight : 0;
  if (showWhenLoaded) showWaitingCard(showWhenLoaded.cardId);
  showWhenLoaded = null;
}

function showState(next: CoreState): void {
  state = next;
  const running = state.kind === "running";
  // Nothing typed here could go anywhere while hubnx Agent is down: the box says so, and Send is gone.
  message.disabled = !running;
  message.placeholder = running ? words.assistant.messageLabel(assistantShown().name) : words.window.notRunning;
  send.disabled = !running;
  send.hidden = !running;
  attach.disabled = !running;
  if (!running) {
    meter.hidden = true;
    conversationShown = false;
  }
  // No message box while the AI is chosen: it couldn't send anything, and the page says what to do.
  composerBar.hidden = state.kind === "choose_ai";
  if (state.kind === "choose_ai") {
    void chooseAiView(thread, { surehand, openLink, firstRun: state.firstRun, reason: state.reason, switching: null, onPull: (listener) => onPull("chooser", listener), bringOver: () => void imports.open() }).then(atTop);
  }
  if (state.kind === "starting") thread.replaceChildren(element("p", { className: "state-line", textContent: words.window.starting }));
  if (state.kind === "failed") {
    thread.replaceChildren(
      element("section", { className: "state-box" }, element("h1", { textContent: words.window.couldNotStart }), element("p", { textContent: state.reason }), button(words.window.tryAgain, () => void surehand.app({ method: "restart_core" }), "primary")),
    );
  }
  if (running) {
    void loadThread().catch((error: unknown) => notice("problem", words.window.threadNotLoaded(error instanceof Error ? error.message : String(error)), [button(words.window.dismiss, () => closeNotice("problem"))]));
    message.focus();
  }
  showStatus(status);
}

function showStatus(next: Status): void {
  status = next;
  working.hidden = state.kind !== "running" || status.kind === "idle";
  workingText.textContent = statusLine(state, status);
}

/** Under the message box: this month's spend against the limit, or who pays (v1-screens.md › Step 2). */
function showMeter(now: Meter): void {
  meter.hidden = state.kind !== "running";
  if (now.kind === "plan") {
    // OpenAI's guidelines: "Using ChatGPT plan" near the message box, with "Manage usage" to ChatGPT's usage page.
    meter.replaceChildren(`${words.meter.plan} · `, button(words.meter.manageUsage, () => openLink(now.manageUsage), "link"));
    return;
  }
  meter.textContent = now.kind === "this_computer" ? words.meter.thisComputer(now.ai) : words.meter.perCall(now.spentUsd === null ? "—" : `$${now.spentUsd.toFixed(2)}`, `$${now.capUsd}`);
}

/** A starter job's words in the box, for the person to finish: its first part to fill selected, so typing replaces it. */
function startJob(text: string): void {
  message.value = text;
  fitMessage();
  message.focus();
  const from = text.indexOf("[");
  if (from !== -1) message.setSelectionRange(from, text.indexOf("]", from) + 1);
}

/** Grows with what's typed, up to a few lines; then it scrolls. */
function fitMessage(): void {
  message.style.height = "auto";
  message.style.height = `${Math.min(message.scrollHeight + 2, 200)}px`;
  message.style.overflowY = message.scrollHeight + 2 > 200 ? "auto" : "hidden";
}

function sendMessage(): void {
  const text = message.value.trim();
  const files = attachments.files();
  // Files alone are a message too: "what's in this?" is the AI's to ask back.
  if ((text === "" && files.length === 0) || state.kind !== "running") return;
  message.value = "";
  fitMessage();
  attachments.clear();
  void surehand.request({ method: "say", text, ...(files.length > 0 ? { files: files.map(({ name, mediaType, bytes }) => ({ name, mediaType, bytes })) } : {}) }).catch((error: unknown) => {
    // Kept for the person to send again, with their files.
    message.value = text;
    fitMessage();
    attachments.restore(files);
    notice("problem", words.window.messageNotSent(error instanceof Error ? error.message : String(error)), [button(words.window.dismiss, () => closeNotice("problem"))]);
  });
}

required<HTMLFormElement>("#composer").addEventListener("submit", (event) => {
  event.preventDefault();
  sendMessage();
});
message.addEventListener("input", fitMessage);
message.addEventListener("keydown", (event) => {
  // Enter sends; Shift+Enter starts a new line; a word still being composed (Japanese, Chinese) isn't sent.
  if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
    event.preventDefault();
    sendMessage();
  }
});
required<HTMLButtonElement>("#stop").addEventListener("click", () => void surehand.request({ method: "stop_work" }));

surehand.onEvent((event) => {
  if (event.type === "state") showState(event.state);
  else if (event.type === "status") {
    lastStatus = event.status;
    showStatus(event.status);
    updates.statusChanged();
  }
  else if (event.type === "entry") {
    arrivedWhileLoading?.push(event.entry);
    // Not under the chooser: the thread shows it when it comes back (app finding 13).
    if (!conversationShown && arrivedWhileLoading === null) return;
    show(event.entry);
    const reply = shown.get(event.entry.id);
    if (event.entry.kind === "message" && event.entry.by === "surehand" && reply) {
      // Never two notes under one reply: the count waits for the next reply when the stronger AI is offered under this one.
      void offerStrongerUnder(reply).then((offered) => {
        if (!offered) askDailyCountUnder(reply);
      });
    }
  } else if (event.type === "draft") showDraft(event.text);
  else if (event.type === "pull") for (const listener of pullListeners.values()) listener(event.model, event.completed, event.total);
  else if (event.type === "meter") showMeter(event.meter);
  else notice("problem", event.text, [button(words.window.dismiss, () => closeNotice("problem"))]);
});
surehand.onShowWaitingCard((cardId) => {
  if (thread.querySelector(".card")) showWaitingCard(cardId);
  else showWhenLoaded = { cardId };
});

// Notifications are offered under the first card that waits, once it's clear why they'd help; never on first open,
// never over the thread (v1-screens.md › Step 1). macOS's own question is explained before it comes. After a "Not now",
// again under a card that sets up a schedule, since a reminder nobody sees is one missed: once each time the window opens.
let declinedHere = false;
let notificationsOffer: HTMLElement | null = null;

function chooseNotifications(choice: "on" | "not_now"): void {
  if (choice === "not_now") declinedHere = true;
  notificationsOffer?.remove();
  notificationsOffer = null;
  void surehand.app({ method: "notifications", choice });
}

function offerNotificationsUnder(card: HTMLElement, forSchedule: boolean): void {
  // Read each time: a schedule set up from Telegram turns them on without this window.
  void surehand.preferences().then(({ notifications }) => {
    const askable = notifications === "not_asked" || notifications === "ask_again" || (notifications === "not_now" && forSchedule && !declinedHere);
    if (!askable || thread.querySelector(".nudge") || !card.isConnected) return;
    // Windows and Linux don't ask.
    const notes = [...(forSchedule && notifications === "not_asked" ? [words.nudge.withYes] : []), ...(navigator.userAgent.includes("Macintosh") ? [words.nudge.note] : [])];
    notificationsOffer = element(
      "div",
      { className: "nudge", attributes: { role: "status" } },
      element("p", { textContent: words.nudge.question }),
      element("div", { className: "nudge-actions" }, button(words.nudge.turnOn, () => chooseNotifications("on")), button(words.nudge.notNow, () => chooseNotifications("not_now"), "quiet")),
      ...(notes.length > 0 ? [element("p", { className: "nudge-note", textContent: notes.join(" ") })] : []),
    );
    card.after(notificationsOffer);
  });
}

// A stronger local model, offered once, ever, under a reply, never before the first one (v1-step2.md › Review of 2b,
// 4): downloaded while hubnx Agent works on with the one it has, then one ask to switch, the conversation going on.
// Looked at under each reply until it's offered once: whether it's quick enough is measured over the first replies, the
// first carrying the model's loading (step 8's review, speed 7).
let strongerLooking = false;
/** Whether the offer was shown under this reply. */
async function offerStrongerUnder(reply: HTMLElement): Promise<boolean> {
  if (strongerLooking) return false;
  strongerLooking = true;
  return (async () => {
    if ((await surehand.preferences()).strongerAi === "offered") return false;
    const [current, choices] = await Promise.all([surehand.request({ method: "settings" }), surehand.request({ method: "ai_choices" })]);
    const stronger = choices.local.stronger;
    if (current.route !== "ollama" || !stronger || current.model === stronger.model || !reply.isConnected) return false;
    void surehand.app({ method: "stronger_ai_offered" });
    const line = element("p");
    const actions = element("div", { className: "nudge-actions" });
    const box = element("div", { className: "nudge", attributes: { role: "status" } }, line, actions);
    const failed = (error: unknown) => (line.textContent = error instanceof Error ? error.message : String(error));
    const askToSwitch = () => {
      line.textContent = words.stronger.ready;
      actions.replaceChildren(button(words.stronger.switchNow, () => void surehand.request({ method: "change_model", model: stronger.model, scheduleModel: stronger.model }).then(() => box.remove(), failed), "primary"), button(words.stronger.later, () => box.remove(), "quiet"));
    };
    if (stronger.downloaded) askToSwitch();
    else {
      line.textContent = words.assistant.strongerOffer(assistantShown().name, stronger.downloadGb, stronger.minutes);
      const download = () => {
        actions.replaceChildren();
        onPull("stronger", (model, completed, total) => model === stronger.model && (line.textContent = words.firstRun.downloading(Number((completed / 1024 ** 3).toFixed(1)), Number((total / 1024 ** 3).toFixed(1)))));
        void surehand.request({ method: "pull_model", model: stronger.model }).then(askToSwitch, failed);
      };
      actions.replaceChildren(button(words.stronger.download, download), button(words.nudge.notNow, () => box.remove(), "quiet"));
    }
    reply.after(box);
    return true;
  })()
    .catch((error: unknown) => {
      console.error(`surehand_stronger_offer_failed: ${String(error)}`);
      return false;
    })
    .finally(() => (strongerLooking = false));
}

// The daily count, asked once, under a reply, never before the first (v1-step8.md › Decided 4). Shown is asked: off
// unless the person chooses "Yes, count me", and never asked again.
let countLooked = false;
function askDailyCountUnder(reply: HTMLElement): void {
  if (countLooked) return;
  countLooked = true;
  void (async () => {
    if ((await surehand.preferences()).dailyCount !== "not_asked" || !reply.isConnected) return;
    const line = element("p", { textContent: words.dailyCount.ask });
    const box = element("div", { className: "nudge", attributes: { role: "status" } }, line);
    // An answer that couldn't be kept says so, and the buttons stay to try again (step 8's review, speed 12).
    const answer = (on: boolean) =>
      void surehand.app({ method: "daily_count", on }).then(
        () => box.remove(),
        (error: unknown) => (line.textContent = error instanceof Error ? error.message : String(error)),
      );
    box.append(element("div", { className: "nudge-actions" }, button(words.dailyCount.yes, () => answer(true), "primary"), button(words.dailyCount.no, () => answer(false), "quiet")));
    reply.after(box);
    // Shown is asked, off unless chosen: recorded once it's on screen, never before (speed 12).
    await surehand.app({ method: "daily_count", on: false });
  })().catch((error: unknown) => console.error(`surehand_daily_count_ask_failed: ${String(error)}`));
}

showState(state);
