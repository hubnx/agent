// What passes between the app's three parts (docs/decisions/v1-app.md › 1): the window, the main process (the
// window's frame, the menu bar, notifications) and hubnx Agent's core in its own process. The window talks to the core
// over a port the main process hands both; the main process hears the core's status for the menu bar.

import type { EmailProviderId, ServerSettings } from "@surehand/core/email";
import type { CardChoice, ThreadEntry } from "@surehand/core/channels/app";
import type { Attachment } from "@surehand/core/channels/attachment-rules";
import type { KeyedChoice, ModelRoute, TierChoice } from "@surehand/core/models";
import type { Assistant, AssistantChange, LiveSettings, LogRow, QuietHours, ScheduleSaid, Status } from "@surehand/core/running";
import type { ClockStyle, ManageResult, ScheduleView } from "@surehand/core/schedules";
import type { OutcomesView, PreviewView, SourceName } from "@surehand/core/imports";
import type { MemoryLineFile, MemoryView } from "@surehand/core/memory";
import type { ReleaseNote } from "./release-notes.ts";

/**
 * Whether hubnx Agent is running in the core's process: starting, running, waiting for the person to choose an AI (on
 * the first run, or when its key or sign-in is missing, `reason` saying which), or failed, and why.
 */
export type CoreState =
  | { readonly kind: "starting" }
  | { readonly kind: "running" }
  | { readonly kind: "choose_ai"; readonly firstRun: boolean; readonly reason: string | null }
  | { readonly kind: "failed"; readonly reason: string };

/** The AI the person chooses (docs/decisions/v1-step2.md › 2b). */
/** The apps that run an AI on this computer: Ollama, which hubnx Agent downloads models with, or LM Studio's own. */
export type LocalRunner = Extract<ModelRoute, "ollama" | "lmstudio">;

export type AiChoice =
  | { readonly kind: "plan" }
  | { readonly kind: "key"; readonly route: ModelRoute; readonly key: string; readonly model: string; readonly monthlyCapUsd: number }
  | { readonly kind: "local"; readonly runner: LocalRunner; readonly model: string };

/** A company's model as offered, with what a reminder costs on it (v1-step2.md › 2d); null where it has no price. */
export type TierOffer = {
  readonly model: string;
  readonly name: string;
  /** What choosing it means: a key's cost, a ChatGPT plan's (nothing extra), or this computer's download. */
  readonly offer:
    | { readonly kind: "priced"; readonly tier: TierChoice["tier"]; readonly reminderUsd: number | null }
    | { readonly kind: "plan" }
    /** Any model from OpenRouter's catalog, at its catalog price. */
    | { readonly kind: "catalog"; readonly reminderUsd: number | null }
    | {
        readonly kind: "local";
        readonly fit: "light" | "balanced" | "strong";
        readonly downloadGb: number;
        readonly downloaded: boolean;
        /** About how long a reply takes here when it's slow, as measured (v1-step8.md › 3); null: not slow, or unknown. */
        readonly slowReplySeconds: number | null;
      }
    /**
     * An AI LM Studio has (roadmap › Now and next 6): `loaded` now or loaded when hubnx Agent starts; `toolUse` null when
     * an older LM Studio doesn't say (one it says can't use tools isn't offered); slow as measured from its own replies.
     */
    | { readonly kind: "lm_studio"; readonly loaded: boolean; readonly toolUse: true | null; readonly slowReplySeconds: number | null };
};
export type KeyedOffer = Omit<KeyedChoice, "tiers"> & { readonly tiers: readonly TierOffer[]; readonly startingModel: string };

/** A stronger local model than the one in use, offered once after the first reply (v1-step2.md › Review of 2b, 4). */
export type StrongerLocal = { readonly model: string; readonly name: string; readonly downloadGb: number; readonly minutes: number; readonly downloaded: boolean };

/** Telegram in the app (docs/decisions/v1-step3.md › 3a): no bot yet, or the person's bot, paired or with a live link. */
export type TelegramStatus =
  | { readonly kind: "not_connected" }
  /** `reached`: false when Telegram couldn't be asked the bot's name just now, so a live link can't be made (app 21). */
  | { readonly kind: "connected"; readonly bot: string; readonly paired: boolean; readonly reached: boolean; readonly pairing: { readonly link: string; readonly expiresAt: string } | null };

