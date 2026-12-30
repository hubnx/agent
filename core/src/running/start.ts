// One person's hubnx Agent, running: the folders and sandbox, the model under the cap, the one conversation across every
// channel, schedules and tools, wired together (docs/port/telegram.md › 8, docs/decisions/v1-app.md › 6). Both the
// command (cli/) and the app (app/) start it. Everything here is wiring; each part's rules live in its own module.

import { randomUUID } from "node:crypto";
import { recordSandboxStart } from "./sandbox-starts.ts";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { importTools, openSession, scheduledModelRuns, scheduleTools, type AskedCard, type AskPerson, type CapAnswer, type PersonAnswer, type SafeTool } from "../agent/index.ts";
import type { Channel, ChannelMaker } from "../channels/channel.ts";
import { noteLocalSpeed, ollamaPlace, providerFor, seesPictures, withLocalSpeed, type ModelError, type ModelProvider, type RouteCredential } from "../models/index.ts";
import { cappedProvider, fileGrantStore, fileSpendLedger, grantsPath, taskAllowance, taskAllowanceUsd, tryFileLock, type SpendingLimit } from "../safety/index.ts";
import { calendarDate, calendarDay, scheduleManager, scheduleStore, spendingMonth, spendingMonthStart, startSchedules, type ModelRun, type ModelRunResult, type SaidBy } from "../schedules/index.ts";
import { calendarTools } from "../calendar/index.ts";
import { emailTools, type StandInServers } from "../email/index.ts";
import { letForgottenGo } from "../memory/index.ts";
import { logRows, type LogRow } from "./log.ts";
import { metUserAgent, metWeather } from "../places/weather.ts";
import { weatherTool } from "../tools/weather-tool.ts";
import { checkFolders, commandTools, fileTools, installedSkills, mcpServers, skillsSection, skillTools, startSandbox, stopSandbox, webTools, type Folders, type Sandbox } from "../tools/index.ts";
import { cardOutcomes } from "./card-outcomes.ts";
import { personConversation, type SwitchedAi } from "./conversation.ts";
import { systemPrompt } from "./prompt.ts";
import { isQuietHour } from "./quiet-hours.ts";
import { receiptFor } from "./receipt.ts";
import { replyDraft } from "./reply-draft.ts";
import { scheduleModelOf, writeSettings, type Settings } from "./settings.ts";

/** The settings that change while hubnx Agent runs; the AI changes by a restart and a fresh start (v1-step2.md › How). */
export type LiveSettings = Partial<Pick<Settings, "monthlyCapUsd" | "quietHours">>;

/** What a schedule says to the person, a reminder, a brief, a watch's find or its own trouble, for the system's notice. */
export type ScheduleSaid = { readonly schedule: string; readonly text: string; readonly silent: boolean };
import { statusTracker, type Status } from "./status.ts";
import { askEverywhere } from "./ask-everywhere.ts";
import { applyAssistant, checkedAssistant, defaultAssistantName, toneState, type Assistant, type AssistantChange } from "./assistant.ts";

