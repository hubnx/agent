// What a person sees on Telegram for step 3b's items (docs/decisions/v1-step3.md › 3b: Telegram), as text: a reply
// with its one-line receipt, and a card too long to show whole, before and after "Show all". Telegram's own channel
// runs against the stand-in Bot API on this computer (never Telegram), so the words are exactly what the bot sends.
// Writes local/telegram-preview/messages.txt (cleared first).
//
//   pnpm exec node scripts/telegram-preview.ts
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { AskedCard } from "../core/src/agent/guard.ts";
import { telegramApi } from "../core/src/channels/telegram/api.ts";
import { telegramChannel } from "../core/src/channels/telegram/channel.ts";
import { standInBotApi } from "../core/src/channels/telegram/stand-in.ts";
import { telegramState } from "../core/src/channels/telegram/state.ts";

const out = path.resolve(import.meta.dirname, "..", "local", "telegram-preview");
await rm(out, { recursive: true, force: true });
await mkdir(out, { recursive: true });
const folder = await mkdtemp(path.join(tmpdir(), "surehand-telegram-preview-"));
const token = "123456:preview-only-token-for-this-script";
const person = 42;
const telegram = await standInBotApi({ token });
const channel = telegramChannel({ api: telegramApi(token, { base: telegram.base }), state: telegramState(folder), attachments: { dataFolder: folder, toolsFolder: `${folder}-files`, timeZone: "UTC" }, onMessage: async () => "answered", onProblem: (text) => console.error(text), pollSeconds: 1 });
const until = async (condition: () => boolean) => {
  for (const started = Date.now(); !condition() && Date.now() - started < 10_000; ) await new Promise((resolve) => setTimeout(resolve, 50));
};
/** As the chat shows it: tags gone, escapes read back. */
const shown = (html: string) => html.replace(/<[^>]+>/g, "").replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&amp;", "&");
const buttons = (markup: unknown) => ((markup ?? []) as { text: string }[][]).map((row) => row.map((button) => `[ ${button.text} ]`).join(" ")).join("\n");

try {
  await channel.start();
  const { link } = await channel.pairingLink();
  telegram.message(person, `/start ${new URL(link).searchParams.get("start")}`);
  await until(() => channel.paired() !== null);
  const from = telegram.sent.length;

  // A reply that acted, with its one-line receipt.
  await channel.tell("Set up: I'll remind you to water the plants every hour, and I didn't send the email to Bo.", {
    receipt: {
      lines: [
        { kind: "done", what: "Set up the schedule “Water”", when: "9:16 AM", why: null },
        { kind: "done", what: "Sent an email to Ann", when: "9:16 AM", why: null },
        { kind: "not_done", what: "Not sent: an email to Bo", when: "9:17 AM", why: "you said no" },
      ],
      cost: "2¢ · $4.12 of your $20 this month",
    },
  });
  await until(() => telegram.sent.length > from);

  // A card too long to show whole: Show all first, its yes only after.
  const long = Array.from({ length: 180 }, (_, line) => `Line ${line + 1} of the newsletter draft to everyone on the list.`).join("\n");
  const card: AskedCard = { tool: "send_email", summary: "Send an email to the garden club list", content: long, recipient: "club@example.com", costUsd: null, undoable: false, cameAfter: null, yes: "Send", no: "Don't send", done: "Sent", notDone: "Not sent", object: "an email to the garden club list", facts: [], offerAlways: null, callId: "call-1", answerBy: new Date(Date.now() + 15 * 60_000).toISOString(), timeZone: "America/Los_Angeles", source: { kind: "person", at: new Date().toISOString(), words: "send the newsletter" } };
  const asked = channel.askPerson(card, new AbortController().signal);
  await until(() => telegram.sent.some((sent) => sent.text.includes("garden club")));
  const cardMessage = telegram.sent.find((sent) => sent.text.includes("garden club"))!;
  const showAll = (cardMessage.buttons as { callback_data: string }[][])[0]![0]!;
  const before = telegram.sent.length;
  telegram.tap(person, person, cardMessage.messageId, showAll.callback_data);
  await until(() => telegram.calls.some((call) => call.method === "editMessageText" && JSON.stringify(call.body["reply_markup"] ?? "").includes(":y")));
  const edited = telegram.calls.find((call) => call.method === "editMessageText" && JSON.stringify(call.body["reply_markup"] ?? "").includes(":y"))!;
  const yes = (edited.body["reply_markup"] as { inline_keyboard: { callback_data: string }[][] }).inline_keyboard[0]![0]!;
  telegram.tap(person, person, cardMessage.messageId, yes.callback_data);
  await asked;
  await until(() => telegram.calls.some((call) => call.method === "editMessageText" && String(call.body["text"]).includes("You chose")));

  const lines: string[] = ["What the person sees on Telegram, in order (the stand-in Bot API's log).", ""];
  lines.push("── A reply that acted, with its one-line receipt ──", shown(telegram.sent[from]!.text), "");
  const cardText = shown(cardMessage.text);
  lines.push("── A card too long to show whole (its long middle cut here) ──", `${cardText.slice(0, 260)}\n…\n${cardText.slice(-260)}`, buttons(cardMessage.buttons), "");
  lines.push(`── After Show all: the whole text, in ${telegram.sent.length - before} message(s) of its own (first and last lines here) ──`);
  for (const sent of telegram.sent.slice(before)) lines.push(`${shown(sent.text).split("\n")[0]} … ${shown(sent.text).split("\n").at(-1)}`);
  lines.push("", "── Then the card offers its yes ──", buttons((edited.body["reply_markup"] as { inline_keyboard: unknown }).inline_keyboard), "");
  const last = telegram.calls.filter((call) => call.method === "editMessageText").at(-1)!;
  lines.push("── After Send ──", shown(String(last.body["text"])).split("\n").at(-1) ?? "");
  await writeFile(path.join(out, "messages.txt"), `${lines.join("\n")}\n`);
  console.log(lines.join("\n"));
} finally {
  await channel.stop();
  await telegram.close();
  await rm(folder, { recursive: true, force: true });
}