/**
 * Discord in the app (docs/decisions/0.3-features.md › 3), as Telegram's, but a code to send the bot and an invitation to a
 * server instead of a link to scan. `invite`: where the bot is added to a server; null when Discord couldn't be asked
 * the bot's id just now (`reached`). `pairedWith`: the person's Discord name as it was when they paired.
 */
export type DiscordStatus =
  | { readonly kind: "not_connected" }
  | { readonly kind: "connected"; readonly bot: string; readonly paired: boolean; readonly pairedWith: string | null; readonly reached: boolean; readonly invite: string | null; readonly pairing: { readonly code: string; readonly expiresAt: string } | null };

/** What "Choose your AI" offers on this computer. */
export type AiChoices = {
  readonly keyed: readonly KeyedOffer[];
  /** The AI chosen before, if any: its company comes preselected (its key gone, say). */
  readonly current: ModelRoute | null;
  readonly local: {
    /** Whether Ollama answers on this computer. */
    readonly running: boolean;
    readonly memoryGb: number;
    readonly model: string;
    readonly name: string;
    readonly fit: "light" | "balanced" | "strong";
    readonly downloadGb: number;
    readonly minutes: number;
    /** Already downloaded: nothing to wait for. */
    readonly downloaded: boolean;
    /** Known to run the free AI slowly, before anything is downloaded: no graphics chip it can use, or measured so. */
    readonly slowHere: boolean;
    /** A stronger tier this computer fits, offered after a reply only where the AI in use runs on a graphics chip and
     *  answers quickly (v1-step8.md › 3); null otherwise, or when the one above is the best. */
    readonly stronger: StrongerLocal | null;
    /**
     * LM Studio, when its server runs here: the AIs it has that hubnx Agent can use, and how many it left out because
     * LM Studio says they can't use tools. Null when it isn't running: the choice is Ollama's alone, as before.
     */
    readonly lmStudio: { readonly offers: readonly TierOffer[]; readonly withoutTools: number } | null;
  };
  /** Another agent's setup found here, to bring over (step 4). */
  readonly found: { readonly openclaw: boolean; readonly hermes: boolean };
};

/** Under the message box: what this month costs, or who pays. */
/** `manageUsage`: ChatGPT's own usage page, linked beside "Using your ChatGPT plan" (OpenAI's guidelines). */
export type Meter = { readonly kind: "per_call"; readonly spentUsd: number | null; readonly capUsd: number } | { readonly kind: "plan"; readonly manageUsage: string } | { readonly kind: "this_computer"; readonly ai: string };

/** The log as "Send the log" shows it, and the token that sends exactly that text (step 8's review, privacy 1). */
export type ShownLog = { readonly token: string; readonly text: string };

/** What the window asks of the core, each answered by its `WindowAnswers` entry. */
/**
 * A source to bring in from: found on this computer (and where), not found (and where hubnx Agent looked), or one the
 * person gives: ChatGPT's export as a file, any assistant's memory as a paste (the question to ask it shown).
 */
export type ImportSourceView = {
  readonly source: SourceName;
  readonly title: string;
  /** `looked`: where it looked, the home folder as "~". */
  readonly how: { readonly kind: "found"; readonly where: string } | { readonly kind: "missing"; readonly looked: string } | { readonly kind: "file" } | { readonly kind: "paste"; readonly question: string };
};

/** What came of each ticked item, and anything said after (the AI switched to, or why not). */
/** `startsTicked`: false for a file that would go whole; the person ticks that themselves. */
/** "From ChatGPT's export" · "1,204 conversations" · "brought in November 17". */
export type KeptRow = { readonly id: string; readonly title: string; readonly what: string; readonly when: string };

export type FoundCopyView = { readonly id: string; readonly where: string; readonly when: string | null; readonly sentence: string; readonly startsTicked: boolean };

export type MemoryLineChange = { readonly kind: "add"; readonly line: string } | { readonly kind: "replace"; readonly old: string; readonly new: string } | { readonly kind: "remove"; readonly line: string };

/** `alreadyKept`: that company has a key here already; the one found isn't asked about. */
export type CalendarProvider = "google" | "outlook" | "icloud" | "other";