export type SurehandOptions = {
  readonly dataFolder: string;
  readonly settings: Settings;
  /** The model's sign-in or key, from wherever the caller keeps it (the keychain, the app's safe storage). */
  readonly credential: RouteCredential;
  /** Each channel; the first is also where a schedule's card is asked, until a card can be answered on any (v1 step 3). */
  readonly channels: readonly ChannelMaker[];
  /** A problem the person must see outside the channels: printed by the command, shown by the app. */
  readonly onProblem: (text: string) => void;
  /** What hubnx Agent is doing, whenever it changes: the app's menu-bar line. */
  readonly onStatus?: (status: Status) => void;
  /** A schedule's words, as they go to every channel: the app shows a system notice for each. `silent`: without a sound. */
  readonly onScheduleSaid?: (said: ScheduleSaid) => void;
  /** For tests: the model (a scripted one), the clock (quiet hours) and how long a card waits (15 minutes). */
  readonly provider?: ModelProvider;
  readonly now?: () => Date;
  readonly answerTimeoutMs?: number;
  /** For tests: how long before a channel that couldn't start is tried again (a minute, then doubling). */
  readonly channelRetryMs?: number;
  /** The connected mailbox's app password, from the key store, read at each mail step (v1-step5.md). */
  readonly emailPassword?: () => Promise<string | null>;
  /** A check run's stand-in mail servers (unpackaged only). */
  readonly emailStandIn?: StandInServers | null;
  /** The provider turned down the saved app password during a mail step (step 5's review, E11). */
  readonly onEmailSignInRefused?: () => void;
  /** The calendar's address or iCloud's app-specific password, from the key store (v1-step5.md › 5c). */
  readonly calendarSecret?: () => Promise<string | null>;
  /** A check run's stand-in CalDAV server (unpackaged only). */
  readonly caldavServer?: string | null;
  /**
   * The weather from MET Norway (v1-step2.md › 2c): the app's version, for the User-Agent its terms ask for
   * (weather.ts › metUserAgent), and a check run's stand-in for its forecasts (unpackaged only). Without it, no weather
   * tool: the brief's weather comes through web search where the AI has it (the command, until it has a version).
   */
  readonly weather?: { readonly appVersion: string; readonly forecastAddress: string | null };
};

export async function startSurehand(options: SurehandOptions) {
  const release = await holdRunning(options.dataFolder);
  try {
    const folders = await checkFolders({ data: options.dataFolder, tools: options.settings.toolsFolder });
    const sandbox = await startSandbox(folders);
    await recordSandboxStart(options.dataFolder, sandbox.kind === "ready" ? { at: new Date().toISOString(), ready: true, readOnly: sandbox.readOnly } : { at: new Date().toISOString(), ready: false, reason: sandbox.reason }).catch((error: unknown) => console.error(`surehand_sandbox_start_unrecorded: ${String(error)}`));
    try {
      const running = await wire(options, folders, sandbox);
      return {
        ...running,
        async stop(): Promise<void> {
          await running.stop();
          await release();
        },
      };
    } catch (error) {
      // Nothing is left running when it can't start.
      await stopSandbox();
      throw error;
    }
  } catch (error) {
    await release();
    throw error;
  }
}

export type RunningSurehand = Awaited<ReturnType<typeof startSurehand>>;

/**
 * One hubnx Agent per data folder: two (the app and the command) would run turns on one conversation at once, and
 * Telegram lets only one of them poll. Held by the system, so a crashed one never blocks the next (safety/file-lock.ts).
 */
async function holdRunning(dataFolder: string): Promise<() => Promise<void>> {
  await mkdir(dataFolder, { recursive: true, mode: 0o700 });
  const release = Promise.withResolvers<void>();
  const took = Promise.withResolvers<boolean>();
  const holding = tryFileLock(join(dataFolder, "running"), async () => {
    took.resolve(true);
    await release.promise;
  });
  holding.then((result) => took.resolve(result.held), (error: unknown) => took.reject(error));
  if (!(await took.promise)) throw new Error("hubnx Agent is already running on this computer, in the app or in a terminal: close that one first.");
  return async () => {
    release.resolve();
    await holding;
  };
}

