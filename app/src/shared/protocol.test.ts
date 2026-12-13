// The window's protocol stays plain data (docs/decisions/phone-apps.md › How it's built): v1.1's phone apps carry the
// same messages over an encrypted link, so every request, answer and event must come through JSON unchanged. The
// samples are typed by message: a new one added to the protocol without a sample here fails to compile.
import { describe, expect, it } from "vitest";
import type { ThreadEntry } from "@surehand/core/channels/app";
import type { AiChoices, CoreSettings, ToWindow, WindowAnswers, WindowRequest } from "./protocol.ts";
import { fakeDiscordToken } from "@surehand/core/testing/discord";

const card: Extract<ThreadEntry, { kind: "card" }>["card"] = {
  summary: "Send an email to ann@example.com",
  content: "Hi Ann, lunch is at one.",
  recipient: "ann@example.com",
  costUsd: null,
  undoable: false,
  cameAfter: null,
  yes: "Send",
  no: "Don't send",
  done: "Sent",
  notDone: "Not sent",
  object: "an email to ann@example.com",
  facts: ["Can't be undone"],
  offerAlways: null,
  callId: "c1",
  answerBy: "2026-11-14T17:29:00.000Z",
  timeZone: "America/Los_Angeles",
  source: { kind: "person", at: "2026-11-14T17:14:00.000Z", words: "Email Ann that lunch is at one" },
};
const entries: readonly ThreadEntry[] = [
  { kind: "message", id: "m1", at: "2026-11-14T17:14:00.000Z", by: "person", text: "Email Ann", via: null },
  { kind: "message", id: "m2", at: "2026-11-14T17:16:00.000Z", by: "surehand", text: "Sent.", via: "Telegram", receipt: { lines: [{ kind: "done", what: "Sent an email to ann@example.com", when: "9:16 AM", why: null }], cost: "$0.03" } },
  { kind: "card", id: "k1", at: "2026-11-14T17:14:10.000Z", card, ended: { kind: "no_answer", answerBy: "2026-11-14T17:29:00.000Z", asleepUntil: null } },
  { kind: "fresh_start", id: "f1", at: "2026-11-14T17:20:00.000Z", switched: { ai: "Ollama", handedOver: true } },
];
const settings: CoreSettings = { route: "anthropic", aiName: "Anthropic", model: "claude-sonnet-5-5", payer: "per_call", monthlyCapUsd: 20, spentThisMonthUsd: null, quietHours: { from: 22, until: 7 }, toolsFolder: "/Users/someone/hubnx Agent", timeZone: "Europe/Lisbon", tiers: [{ model: "claude-sonnet-5-5", name: "Claude Sonnet 5.5", offer: { kind: "priced", tier: "balanced", reminderUsd: 0.0151 } }, { model: "qwen3.5:9b", name: "Qwen 3.5 (9B)", offer: { kind: "local", fit: "balanced", downloadGb: 6.6, downloaded: false, slowReplySeconds: 86 } }, { model: "gpt-6.2-sol", name: "GPT-6.2 Sol", offer: { kind: "plan" } }], scheduleModel: "claude-haiku-5-5" };
const choices: AiChoices = {
  keyed: [{ route: "anthropic", company: "Anthropic (Claude)", keyPage: "https://console.anthropic.com/settings/keys", tiers: settings.tiers, startingModel: "claude-sonnet-5-5" }],
  current: null,
  local: { running: true, memoryGb: 16, model: "qwen3.5:9b", name: "Qwen 3.5 (9B)", fit: "balanced", downloadGb: 7.6, minutes: 21, downloaded: false, slowHere: false, stronger: { model: "qwen3.8:27b", name: "Qwen 3.8 (27B)", downloadGb: 18, minutes: 50, downloaded: false }, lmStudio: { offers: [{ model: "qwen/qwen3-8b", name: "Qwen3 8B", offer: { kind: "lm_studio", loaded: true, toolUse: true, slowReplySeconds: null } }], withoutTools: 1 } },
  found: { openclaw: true, hermes: false },
};