/** Settings › Calendar: connected or not, where read events go, and iCloud Mail's address to offer for iCloud. */
export type CalendarStatus = ({ readonly kind: "not_connected" } | { readonly kind: "connected"; readonly provider: string }) & { readonly goesTo: string; readonly icloudMail: string | null };

/** Settings › Email: connected or not, where read mail goes (decision 3), and each provider's page and steps. */
export type EmailStatus = (
  | { readonly kind: "not_connected" }
  | { readonly kind: "connected"; readonly address: string; readonly provider: string; readonly refused: { readonly words: string; readonly page: string | null } | null }
) & { readonly goesTo: string; readonly providers: readonly { readonly id: EmailProviderId; readonly title: string; readonly page: string | null; readonly steps: string; readonly needsFirst: string | null }[] };

export type ImportKey = { readonly id: string; readonly label: string; readonly note: string | null; readonly alreadyKept: boolean };

export type ImportResult = { readonly view: OutcomesView; readonly note: string | null };

/** An import made: previewed, applied (how many brought in) or undone. */
export type ImportRow = { readonly id: string; readonly title: string; /** "today at 8:22 PM", in the person's zone and clock. */ readonly when: string; readonly state: "previewed" | "stopped" | "applied" | "undone"; readonly broughtIn: number | null };

/** What the Schedules sheet's buttons do to one schedule. */
export const scheduleActions = ["pause", "resume", "delete", "run_now", "check_only"] as const;
export type ScheduleAction = (typeof scheduleActions)[number];

