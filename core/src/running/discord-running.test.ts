// Discord in the running core (0.3 item 3): a message from the person's chat starts a turn, the turn's card is asked on
// Discord and in the window, and one answer settles both. Against the stand-in Discord (never Discord itself), like
// running.test.ts's Telegram. Darwin only, as that is: the running core starts its sandbox.
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { appChannel, type ThreadEntry, type WindowEvent } from "../channels/app/index.ts";
import { cardOutcomeWords, type ChannelMaker } from "../channels/channel.ts";
import { discordChannelMaker, discordState } from "../channels/discord/index.ts";
import { fakeDiscordToken, standInDiscord } from "../channels/discord/stand-in.ts";
import type { ModelEvent, ModelProvider, Usage } from "../models/index.ts";
import { defaultSettings } from "./settings.ts";
import { startSurehand } from "./start.ts";

const token = fakeDiscordToken();
const person = "4242424242424242";
const stranger = "6666666666666666";
const usage: Usage = { inputTokens: 10, outputTokens: 10, cachedInputTokens: 0, cacheWriteInputTokens: 0, reportedCostUsd: null };
const call = (id: string, name: string, input: unknown): ModelEvent[] => [{ type: "tool_call", call: { id, name, input } }, { type: "done", stopReason: "tool_calls", usage }];
const reply = (text: string): ModelEvent[] => [{ type: "text", delta: text }, { type: "done", stopReason: "finished", usage }];
const waterEveryHour = call("c1", "set_schedule", { name: "Water", timing: { kind: "every", minutes: 60 }, action: { kind: "tell", text: "Water the plants" } });
const scripted = (script: ModelEvent[][]): ModelProvider => ({
  displayName: "Scripted",
  async *stream() {
    for (const event of script.shift() ?? reply("ok")) yield event;
  },
});

let root: string;
let discord: Awaited<ReturnType<typeof standInDiscord>>;
let stop: (() => Promise<void>) | null = null;
beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), "surehand-running-discord-")));
  discord = await standInDiscord({ token });
});
afterEach(async () => {
  await stop?.();
  stop = null;
  await discord.close();
  await rm(root, { recursive: true, force: true });
});

const until = async (condition: () => boolean, ms = 15_000) => {
  for (const started = Date.now(); !condition() && Date.now() - started < ms; ) await new Promise((resolve) => setTimeout(resolve, 25));
  expect(condition()).toBe(true);
};
const windowCard = (events: readonly WindowEvent[]) =>
  events.flatMap((event) => (event.type === "entry" ? [event.entry] : [])).filter((entry): entry is Extract<ThreadEntry, { kind: "card" }> => entry.kind === "card").at(-1);

/** hubnx Agent started with the window and a Discord already paired (as Settings leaves it), asked to set up a reminder. */
async function askedAboutAReminder() {
  const dataFolder = join(root, "data");
  await discordState(dataFolder).setOwner({ userId: person, channelId: discord.chatWith(person), pairedAt: new Date().toISOString(), botName: "hubnx-agent-test", userName: "ann" });
  const events: WindowEvent[] = [];
  const onProblem = () => undefined;
  const makers: ChannelMaker[] = [(answer) => appChannel({ dataFolder, attachments: { toolsFolder: join(dataFolder, "files"), timeZone: "UTC" }, onMessage: answer, onEvent: (event) => events.push(event), onProblem }), discordChannelMaker({ dataFolder, token, attachments: { toolsFolder: `${dataFolder}-files`, timeZone: "UTC" }, onProblem, base: discord.base })];
  const surehand = await startSurehand({ dataFolder, settings: { ...defaultSettings(), toolsFolder: join(root, "hubnx Agent"), timeZone: "UTC" }, credential: { kind: "none" }, channels: makers, onProblem, provider: scripted([waterEveryHour, reply("Set up.")]) });
  stop = () => surehand.stop();
  await until(() => discord.identifies.length === 1);
  discord.message(person, "Remind me to water the plants every hour");
  await until(() => discord.sent.some((message) => message.buttons.length > 0) && windowCard(events)?.ended === null);
  const shown = discord.sent.find((message) => message.buttons.length > 0)!;
  return { events, shown, yes: shown.buttons[0]![0]!.customId };
}

describe.runIf(process.platform === "darwin")("hubnx Agent, running, with Discord", () => {
  it("settles a card everywhere when the person presses Yes on Discord: the reply comes there, and the window's copy says where it was answered", async () => {
    const { events, shown, yes } = await askedAboutAReminder();
    expect(shown.text).toContain("Set up a schedule: “Water the plants”, every hour");
    discord.press(person, discord.chatWith(person), shown.messageId, yes);
    await until(() => discord.sent.some((message) => message.text.includes("Set up.")));
    await until(() => windowCard(events)?.ended?.kind === "done");
    const settled = windowCard(events)!;
    expect(cardOutcomeWords(settled.card, settled.ended!, settled.answeredOn ?? null)).toMatch(/^Set up · \d{1,2}:\d{2} (AM|PM) · answered on Discord$/);
    await until(() => discord.edits.some((edit) => edit.text.includes("Set up · ")));
    expect(discord.edits.at(-1)!.text).toMatch(/answered on Discord$/);
    expect(discord.edits.at(-1)!.buttons).toEqual([]);
  }, 60_000);

  it("is never settled by a stranger's press or a reaction in the running core, and the person's own press still works after", async () => {
    const { events, shown, yes } = await askedAboutAReminder();
    discord.press(stranger, discord.chatWith(stranger), shown.messageId, yes);
    discord.press(stranger, discord.chatWith(person), shown.messageId, yes);
    discord.reaction(stranger, discord.chatWith(person), shown.messageId);
    await until(() => discord.replies.length === 2);
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(windowCard(events)?.ended).toBeNull();
    expect(discord.sent.some((message) => message.text.includes("Set up."))).toBe(false);
    discord.press(person, discord.chatWith(person), shown.messageId, yes);
    await until(() => discord.sent.some((message) => message.text.includes("Set up.")));
  }, 60_000);
});