async function wire(options: SurehandOptions, folders: Folders, sandbox: Sandbox) {
  let settings = options.settings;
  const { dataFolder } = options;
  const now = options.now ?? (() => new Date());
  if (sandbox.kind === "unavailable") options.onProblem(`Commands, skills and tool servers are off on this computer: ${sandbox.reason}.`);
  const chosen = options.provider ?? providerFor(settings.route, options.credential);
  // The free AI's speed on this computer, each call measured and kept, where the model sat asked after it
  // (v1-step8.md › 3). Never in the turn's way: a measure that can't be kept is logged and dropped. LM Studio doesn't
  // say where its model sits, so its replies are kept with no place: slow there only under 10 words a second.
  const placeOf = settings.route === "ollama" ? ollamaPlace : settings.route === "lmstudio" ? async () => null : null;
  const inner =
    placeOf !== null
      ? withLocalSpeed(chosen, (model, seconds, tokensPerSecond) =>
          placeOf(model)
            .then((place) => noteLocalSpeed(dataFolder, model, { seconds, tokensPerSecond, place }))
            .catch((error: unknown) => console.error(`surehand_local_speed_unrecorded: ${error instanceof Error ? error.message : String(error)}`)),
        )
      : chosen;
  // The month and the day turn at midnight where the person is (they can change their zone in Settings).
  const ledger = fileSpendLedger(dataFolder, { timeZone: () => settings.timeZone });
  const grants = fileGrantStore(grantsPath(dataFolder));
  const mcp = mcpServers(folders, sandbox);
  const status = statusTracker(options.onStatus);
  const cards = cardOutcomes();
  // Schedules start at once, but what they use (the channels, the model runs) is made after them, from parts that
  // need their runner: they wait for it, rather than reach for something not there yet.
  const channelsReady = Promise.withResolvers<readonly Channel[]>();
  // A start that fails rejects it, so a schedule's run waiting on it ends instead of holding the stop for ever (step
  // 1's review, finding 2); nothing else waits on it then.
  channelsReady.promise.catch(() => undefined);
  const runsReady = Promise.withResolvers<(run: ModelRun) => Promise<ModelRunResult>>();
  let channels: readonly Channel[] = [];
  const quiet = () => ({ silent: isQuietHour(now(), settings.timeZone, settings.quietHours) });

  /**
   * A schedule's message or a warning, on every channel; silent at night, unless it's what the person set for this very
   * hour. Fails only if no channel took it.
   */
  async function tellEveryone(text: string, by?: SaidBy): Promise<void> {
    await channelsReady.promise;
    const delivery = by?.atChosenHour ? { silent: false } : quiet();
    if (by) options.onScheduleSaid?.({ schedule: by.schedule, text, ...delivery });
    // The channels running now: one that couldn't start joins once it does.
    const ready = channels;
    const sent = await Promise.allSettled(ready.map((channel) => channel.tell(text, { delivery })));
    sent.forEach((result, index) => {
      if (result.status === "rejected") options.onProblem(`A message couldn't reach ${ready[index]!.name}: ${result.reason instanceof Error ? result.reason.message : String(result.reason)}`);
    });
    if (sent.every((result) => result.status === "rejected")) throw new Error("No channel took the message");
  }

  // The person's conversation's (v1-screens.md › Step 3): at the cap a task may finish a little past it, and a card
  // says what the next step could cost when that's a large share of what's left. Schedules have their own limits.
  const allowance = taskAllowance(() => spendingMonth(now(), settings.timeZone));
  let lastWorstCaseUsd: number | null = null;
  const capped = (limit?: SpendingLimit) =>
    cappedProvider(inner, {
      route: settings.route,
      // Read at each call, so a cap changed in Settings holds from the next call on, with nothing restarted.
      get capUsd() {
        return settings.monthlyCapUsd;
      },
      ledger,
      ...(limit ? { limit } : { allowance, onReserved: (usd: number) => void (lastWorstCaseUsd = usd) }),
      onWarning: (share, spent, cap) => void tellEveryone(`You've used ${Math.round(share * 100)}% of this month's $${cap.toFixed(2)} cap ($${spent.toFixed(2)}).`).catch(() => undefined),
      onLedgerError: () => options.onProblem("A call's cost couldn't be written to the spending record; its worst case stays counted."),
      catalogPrice: settings.catalogPrice,
    });

  // A schedule's model runs, each stoppable from the menu bar's Stop as well as by closing.
  const scheduleRuns = new Set<AbortController>();
  const schedules = startSchedules({
    dataFolder,
    // A schedule's limit turns with the spending record's month, in the person's zone.
    timeZone: () => settings.timeZone,
    tell: tellEveryone,
    askModel: async (run) => {
      const stopper = new AbortController();
      scheduleRuns.add(stopper);
      // A task of its own: its cards and tools are counted as its work (status.ts).
      const work = status.begin(run.schedule.name);
      try {
        return await work.run(async () => (await runsReady.promise)({ ...run, signal: AbortSignal.any([run.signal, stopper.signal]) }));
      } finally {
        scheduleRuns.delete(stopper);
        work.end();
      }
    },
    onError: (_event, id, error) => options.onProblem(`A schedule (${id}) ran into trouble: ${error instanceof Error ? error.message : String(error)}`),
  });

  // One forecast cache for as long as hubnx Agent runs, across conversations (weather.ts).
  const weather = options.weather ? weatherTool(metWeather({ userAgent: metUserAgent(options.weather.appVersion), ...(options.weather.forecastAddress ? { forecastAddress: options.weather.forecastAddress } : {}) })) : null;
  // Built once per conversation: a series' tools and instructions stay fixed (core/src/agent/session.ts).
  let withheld: readonly string[] = [];
  const tools = async (): Promise<SafeTool[]> => {
    const servers = await mcp.toolsForConversation();
    withheld = servers.withheld;
    return [
      ...fileTools(folders, { sandbox }),
      ...webTools(),
      ...(weather ? [weather] : []),
      // The person's mailbox, once connected in Settings › Email (v1-step5.md).
      ...(settings.email && options.emailPassword ? emailTools({ account: settings.email, password: options.emailPassword, standIn: options.emailStandIn ?? null, now, ...(options.onEmailSignInRefused ? { onSignInRefused: options.onEmailSignInRefused } : {}) }) : []),
      // The person's calendar, once connected in Settings › Calendar (v1-step5.md › 5c).
      ...(settings.calendar && options.calendarSecret ? calendarTools({ setting: settings.calendar, secret: options.calendarSecret, caldavServer: options.caldavServer ?? null, timeZone: () => settings.timeZone, now, ...(settings.email ? { ownAddresses: [settings.email.address] } : {}) }) : []),
      ...commandTools(sandbox),
      ...skillTools(folders, sandbox),
      ...scheduleTools({ dataFolder, timeZone: settings.timeZone, runner: schedules.runner, ledger }),
      ...importTools({ dataFolder }),
      ...servers.tools,
    ];
  };
  const base = async (askPerson: AskPerson) => ({
    dataFolder,
    route: settings.route,
    model: settings.model,
    buildSystemPrompt: async () => systemPrompt({ skills: skillsSection(await installedSkills(folders)), withheld, webSearch: inner.webSearch !== undefined, calendar: settings.calendar !== null && options.calendarSecret !== undefined, weather: weather !== null }),
    // Each tool's run counted as its task's work, even beside a card waiting (status.ts; step 3's review, core 5).
    tools: (await tools()).map((tool): SafeTool => ({ ...tool, run: (input, signal, call) => status.toolRunning(() => tool.run(input, signal, call)) })),
    askPerson,
    grants,
    timeZone: settings.timeZone,
    onRecorded: cards.recorded,
    // Only the channel the no was given on has its reason; asked of each, it's handed over once.
    noReason: (callId: string) => channels.reduce<string | null>((found, channel) => found ?? channel.noReason?.(callId) ?? null, null),
  });
  // A schedule's card is asked once the channels exist (a run can ask before they've started), on every one, with a
  // sound on the first only, and silently at night (v1-step3.md › 3a).
  const askForSchedule: AskPerson = async (card, signal) => {
    await channelsReady.promise;
    const everywhere = channels;
    const first = everywhere[0];
    if (!first) throw new Error("There's no channel to ask the person on");
    cards.asked(card.callId, everywhere, card.batch?.map((item) => item.callId));
    return status.waitingOn(card.callId, askEverywhere(everywhere, card, signal, (channel) => ({ silent: quiet().silent || channel !== first })));
  };
  /** One reply's worst case, said on a card when it's over a tenth of what's left this month. */
  const spendingNote = async (): Promise<string | null> => {
    if (lastWorstCaseUsd === null) return null;
    const left = Math.max(settings.monthlyCapUsd - (await ledger.spentInMonth(now())), 0);
    if (!(lastWorstCaseUsd > left / 10)) return null;
    // Whole cents, the worst case rounded up and what's left down, so neither looks better than it is.
    const cents = (amount: number, round: (cents: number) => number) => {
      const whole = round(amount * 100);
      return whole < 100 ? `${whole}¢` : `$${(whole / 100).toFixed(2)}`;
    };
    return `The AI's next step could cost up to ${cents(lastWorstCaseUsd, Math.ceil)}, of the ${cents(left, Math.floor)} left this month`;
  };
  /** At the cap, asked on every channel: may this task go on, up to $1 more? The cap itself stays as it is. */
  const answerAtCap =
    (askPerson: AskPerson) =>
    async (refusal: ModelError, signal: AbortSignal): Promise<CapAnswer | null> => {
      const spent = await ledger.spentInMonth(now());
      // Not offered when $1 more couldn't cover this step at all: the refusal says why, never a yes that does nothing (core 1).
      if (refusal.refusedUsd && !allowance.wouldCover(settings.monthlyCapUsd, spent, refusal.refusedUsd.worstCase)) return null;
      const waitMs = options.answerTimeoutMs ?? 15 * 60_000;
      const callId = `cap-${randomUUID()}`;
      // "would go over", not "is reached": the cap may be a little way off, and the next step the one that goes over it.
      const summary = `This step would go over your monthly cap of $${settings.monthlyCapUsd.toFixed(2)}`;
      const card: AskedCard = {
        tool: "spending_cap",
        summary,
        content: null,
        recipient: null,
        costUsd: null,
        undoable: true,
        cameAfter: null,
        yes: `Finish just this task, up to $${taskAllowanceUsd} more`,
        no: "Stop here",
        done: `Allowed up to $${taskAllowanceUsd} more for this task`,
        notDone: "Stopped at your cap",
        object: "this task",
        facts: [`$${spent.toFixed(2)} spent this month`, `Resets on ${calendarDate(spendingMonthStart(now(), settings.timeZone, "next"), settings.timeZone)}`, "After this task, your cap holds again"],
        offerAlways: null,
        changeSetting: "monthly_cap",
        callId,
        answerBy: new Date(now().getTime() + waitMs).toISOString(),
        timeZone: settings.timeZone,
        source: null,
      };
      // The deadline by the clock, not a timer a sleeping computer pauses (core 8).
      const timeUp = new AbortController();
      const clock = setInterval(() => now().getTime() >= Date.parse(card.answerBy) && timeUp.abort(), Math.min(10_000, Math.max(5, waitMs / 4)));
      const timer = setTimeout(() => timeUp.abort(), waitMs);
      const answer = await askPerson(card, AbortSignal.any([signal, timeUp.signal]))
        .catch((): PersonAnswer => "no")
        .finally(() => (clearInterval(clock), clearTimeout(timer)));
      // Stopped: the person said nothing, so nothing is logged as their no (core 8).
      if (signal.aborted) {
        cards.forget(callId);
        return null;
      }
      if (answer === "yes_once" || answer === "yes_always") {
        allowance.grant(settings.monthlyCapUsd, await ledger.spentInMonth(now()));
        cards.settle(callId, { kind: "done", at: now().toISOString() });
        return { callId, summary, answer: "yes_once", lapse: () => allowance.lapse() };
      }
      if (timeUp.signal.aborted) {
        cards.settle(callId, { kind: "no_answer", answerBy: card.answerBy, asleepUntil: null });
        return { callId, summary, answer: "no_answer_in_time", lapse: null };
      }
      cards.forget(callId);
      return { callId, summary, answer: "no", lapse: null };
    };

  // Schedules run on their own model, the company's lowest-cost one unless the person chose (v1-step2.md › 2d).
  runsReady.resolve(scheduledModelRuns({ session: { ...(await base(askForSchedule)), model: scheduleModelOf(settings) }, providerFor: (limit) => capped(limit), providerName: inner.displayName }));

  // The person's reply as it's written, to the channels that show it growing; a schedule's runs never stream.
  const draft = replyDraft((text) => {
    for (const channel of channels) channel.draft?.(text);
  });
  const conversation = await personConversation({
    open: async (number, askPerson, handover) => openSession({ ...(await base(askPerson)), sessionKey: `main-${number}`, provider: capped(), memory: "loaded", onText: draft.add, onTextWithdrawn: draft.withdraw, onCapReached: answerAtCap(askPerson), spendingNote, ...(handover ? { handover } : {}), ...(options.answerTimeoutMs ? { answerTimeoutMs: options.answerTimeoutMs } : {}) }),
    conversation: settings.conversation,
    saveConversation: async (number) => {
      settings = { ...settings, conversation: number };
      await writeSettings(dataFolder, settings);
    },
    channels: () => channels,
    status,
    cards,
    receiptFor: (reply) => receiptFor(reply, { route: settings.route, capUsd: settings.monthlyCapUsd, ledger, now: now() }),
    seesPictures: () => seesPictures(settings.route, settings.model),
  });

  const made = options.channels.map((make) => {
    const channel: Channel = make(
      (message) => conversation.answer(channel, message),
      (callId) => conversation.askAgain(channel, callId),
    );
    return channel;
  });
  // A name the person chose reaches a channel with a name of its own (Telegram's bot), at each start, so a bot
  // connected later takes it too; BotFather's name stays while they keep hubnx Agent's.
  const giveName = async (channel: Channel) => {
    if (settings.assistant.name !== defaultAssistantName) await channel.named?.(settings.assistant.name).catch(() => options.onProblem(`Telegram's bot couldn't take the name ${settings.assistant.name} just now; it keeps its old one.`));
  };
  // The first channel is the one hubnx Agent is for here (the window, or Telegram in a terminal): it has to start. Any
  // other that can't (Telegram offline at login, blocked, its token revoked) is said in plain words and tried again,
  // and never stops the rest (step 3's review, app 1).
  const [first, ...others] = made;
  try {
    if (first) {
      await first.start();
      await giveName(first);
    }
  } catch (error) {
    // The person reads why in plain words (each channel says its own refusal); the caller stops the sandbox.
    channelsReady.reject(error);
    await schedules.stop();
    await mcp.stopAll();
    throw error;
  }
  channels = first ? [first] : [];
  let closingDown = false;
  let assistantChanges: Promise<unknown> = Promise.resolve();
  const retries = new Set<ReturnType<typeof setTimeout>>();
  const startLater = (channel: Channel, waitMs: number) => {
    const timer = setTimeout(() => {
      retries.delete(timer);
      void startOther(channel, Math.min(waitMs * 2, 30 * 60_000));
    }, waitMs);
    retries.add(timer);
  };
  async function startOther(channel: Channel, nextWaitMs: number): Promise<void> {
    if (closingDown) return;
    try {
      await channel.start();
    } catch (error) {
      const minutes = Math.round(nextWaitMs / 60_000);
      options.onProblem(`${channel.name} couldn't start: ${error instanceof Error ? error.message : String(error)} hubnx Agent works on without it, and tries again in ${minutes <= 1 ? "a minute" : `${minutes} minutes`}.`);
      startLater(channel, nextWaitMs);
      return;
    }
    // Stopped while it was starting: let go of it again.
    if (closingDown) return void (await channel.stop());
    channels = [...channels, channel];
    await giveName(channel);
  }
  for (const channel of others) await startOther(channel, options.channelRetryMs ?? 60_000);
  channelsReady.resolve(channels);
  // Lines forgotten more than 30 days ago are let go from the record of changes: now, then hourly (v1-step4.md ›
  // Decided 3; hourly, since a sleeping Mac's timers miss the time it slept: step 4's review).
  const letGo = () => letForgottenGo(options.dataFolder, now(), (at) => calendarDate(new Date(at), settings.timeZone, now()), (at) => calendarDay(at, settings.timeZone)).catch((error: unknown) => options.onProblem(`hubnx Agent couldn't let go of lines forgotten over 30 days ago: ${error instanceof Error ? error.message : String(error)}. It tries again within the hour.`));
  void letGo();
  const housekeeping = setInterval(() => void letGo(), 60 * 60_000);
  housekeeping.unref?.();

  return {
    /** Everything working stops: the turn under way and any schedule's model run (the menu bar's Stop). */
    stopWork(): boolean {
      const stopped = conversation.stopTurn() || scheduleRuns.size > 0;
      for (const run of scheduleRuns) run.abort();
      return stopped;
    },
    /** As `/new`, said on `from`; `switched` when the AI changed, with the handover the one before wrote. */
    newConversation: (from: Channel, switched?: SwitchedAi) => conversation.newConversation(from, switched),
    /** What the current AI writes for the next before a switch (null: nothing, or it couldn't and there's no summary). */
    handover: () => conversation.handover(),
    /** "Ask me again" on a card that got no answer, asked on `from`. */
    askAgain: (from: Channel, callId: string) => conversation.askAgain(from, callId),
    /** Settings that hold from now on without a restart (the cap, quiet hours), kept in settings.json. */
    async changeSettings(changes: LiveSettings): Promise<Settings> {
      settings = { ...settings, ...changes };
      await writeSettings(dataFolder, settings);
      return settings;
    },
    settings: () => settings,
    /**
     * The person's assistant changed in Settings: its block in SOUL.md (asked first where they edited it by hand),
     * then the settings, then the channels told a new name (Telegram's bot takes it).
     */
    changeAssistant(given: Assistant, how: { readonly replaceEdited: boolean }): Promise<AssistantChange> {
      // One change at a time, each from the last one's result: two quick choices can't undo each other (app 2).
      const change = assistantChanges.then(async (): Promise<AssistantChange> => {
        const next = checkedAssistant(given);
        if (typeof next === "string") throw new Error(next);
        const before = settings.assistant;
        const changed = await applyAssistant(dataFolder, before, next, how);
        if (changed.kind !== "done") return changed;
        settings = { ...settings, assistant: next };
        await writeSettings(dataFolder, settings);
        if (next.name !== before.name) for (const channel of channels) await channel.named?.(next.name).catch(() => options.onProblem(`Telegram's bot couldn't take the name ${next.name} just now; it keeps its old one.`));
        return changed;
      });
      assistantChanges = change.catch(() => undefined);
      return change;
    },
    /** Whether SOUL.md's block is as Settings wrote it, or edited by hand since. */
    toneState: () => toneState(dataFolder, settings.assistant),
    /** What this month's calls cost so far, by the spending record. */
    spentThisMonth: () => ledger.spentInMonth(now()),
    /** The person's schedules, as the Schedules sheet shows and changes them (v1-step3.md › 3b). */
    schedules: scheduleManager({ store: schedules.runner.store, runner: schedules.runner, ledger, now }),
    /** One of the person's days in the log, YYYY-MM-DD in their zone, newest first (v1-step3.md › 3a). */
    async log(day: string): Promise<readonly LogRow[]> {
      const store = scheduleStore(dataFolder);
      return logRows({
        dataFolder,
        timeZone: settings.timeZone,
        day,
        tools: await tools(),
        // What's running now, not a guess from the log's last line (step 3's review, core 3).
        turnUnderWay: conversation.busy() ? `main-${conversation.number()}` : null,
        waitingCalls: status.waitingCalls(),
        scheduleRecords: async () => Promise.all((await store.ids()).map(async (id) => ({ id, events: await store.events(id) }))),
        schedule: async (id) => {
          const state = await store.state(id).catch(() => null);
          return state ? { name: state.definition.name, runningSlot: state.openRun?.slot ?? null } : null;
        },
      });
    },
    /**
     * Stops everything, in order: the turn under way and the schedules' runs first (so a card they wait on isn't
     * taken as the person's no), then each answer is said, then the channels, the tool servers and the sandbox.
     */
    async stop(): Promise<void> {
      // A channel waiting to be tried again isn't.
      closingDown = true;
      clearInterval(housekeeping);
      for (const timer of retries) clearTimeout(timer);
      retries.clear();
      // Told first, so a card the closing withdraws says hubnx Agent closed, not "no longer needed" (finding 9).
      for (const channel of channels) channel.closing();
      conversation.close();
      await schedules.stop();
      await conversation.settled();
      for (const channel of channels) await channel.stop();
      await mcp.stopAll();
      await stopSandbox();
    },
  };
}