export type WindowRequest =
  | { readonly method: "thread" }
  /** `files`: the person's attachments, as chosen and scaled in the window (`AttachedFile` without its thumbnail); the core says what it can't take. */
  | { readonly method: "say"; readonly text: string; readonly files?: readonly Attachment[] }
  /** `reason`: what the person wrote with a no ("No, because…"), passed to the AI. */
  | { readonly method: "answer_card"; readonly cardId: string; readonly choice: CardChoice; readonly reason?: string }
  /** Stops whatever is working, as the menu bar's Stop does: the turn under way and any schedule's run. */
  | { readonly method: "stop_work" }
  /** "Ask me again" on a card that got no answer: a fresh card for the same call. */
  | { readonly method: "ask_again"; readonly callId: string }
  | { readonly method: "ai_choices" }
  /** Downloads a model for this computer, its progress sent as `pull` events. */
  | { readonly method: "pull_model"; readonly model: string }
  /** The AI to use from now on: the first run's choice, or a switch (a fresh start with a handover). */
  | { readonly method: "choose_ai"; readonly choice: AiChoice }
  /** hubnx Agent's own settings, as Settings shows them; read even when hubnx Agent couldn't start. */
  | { readonly method: "settings" }
  | { readonly method: "change_settings"; readonly changes: LiveSettings }
  /** Another model from the same company, for conversations and for schedules: the conversation goes on (2d). */
  | { readonly method: "change_model"; readonly model: string; readonly scheduleModel: string }
  /** OpenRouter's catalog, models that call tools: read only when the person asks for "Any model". */
  | { readonly method: "openrouter_models" }
  /** The person moved on from a choice still waiting (a ChatGPT sign-in in the browser): it's ended. */
  | { readonly method: "cancel_choice" }
  | { readonly method: "telegram_status" }
  | { readonly method: "discord_status" }
  /** Settings › Email (v1-step5.md › 5a). */
  | { readonly method: "email_status" }
  /** A mailbox connected with an app password: both servers' sign-ins checked first. Servers only for "Another provider". */
  | { readonly method: "email_connect"; readonly provider: EmailProviderId; readonly address: string; readonly password: string; readonly imap?: ServerSettings; readonly smtp?: ServerSettings }
  | { readonly method: "email_disconnect" }
  /** Settings › Calendar (v1-step5.md › 5c): an ICS address, or iCloud's account and app-specific password. */
  | { readonly method: "calendar_status" }
  | { readonly method: "calendar_connect"; readonly provider: CalendarProvider; readonly address?: string; readonly user?: string; readonly password?: string }
  | { readonly method: "calendar_disconnect" }
  /** A bot's token from BotFather: checked with Telegram, kept like a key, then a pairing link to scan. */
  | { readonly method: "telegram_connect"; readonly token: string }
  | { readonly method: "telegram_new_link" }
  | { readonly method: "telegram_disconnect" }
  /** A bot's token from Discord's developer portal: checked with Discord, kept like a key, then a code to send the bot. */
  | { readonly method: "discord_connect"; readonly token: string }
  | { readonly method: "discord_new_code" }
  | { readonly method: "discord_disconnect" }
  /** A day of the log, YYYY-MM-DD in the person's zone; null for today (v1-step3.md › 3a). */
  | { readonly method: "log"; readonly day: string | null }
  /** The Schedules sheet (v1-step3.md › 3b): the list, and the person's own actions on one, none of them a card. */
  | { readonly method: "schedules" }
  /**
   * Imports as screens (v1-step4.md › 4a): the sources, a preview made from one, it applied as ticked (the keys the
   * person said yes to kept), the imports made, and one undone. A ChatGPT export comes from the main process's dialog,
   * never as a path from the window; a pasted memory comes as its text.
   */
  | { readonly method: "import_sources" }
  | { readonly method: "import_preview"; readonly source: SourceName; readonly pasted?: string }
  | { readonly method: "import_apply"; readonly id: string; readonly ticked: readonly string[]; readonly keepKeys: readonly string[] }
  | { readonly method: "imports" }
  | { readonly method: "import_undo"; readonly id: string }
  /** An apply that stopped partway, finished with what was ticked then. */
  | { readonly method: "import_finish"; readonly id: string }
  /** The Memory screen (v1-step4.md › 4c): every line with who wrote it, SOUL.md's own part, the changes. */
  | { readonly method: "memory" }
  /** A line added, edited or forgotten on the Memory screen, as the person's change. */
  | { readonly method: "memory_change"; readonly file: MemoryLineFile; readonly change: MemoryLineChange }
  /** A change put back, while its line is as it left it. */
  | { readonly method: "memory_undo"; readonly id: string }
  /** "Kept to search" › Remove: an import's kept notes and conversations, for good. */
  | { readonly method: "memory_remove_kept"; readonly id: string }
  /** Where else a line just forgotten still is (v1-step4.md › 4c, decision 2), sentence by sentence. */
  | { readonly method: "memory_copies"; readonly line: string }
  /** "Delete those too": exactly the ticked copies, for good. */
  | { readonly method: "memory_delete_copies"; readonly line: string; readonly ids: readonly string[] }
  /** Settings › Your assistant (v1-step3.md › 3b): what's chosen, and changing it (a hand-edited tone asked first). */
  | { readonly method: "assistant" }
  | { readonly method: "change_assistant"; readonly assistant: Assistant; readonly replaceEdited: boolean }
  /** Hermes's persona brought into SOUL.md (v1-step4.md › 4b); the person's own lines there replaced only with their yes. */
  | { readonly method: "use_persona"; readonly replaceOwn: boolean }
  | { readonly method: "schedule_action"; readonly id: string; readonly action: ScheduleAction };

/** hubnx Agent's settings as the Settings screen shows them (the app's own are `AppSettings`). */
export type CoreSettings = {
  readonly route: ModelRoute;
  readonly aiName: string;
  readonly model: string;
  readonly payer: "per_call" | "plan" | "this_computer";
  readonly monthlyCapUsd: number;
  /** Null when the spending record couldn't be read just then. */
  readonly spentThisMonthUsd: number | null;
  readonly quietHours: QuietHours;
  readonly toolsFolder: string;
  readonly timeZone: string;
  /** The company's models to choose from (none on a ChatGPT plan or this computer, for now), and the schedules' model. */
  readonly tiers: readonly TierOffer[];
  readonly scheduleModel: string;
};