const requests: { readonly [Method in WindowRequest["method"]]: Extract<WindowRequest, { method: Method }> } = {
  thread: { method: "thread" },
  say: { method: "say", text: "Remind me to water the plants" },
  answer_card: { method: "answer_card", cardId: "k1", choice: "yes_once" },
  stop_work: { method: "stop_work" },
  ask_again: { method: "ask_again", callId: "c1" },
  ai_choices: { method: "ai_choices" },
  pull_model: { method: "pull_model", model: "qwen3.5:9b" },
  choose_ai: { method: "choose_ai", choice: { kind: "local", runner: "ollama", model: "qwen3.5:9b" } },
  settings: { method: "settings" },
  change_settings: { method: "change_settings", changes: { monthlyCapUsd: 25, quietHours: { from: 23, until: 6 } } },
  change_model: { method: "change_model", model: "claude-opus-5-5", scheduleModel: "claude-haiku-5-5" },
  openrouter_models: { method: "openrouter_models" },
  cancel_choice: { method: "cancel_choice" },
  telegram_status: { method: "telegram_status" },
  telegram_connect: { method: "telegram_connect", token: "123456:abcdef" },
  telegram_new_link: { method: "telegram_new_link" },
  telegram_disconnect: { method: "telegram_disconnect" },
  discord_status: { method: "discord_status" },
  discord_connect: { method: "discord_connect", token: fakeDiscordToken() },
  discord_new_code: { method: "discord_new_code" },
  discord_disconnect: { method: "discord_disconnect" },
  log: { method: "log", day: null },
  schedules: { method: "schedules" },
  email_status: { method: "email_status" },
  email_connect: { method: "email_connect", provider: "gmail", address: "sam@gmail.com", password: "abcd efgh ijkl mnop" },
  email_disconnect: { method: "email_disconnect" },
  calendar_status: { method: "calendar_status" },
  calendar_connect: { method: "calendar_connect", provider: "google", address: "https://calendar.google.com/calendar/ical/x/private-y/basic.ics" },
  calendar_disconnect: { method: "calendar_disconnect" },
  import_sources: { method: "import_sources" },
  import_preview: { method: "import_preview", source: "memory", pasted: "I like tea." },
  import_apply: { method: "import_apply", id: "20261117-100000-openclaw", ticked: ["u1"], keepKeys: [] },
  imports: { method: "imports" },
  import_undo: { method: "import_undo", id: "20261117-100000-openclaw" },
  import_finish: { method: "import_finish", id: "20261117-100000-openclaw" },
  memory: { method: "memory" },
  memory_change: { method: "memory_change", file: "MEMORY.md", change: { kind: "remove", line: "Sam rides a blue Trek" } },
  memory_undo: { method: "memory_undo", id: "c-1" },
  memory_remove_kept: { method: "memory_remove_kept", id: "20261117-100000-openclaw" },
  memory_copies: { method: "memory_copies", line: "Sam rides a blue Trek" },
  memory_delete_copies: { method: "memory_delete_copies", line: "Sam rides a blue Trek", ids: ["a1"] },
  assistant: { method: "assistant" },
  use_persona: { method: "use_persona", replaceOwn: false },
  change_assistant: { method: "change_assistant", assistant: { name: "Jarvis", picture: { kind: "drawn", id: "sun" }, tone: "warm" }, replaceEdited: false },
  schedule_action: { method: "schedule_action", id: "water", action: "pause" },
};
const answers: WindowAnswers = { thread: entries, say: null, answer_card: true, stop_work: false, ask_again: null, settings, change_settings: settings, ai_choices: choices, pull_model: null, choose_ai: null, change_model: settings, openrouter_models: [{ model: "meta/muse-ember", name: "Meta: Muse Ember", offer: { kind: "catalog", reminderUsd: 0.001 } }], cancel_choice: null, telegram_status: { kind: "not_connected" }, telegram_connect: { kind: "connected", bot: "my_surehand_bot", paired: false, reached: true, pairing: { link: "https://t.me/my_surehand_bot?start=abc", expiresAt: "2026-11-17T18:10:00.000Z" } }, telegram_new_link: { kind: "connected", bot: "b", paired: false, reached: true, pairing: null }, telegram_disconnect: { kind: "not_connected" }, discord_status: { kind: "not_connected" }, discord_connect: { kind: "connected", bot: "my-agent", paired: false, pairedWith: null, reached: true, invite: "https://discord.com/oauth2/authorize?client_id=9&scope=bot&permissions=0", pairing: { code: "K7M2QX9F", expiresAt: "2026-11-17T18:10:00.000Z" } }, discord_new_code: { kind: "connected", bot: "my-agent", paired: false, pairedWith: null, reached: true, invite: null, pairing: null }, discord_disconnect: { kind: "not_connected" }, log: { day: "2026-11-17", title: "Tuesday, 17 November", today: true, rows: [{ at: "2026-11-17T09:00:00.000Z", time: "9:00 AM", mark: "done", text: "You: “Email Ann”", cost: "3¢", items: [{ time: "9:01 AM", mark: "done", text: "Sent an email to ann@example.com · you said yes" }], details: [{ time: "9:00 AM", mark: null, text: "You: “Email Ann”" }] }], earlier: "2026-11-16" }, schedules: [{ id: "water", name: "Water", what: "every day at 5:00 PM (Lisbon time), tell you “Water”.", zone: "Europe/Lisbon", pausedBy: null, status: "Next: today at 5:00 PM (Lisbon time).", lastRun: null, quietToday: null, spending: null, hasCheck: false }], schedule_action: { done: true, text: "Paused Water." }, assistant: { assistant: { name: "hubnx Agent", picture: { kind: "own" }, tone: null }, tone: "as_set", suggestion: { from: "OpenClaw", name: "Jarvis" }, persona: { from: "Hermes", start: "You are calm and kind." } }, use_persona: "has_own", change_assistant: { kind: "edited_by_you" }, import_sources: [{ source: "openclaw", title: "OpenClaw", how: { kind: "found", where: "~/.openclaw" } }], import_preview: { id: "20261117-100000-openclaw", view: { title: "Bringing in OpenClaw", made: "Made …", sections: [], leftBehind: [], files: { summary: "1 file read.", notCopied: null, unreadable: [], all: [] }, alreadyImported: null }, keys: [{ id: "k1", label: "Your Telegram bot's token", note: "OpenClaw may still be using this bot.", alreadyKept: false }] }, import_apply: { view: { summary: "Brought in 1", sections: [{ title: "About you", file: "USER.md", items: [{ words: "I like tea.", outcome: "brought_in", note: null }] }] }, note: null }, imports: [{ id: "20261117-100000-openclaw", title: "OpenClaw", when: "today at 10:00 AM", state: "applied", broughtIn: 1 }], email_status: { kind: "not_connected", goesTo: "Emails hubnx Agent reads stay on this computer.", providers: [] }, email_connect: { kind: "connected", address: "sam@gmail.com", provider: "Gmail", refused: null, goesTo: "x", providers: [] }, email_disconnect: { kind: "not_connected", goesTo: "x", providers: [] }, calendar_status: { kind: "not_connected", goesTo: "x", icloudMail: null }, calendar_connect: { kind: "connected", provider: "Google Calendar", goesTo: "x", icloudMail: null, found: "5 events in the next week" }, calendar_disconnect: { kind: "not_connected", goesTo: "x", icloudMail: null }, import_undo: ["Undone."], import_finish: { view: { summary: "Brought in 1", sections: [] }, note: null }, memory: { files: [{ file: "USER.md", title: "About you", lines: [{ text: "Always call me Sam.", who: "From OpenClaw (USER.md, line 25)", when: "today at 8:22 PM", source: { kind: "imports" } }], room: "20 of 4,000 characters used", unreadable: false }], persona: { own: "", fromSettings: null }, changes: [{ id: "c-1", words: "You forgot “Sam rides a blue Trek”", file: "MEMORY.md", when: "today at 8:30 PM", undo: "offered", until: "17 December" }], changeCount: 1, recordUnreadable: false, notes: [{ file: "notes/2026-11-17.md", title: "Monday, November 17", lines: [] }], kept: [{ id: "20261117-100000-openclaw", title: "From OpenClaw", what: "1 note", when: "brought in November 17" }] }, memory_remove_kept: "Removed.", memory_change: { kind: "done", changeId: "c-2", until: "17 December" }, memory_undo: { kind: "refused", reason: "That line was changed since, so it's left as it is." }, memory_copies: { found: [{ id: "a1", where: "A conversation", when: "November 16", sentence: "I ride a blue Trek.", startsTicked: true }], words: "a past conversation", chats: [], notSearched: [] }, memory_delete_copies: "Forgotten in memory and a past conversation." };
const events: { readonly [Kind in ToWindow["type"]]: Extract<ToWindow, { type: Kind }> } = {
  answer: { type: "answer", call: 1, value: answers.thread },
  refused: { type: "refused", call: 2, reason: "hubnx Agent isn't running" },
  entry: { type: "entry", entry: entries[2]! },
  draft: { type: "draft", text: "The price is $129" },
  status: { type: "status", status: { kind: "waiting", cards: 1, alsoWorking: false } },
  state: { type: "state", state: { kind: "choose_ai", firstRun: true, reason: null } },
  problem: { type: "problem", text: "Couldn't save the thread" },
  pull: { type: "pull", model: "qwen3.5:9b", completed: 1_000, total: 8_000 },
  meter: { type: "meter", meter: { kind: "per_call", spentUsd: null, capUsd: 20 } },
};

describe("the window's protocol (phone-apps.md: the same messages over the phone's link)", () => {
  it("carries every request, answer and event through JSON unchanged", () => {
    for (const message of [...Object.values(requests), ...Object.values(answers), ...Object.values(events)]) {
      expect(JSON.parse(JSON.stringify(message))).toEqual(message);
    }
  });
});