export type WindowAnswers = {
  readonly thread: readonly ThreadEntry[];
  readonly say: null;
  /** False when the card had already ended. */
  readonly answer_card: boolean;
  /** False when nothing was running. */
  readonly stop_work: boolean;
  readonly ask_again: null;
  readonly settings: CoreSettings;
  readonly change_settings: CoreSettings;
  readonly change_model: CoreSettings;
  readonly openrouter_models: readonly TierOffer[];
  readonly cancel_choice: null;
  readonly telegram_status: TelegramStatus;
  readonly discord_status: DiscordStatus;
  readonly email_status: EmailStatus;
  readonly email_connect: EmailStatus;
  readonly email_disconnect: EmailStatus;
  readonly calendar_status: CalendarStatus;
  readonly calendar_connect: CalendarStatus & { readonly found: string };
  readonly calendar_disconnect: CalendarStatus;
  readonly telegram_connect: TelegramStatus;
  readonly telegram_new_link: TelegramStatus;
  readonly telegram_disconnect: TelegramStatus;
  readonly discord_connect: DiscordStatus;
  readonly discord_new_code: DiscordStatus;
  readonly discord_disconnect: DiscordStatus;
  /** `earlier`: the day before, to load next. */
  /** `title`: the day as a heading, "Monday, November 16", in the computer's region's order. */
  readonly log: { readonly day: string; readonly title: string; readonly today: boolean; readonly rows: readonly LogRow[]; readonly earlier: string | null };
  readonly schedules: readonly ScheduleView[];
  readonly import_sources: readonly ImportSourceView[];
  /** `keys`: the keys found, named, for the person's yes before it's applied. */
  /** `note`: what to know before keeping that key (a Telegram bot the other app may still be using). */
  readonly import_preview: { readonly id: string; readonly view: PreviewView; readonly keys: readonly ImportKey[] };
  readonly import_apply: ImportResult;
  readonly imports: readonly ImportRow[];
  readonly import_undo: readonly string[];
  readonly import_finish: ImportResult;
  /** `kept`: each import whose notes and conversations hubnx Agent searches (decision 6), one row each. */
  readonly memory: MemoryView & { readonly kept: readonly KeptRow[] };
  readonly memory_remove_kept: string;
  /** `until`: for a line forgotten, the last day it can be put back ("17 December"). */
  readonly memory_change: { readonly kind: "done"; readonly changeId: string; readonly until: string | null } | { readonly kind: "refused"; readonly reason: string };
  readonly memory_undo: { readonly kind: "done" } | { readonly kind: "refused"; readonly reason: string };
  /** `words`: "3 past conversations and hubnx Agent's record of changes"; `chats`: the chats (Telegram, Discord) whose copies stay there. */
  readonly memory_copies: { readonly found: readonly FoundCopyView[]; readonly words: string; readonly chats: readonly ("Telegram" | "Discord")[]; readonly notSearched: readonly string[] };
  /** The line after: "Forgotten in memory, 3 past conversations and hubnx Agent's record of changes." */
  readonly memory_delete_copies: string;
  /** `suggestion`: a name the person gave another assistant (OpenClaw's), offered, never put in place by itself. */
  readonly assistant: { readonly assistant: Assistant; readonly tone: "as_set" | "edited"; readonly suggestion: { readonly from: string; readonly name: string } | null; readonly persona: { readonly from: string; readonly start: string } | null };
  readonly use_persona: "done" | "has_own";
  readonly change_assistant: AssistantChange;
  readonly schedule_action: ManageResult;
  readonly ai_choices: AiChoices;
  readonly pull_model: null;
  readonly choose_ai: null;
};

/** A request on the port, numbered so its answer finds it. */
export type WindowCall = { readonly call: number; readonly request: WindowRequest };

/** What the core sends the window. */
export type ToWindow =
  | { readonly type: "answer"; readonly call: number; readonly value: unknown }
  | { readonly type: "refused"; readonly call: number; readonly reason: string }
  | { readonly type: "entry"; readonly entry: ThreadEntry }
  /** The reply as it's being written, whole so far; null once it's over. Never kept (core/src/running/reply-draft.ts). */
  | { readonly type: "draft"; readonly text: string | null }
  | { readonly type: "status"; readonly status: Status }
  | { readonly type: "state"; readonly state: CoreState }
  | { readonly type: "problem"; readonly text: string }
  | { readonly type: "pull"; readonly model: string; readonly completed: number; readonly total: number }
  | { readonly type: "meter"; readonly meter: Meter };

/** What the main process sends the core (`window_port` carries the window's port with it). */
export type ToCore =
  | { readonly type: "window_port" }
  | { readonly type: "stop_work" }
  /** The menu bar's no for a card: it can say no, never yes (docs/decisions/v1-screens.md › Step 1). */
  | { readonly type: "answer_no"; readonly cardId: string }
  /** "Start fresh" in the app's menu: as /new on Telegram. */
  | { readonly type: "start_fresh" }
  /** The file the person picked for an import (ChatGPT's export), from the main process's dialog. */
  | { readonly type: "import_file"; readonly path: string; readonly source: SourceName }
  /** hubnx Agent restarted by itself into a security update (docs/decisions/v1-step6.md › Decided 1): said in the thread. */
  | { readonly type: "restarted_for_security"; readonly at: string }
  /** A key the core asked for (`secret`), or why it couldn't be had. */
  | { readonly type: "secret_answer"; readonly call: number; readonly value: string | null; readonly failed: string | null }
  | { readonly type: "quit" };

/** A waiting card as the menu bar lists it: "Send an email to Ann · until 9:29 AM", with Open and its no. */
export type WaitingCard = { readonly cardId: string; readonly summary: string; readonly until: string; readonly no: string };

/** What the core sends the main process. */
export type FromCore =
  | { readonly type: "state"; readonly state: CoreState }
  | { readonly type: "status"; readonly status: Status }
  /** `quiet`: in the person's quiet hours, so no notification banner; the menu bar's dot stays. */
  | { readonly type: "card_waiting"; readonly card: WaitingCard; readonly quiet: boolean }
  | { readonly type: "card_ended"; readonly cardId: string }
  /** A reminder, a brief, a watch's find, or a schedule's own trouble: a notice for each (electron/notifications.ts). */
  | { readonly type: "schedule_said"; readonly said: ScheduleSaid }
  /** A page for the person's browser (the ChatGPT sign-in), opened by the main process. */
  | { readonly type: "open_url"; readonly url: string }
  /** The core reads, keeps or removes a key by name; only the main process can decrypt (electron/key-store.ts). */
  | { readonly type: "secret"; readonly call: number; readonly op: "get" | "set" | "remove"; readonly name: string; readonly value?: string }
  | { readonly type: "problem"; readonly text: string };

/** What the window may ask of the main process itself (preload.ts), beside the core's port. */
export type AppRequest =
  | { readonly method: "open_link"; readonly url: string }
  | { readonly method: "notifications"; readonly choice: "on" | "not_now" }
  | { readonly method: "stronger_ai_offered" }
  | { readonly method: "daily_count"; readonly on: boolean }
  | { readonly method: "feedback_log" }
  /** The open-source licenses this build carries, opened in the system's own viewer. */
  | { readonly method: "open_licenses" }
  /** `logToken`: the log as shown (feedback_log's token), sent exactly so; null sends no log. */
  | { readonly method: "send_feedback"; readonly kind: "problem" | "idea"; readonly message: string; readonly email: string; readonly logToken: string | null; readonly theme: "light" | "dark" }
  | { readonly method: "restart_core" }
  | { readonly method: "open_at_login"; readonly on: boolean }
  | { readonly method: "awake_for_schedules"; readonly on: boolean }
  /** The person's own picture for their assistant: picked in the system's dialog, made square and small, kept in the data folder. */
  | { readonly method: "choose_picture" }
  /** The picture saved where the person picks, for BotFather (Telegram lets only it set a bot's picture). A PNG data URL. */
  | { readonly method: "save_picture"; readonly png: string; readonly name: string }
  /** SOUL.md in the person's own editor. */
  | { readonly method: "edit_persona" }
  /** ChatGPT's data export, picked in the system's dialog and handed to the core by the main process. */
  | { readonly method: "choose_import_file"; readonly source: SourceName }
  /** Text put on the clipboard (the memory question to ask another assistant); a check run never touches it. */
  | { readonly method: "copy_text"; readonly text: string }
  /** The current AI's key or sign-in, removed: hubnx Agent then asks for one again. */
  | { readonly method: "remove_key"; readonly route: ModelRoute }
  /** hubnx Agent's folder in Finder: the main process reads which folder itself, never taking a path from the window. */
  | { readonly method: "show_folder" }
  /**
   * The paperclip: the system's file picker, for at most `room` more files (the places left in the message), each read and,
   * for a picture, scaled here, in the main process. A check run gives the files instead of the dialog.
   */
  | { readonly method: "choose_attachments"; readonly room: number }
  /** Files pasted or dropped into the window: pictures scaled the same way, whatever else passed on as it is. */
  | { readonly method: "prepare_attachments"; readonly files: readonly Attachment[] }
  /**
   * A thread chip pressed, with what the thread recorded of the file: a picture or a PDF opens as a fresh copy and any other
   * kind is shown in its folder, but only while the file's bytes still match `sha256`. `savedPath` is checked here against
   * the files folder's "From chats".
   */
  | { readonly method: "open_attachment"; readonly savedPath: string; readonly sha256: string }
  /** Settings › About's Check for updates. */
  | { readonly method: "check_updates" }
  /** The update line's Restart to update: now if nothing runs and no card waits, else once that's so. */
  | { readonly method: "restart_to_update" }
  /** The window showed What's new: it isn't shown again for this version. */
  | { readonly method: "whats_new_seen" }
  /** Settings › About's Go back, after its question: the kept version restarts in this one's place. */
  | { readonly method: "go_back" }
  /** What "Delete all of hubnx Agent's data on this computer" would delete, each with its size, and what stays outside. */
  | { readonly method: "removal_plan" }
  /** Deletes it, all but the ticked items the person unticked (`keep`); the folders go once hubnx Agent quits. */
  | { readonly method: "remove_everything"; readonly keep: readonly string[] }
  /** Quits hubnx Agent (the removal's last screen). */
  | { readonly method: "quit" };

/**
 * One thing "Delete all of hubnx Agent's data" deletes (docs/decisions/v1-step6.md › 3): `always` goes with the rest;
 * `ticked` can be unticked (the files folder, each model hubnx Agent downloaded). `bytes`: its size, null when unknown.
 */
export type RemovalItem = { readonly id: string; readonly label: string; readonly bytes: number | null; readonly choice: "always" | "ticked" | "left_alone"; readonly note: string | null };
export type RemovalPlan = { readonly items: readonly RemovalItem[]; readonly outside: readonly string[] };

/** A file ready to send, with a small picture of it for its chip when it is a picture (a data URL: the page loads only its own files and data). */
export type AttachedFile = Attachment & { readonly thumbnail: string | null };

/** The files taken from a pick, a paste or a drop, and the one plain line for those that weren't (null when every one was). */
export type AttachmentsAdded = { readonly files: readonly AttachedFile[]; readonly refusal: string | null };

/** What each of the main process's requests answers: only choosing a picture says something (whether one was chosen). */
export type AppAnswers = {
  readonly [Method in AppRequest["method"]]: Method extends "choose_picture" | "choose_import_file" ? boolean : Method extends "choose_attachments" | "prepare_attachments" ? AttachmentsAdded : Method extends "check_updates" ? UpdateCheck : Method extends "restart_to_update" ? "restarting" | "when_done" : Method extends "removal_plan" ? RemovalPlan : Method extends "remove_everything" ? { readonly lastStep: string } : Method extends "feedback_log" ? ShownLog : Method extends "send_feedback" ? "sent" | "too_many" | "refused" | "unreachable" | "too_short" | "log_not_shown" : void;
};

/** The app's own settings, kept by the main process. */
export type AppSettings = {
  readonly notifications: AppPreferences["notifications"];
  readonly openAtLogin: boolean;
  readonly awakeForSchedules: boolean;
  /** The person's own picture for their assistant, as a PNG data URL; null when they haven't chosen one. */
  readonly ownPicture: string | null;
  /** Whether keys can be kept on this computer, and Windows' caveat (electron/key-store.ts). */
  readonly keys: { readonly kind: "ready"; readonly note: string | null } | { readonly kind: "refused"; readonly reason: string };
  /** The routes whose key or sign-in is kept here. */
  readonly keysKept: readonly ModelRoute[];
  readonly version: string;
  /** Who updates this copy, for Settings › About (electron/updates.ts). */
  readonly updateSource: UpdateSource;
  /** What's new on this version's first open after an update, until the window says it was seen; null otherwise. */
  readonly whatsNew: readonly ReleaseNote[] | null;
  /**
   * The earlier version kept for Go back, and whether going back also puts the data back (this version changed how
   * data is kept: `dataTakenAt` is when the snapshot was taken); null when none is kept.
   */
  readonly previous: { readonly version: string; readonly dataTakenAt: string | null } | null;
  /** Whether the daily count is on (Settings › About). */
  readonly dailyCount: boolean;
};

/**
 * Who updates this copy: hubnx Agent itself; the Microsoft Store; the package manager (a .deb); nobody without an
 * administrator's password (a copy in a folder its user can't write: told of new versions instead); or nobody (run
 * from the repo).
 */
export type UpdateSource = "self" | "microsoft_store" | "package_manager" | "out_of_reach" | "repo";

/** "Check for updates": a version found, this one the newest, the feed unreachable, or a copy that doesn't update. */
export type UpdateCheck = { readonly found: "update" | "newest" | "unreachable" | "not_updating" };

/**
 * The update line at the top of the window (docs/decisions/v1-step6.md › 1). `ready`: downloaded, restarting from the
 * line (`restartWhenDone`: pressed while work ran, so it restarts once it's done), a security fix restarting by itself
 * in `restartHours`. `out_of_reach`: a newer version this copy can only be told of, with where to get it.
 */
export type UpdateLine =
  | { readonly kind: "none" }
  | { readonly kind: "ready"; readonly version: string; readonly notes: readonly ReleaseNote[]; readonly security: boolean; readonly restartWhenDone: boolean; readonly restartHours: QuietHours }
  | { readonly kind: "out_of_reach"; readonly version: string; readonly notes: readonly ReleaseNote[]; readonly page: string };

/**
 * The window's view of the app's preferences that live in the main process. Notifications are offered under a card
 * while "not_asked"; "not_now" turns into "ask_again" once the window is closed with a card waiting.
 */
export type AppPreferences = {
  /** `ask_again`: said "Not now", then closed the window on a waiting card, so the next card offers them once more. */
  readonly notifications: "not_asked" | "on" | "not_now" | "ask_again";
  /** "Keep this computer awake for schedules" (v1-screens.md › Step 3): off until the person turns it on. */
  readonly awakeForSchedules: boolean;
  /** The stronger local model is offered once, ever (v1-step2.md › Review of 2b, 4). */
  readonly strongerAi: "not_offered" | "offered";
  /** The opt-in daily count (v1-step8.md › Decided 4): asked once, off unless chosen. */
  readonly dailyCount: "not_asked" | "on" | "off";
};

/** The bridge the preload gives the window, as `window.surehand`. */
export type SurehandBridge = {
  /** How this computer shows the time (electron/clock.ts). */
  readonly clock: ClockStyle;
  /** To the core; rejects with the core's reason when it refused. */
  request<Method extends WindowRequest["method"]>(request: Extract<WindowRequest, { method: Method }>): Promise<WindowAnswers[Method]>;
  /** Everything the core sends that isn't an answer. */
  onEvent(listener: (event: Exclude<ToWindow, { type: "answer" | "refused" }>) => void): void;
  /** To the main process. */
  app<Method extends AppRequest["method"]>(request: Extract<AppRequest, { method: Method }>): Promise<AppAnswers[Method]>;
  preferences(): Promise<AppPreferences>;
  /** The main process asks the window to show a waiting card: the one named, or the first (the menu bar, a notification). */
  onShowWaitingCard(listener: (cardId: string | null) => void): void;
  appSettings(): Promise<AppSettings>;
  /** The app's menu asks the window to open Settings. */
  onOpenSettings(listener: () => void): void;
  /** The update line as it is now, and each change to it. */
  update(): Promise<UpdateLine>;
  onUpdate(listener: (line: UpdateLine) => void): void;
};

/** The window's argument that carries how this computer shows the time (electron/clock.ts), read by the preload. */
export const clockArgument = "--surehand-clock=";

export function isClockStyle(value: unknown): value is ClockStyle {
  return value === "12_hour" || value === "24_hour";
}

/** The channels between the window and the main process (preload.ts and electron/main.ts). */
export const ipcChannels = { corePort: "core-port", coreState: "core-state", app: "app", preferences: "preferences", appSettings: "app-settings", showWaitingCard: "show-waiting-card", openSettings: "open-settings", update: "update", updateChanged: "update-changed" } as const;
