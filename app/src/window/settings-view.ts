// Settings (docs/decisions/v1-step2.md › 2a): your AI and its key, the monthly limit and this month's spend, quiet
// hours, notifications, starting at login, hubnx Agent's folder, the time zone. hubnx Agent's own settings are read and
// changed through the core's process, the app's through the main process; each control saves as it changes, and says
// so, or says why not.
import { clockWords } from "@surehand/core/schedules";
import { githubPage, storePage } from "../shared/pages.ts";
import { tierCost, tierName, tierSpeed, words } from "../shared/words.ts";
import type { AppSettings, CalendarStatus, CoreSettings, DiscordStatus, EmailStatus, SurehandBridge, TelegramStatus } from "../shared/protocol.ts";
import { calendarView } from "./calendar-view.ts";
import { removalView } from "./removal-view.ts";
import { feedbackView } from "./feedback-view.ts";
import { emailView } from "./email-view.ts";
import { anyModelPicker } from "./any-model-view.ts";
import { assistantSection } from "./assistant-view.ts";
import { button, element } from "./dom.ts";
import { discordView } from "./discord-view.ts";
import { telegramView } from "./telegram-view.ts";

const hours = Array.from({ length: 24 }, (_, hour) => hour);
/** As the computer's clock shows it: "10:00 PM", or "22:00". */
const hourLabel = (hour: number) => clockWords(hour, 0);

/** `onPull`: told a download's progress, for the model Settings is downloading (main.ts passes `pull` events on). */
export function settingsView(dialog: HTMLDialogElement, surehand: SurehandBridge, openLink: (url: string) => void, changeAi: () => void, onPull: (place: string, listener: (model: string, completed: number, total: number) => void) => void) {
  const fail = (error: unknown) => words.settings.notSaved(error instanceof Error ? error.message : String(error));

  /** A line under a control that says it saved, or why not. */
  function feedback(): { readonly line: HTMLElement; say(text: string, kind: "saved" | "failed"): void } {
    const line = element("p", { className: "settings-feedback", attributes: { role: "status" } });
    return {
      line,
      say(text, kind) {
        line.textContent = text;
        line.dataset["kind"] = kind;
      },
    };
  }

  /** Feedback, and what helps strangers find hubnx Agent: said here, never asked in a window of its own (2026-12-30). */
  function feedbackSection(app: AppSettings): HTMLElement {
    const fromStore = app.updateSource === "microsoft_store";
    return section(
      words.feedback.sectionTitle,
      element("div", { className: "settings-actions" }, button(words.feedback.open, () => void feedbackView(dialog, surehand, { withLog: false }, () => void render())), button(words.feedback.openLog, () => void feedbackView(dialog, surehand, { withLog: true }, () => void render()))),
      element("p", { className: "settings-help settings-praise", textContent: fromStore ? words.praise.askFromStore : words.praise.ask }),
      element("div", { className: "settings-actions" }, button(`${words.praise.star} ↗`, () => openLink(githubPage)), fromStore ? button(`${words.praise.rate} ↗`, () => openLink(storePage)) : null),
    );
  }

  /** About (docs/decisions/v1-step6.md › 1): the version, who updates it, and Check for updates where hubnx Agent checks. */
  function aboutSection(app: AppSettings): HTMLElement {
    const said = feedback();
    const checks = app.updateSource !== "microsoft_store" && app.updateSource !== "repo";
    const check = button(words.updates.check, () => {
      check.disabled = true;
      check.textContent = words.updates.checking;
      void surehand.app({ method: "check_updates" }).then(
        (result) => said.say(words.updates.checked[result.found], result.found === "unreachable" ? "failed" : "saved"),
        (error: unknown) => said.say(fail(error), "failed"),
      ).finally(() => {
        check.disabled = false;
        check.textContent = words.updates.check;
      });
    });
    // Go back, after its question: the version it restarts as, that this one won't come back, and the data's part.
    const actions = element("div", { className: "settings-actions" }, ...(checks ? [check] : []));
    const previous = app.previous;
    if (previous) {
      const ask = button(words.updates.goBack(previous.version), () => {
        const question = element("div", { className: "settings-confirm", attributes: { role: "group" } },
          element("p", { textContent: words.updates.goBackAsk(app.version, previous.version) }),
          previous.dataTakenAt ? element("p", { className: "settings-help", textContent: words.updates.goBackData(new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric" }).format(new Date(previous.dataTakenAt))) }) : "",
          element("div", { className: "settings-actions" },
            button(words.updates.goBackConfirm, () => {
              said.say(words.updates.goingBack, "saved");
              void surehand.app({ method: "go_back" }).catch((error: unknown) => said.say(error instanceof Error ? error.message : String(error), "failed"));
            }, "primary"),
            button(words.updates.cancel, () => question.replaceWith(actions)),
          ),
        );
        actions.replaceWith(question);
      });
      actions.append(ask);
    }
    // Delete all of hubnx Agent's data on this computer, apart from the update's buttons: it opens its own sheet (step 6 › 3).
    const removal = element("div", { className: "settings-actions" }, button(words.removal.open, () => void removalView(dialog, surehand, () => void render()), "danger"));
    return section(
      words.updates.aboutTitle,
      element("p", { className: "settings-value", textContent: words.updates.version(app.version) }),
      element("p", { className: "settings-help", textContent: words.updates.source[app.updateSource] }),
      actions.childElementCount > 0 ? actions : null,
      said.line,
      toggle(words.dailyCount.setting, app.dailyCount, (on) => surehand.app({ method: "daily_count", on }), words.dailyCount.settingHelp),
      element("div", { className: "settings-actions" }, button(words.appMenu.licenses, () => void surehand.app({ method: "open_licenses" }).catch((error: unknown) => said.say(fail(error), "failed")))),
      removal,
    );
  }

  function section(title: string, ...rows: (Node | null)[]): HTMLElement {
    return element("section", { className: "settings-section" }, element("h3", { textContent: title }), ...rows);
  }

  function toggle(label: string, on: boolean, change: (on: boolean) => Promise<void>, help?: string): HTMLElement {
    const said = feedback();
    const input = element("input", { type: "checkbox", checked: on, attributes: { role: "switch" } });
    input.addEventListener("change", () => {
      change(input.checked).then(
        () => said.say(words.settings.saved, "saved"),
        (error: unknown) => {
          input.checked = !input.checked;
          said.say(fail(error), "failed");
        },
      );
    });
    return element("div", { className: "settings-row" }, element("label", { className: "settings-switch" }, input, element("span", { textContent: label })), help ? element("p", { className: "settings-help", textContent: help }) : null, said.line);
  }

  function aiSection(core: CoreSettings, app: AppSettings): HTMLElement {
    const kept = app.keysKept.includes(core.route);
    const state = core.payer === "this_computer" ? words.settings.runsHere : core.payer === "plan" ? words.settings.planPays : kept ? words.settings.keyKept : words.settings.keyMissing;
    const remove = kept ? button(words.settings.removeKey, () => void surehand.app({ method: "remove_key", route: core.route }).then(render)) : null;
    const change = button(words.firstRun.changeAi, () => {
      dialog.close();
      changeAi();
    });
    return section(
      words.settings.yourAi,
      element("p", { className: "settings-value", textContent: words.settings.aiLine(core.aiName, core.tiers.find((tier) => tier.model === core.model)?.name ?? core.model) }),
      element("p", { className: "settings-help", textContent: state }),
      core.tiers.length > 1 ? modelChoice(core) : null,
      app.keys.kind === "refused" ? element("p", { className: "settings-warning", textContent: app.keys.reason }) : app.keys.note ? element("p", { className: "settings-help", textContent: app.keys.note }) : null,
      element("div", { className: "settings-actions" }, change, remove),
    );
  }

  /** Which AI from the company, for conversations and for schedules (v1-step2.md › 2d): the conversation goes on. */
  function modelChoice(core: CoreSettings): HTMLElement {
    const said = feedback();
    // A model set elsewhere (the headless command's) is shown as it is, and may be kept.
    const choose = (id: string, selected: string) =>
      element(
        "select",
        { id, className: "settings-wide" },
        ...core.tiers.map((tier) => element("option", { value: tier.model, textContent: tierName(tier), selected: tier.model === selected })),
        core.tiers.some((tier) => tier.model === selected) ? null : element("option", { value: selected, textContent: selected, selected: true }),
      );
    // Each field's cost under it, kept to the choice (never cut off inside the dropdown).
    // And, for a local tier that's slow here, how slow, on its own line (v1-step8.md › 3), against the model in use,
    // which "Use these" changes without the sheet opening again (step 8's review, speed 9).
    let inUse = core.model;
    const refreshers: (() => void)[] = [];
    const costUnder = (field: HTMLSelectElement) => {
      const line = element("p", { className: "settings-cost" });
      const speed = element("p", { className: "settings-cost settings-speed" });
      const say = () => {
        const tier = core.tiers.find((each) => each.model === field.value);
        line.textContent = tier ? tierCost(tier) : "";
        const slow = tier ? tierSpeed(tier, core.tiers, inUse) : null;
        speed.textContent = slow ?? "";
        speed.hidden = slow === null;
      };
      field.addEventListener("change", say);
      refreshers.push(say);
      say();
      return element("div", { attributes: { "aria-live": "polite" } }, line, speed);
    };
    const conversations = choose("settings-model", core.model);
    // OpenRouter's "Any model…" for conversations: its catalog searched, read only once chosen.
    const anyModel = element("div");
    let pickedAny: string | null = null;
    if (core.route === "openrouter") {
      conversations.append(element("option", { value: "", textContent: words.firstRun.anyModel }));
      conversations.addEventListener("change", () => {
        anyModel.replaceChildren(conversations.value === "" ? anyModelPicker(surehand, "settings-any-model", (model) => (pickedAny = model)) : "");
        pickedAny = null;
      });
    }
    // On this computer, schedules use the one model loaded: a second would take as much memory again.
    const local = core.payer === "this_computer";
    const schedules = local ? null : choose("settings-schedule-model", core.scheduleModel);
    const use = button(words.settings.useModels, () => {
      use.disabled = true;
      const model = conversations.value === "" ? (pickedAny ?? "") : conversations.value;
      const chosen = core.tiers.find((tier) => tier.model === model);
      // A model this computer hasn't got yet downloads first, hubnx Agent working on meanwhile, its progress said here.
      const downloading = chosen?.offer.kind === "local" && !chosen.offer.downloaded;
      if (downloading) {
        said.say(words.firstRun.downloading(0, chosen.offer.downloadGb), "saved");
        onPull("settings", (model, completed, total) => model === chosen.model && said.say(words.firstRun.downloading(Number((completed / 1024 ** 3).toFixed(1)), Number((total / 1024 ** 3).toFixed(1))), "saved"));
      }
      const download = downloading ? surehand.request({ method: "pull_model", model: chosen.model }) : Promise.resolve(null);
      void download
        .then(() => surehand.request({ method: "change_model", model, scheduleModel: schedules?.value ?? model }))
        .then(
          () => {
            inUse = model;
            for (const refresh of refreshers) refresh();
            said.say(words.settings.saved, "saved");
          },
          (error: unknown) => said.say(fail(error), "failed"),
        )
        .finally(() => (use.disabled = false));
    });
    return element(
      "div",
      { className: "settings-row" },
      element("label", { className: "settings-label", htmlFor: "settings-model", textContent: words.settings.model }),
      conversations,
      costUnder(conversations),
      anyModel,
      schedules ? element("label", { className: "settings-label", htmlFor: "settings-schedule-model", textContent: words.settings.scheduleModel }) : null,
      schedules,
      schedules ? costUnder(schedules) : null,
      element("p", { className: "settings-help", textContent: core.route === "lmstudio" ? words.settings.lmStudioModelHelp : local ? words.settings.localModelHelp : words.settings.modelHelp }),
      element("div", { className: "settings-actions" }, use),
      said.line,
    );
  }

  function spendingSection(core: CoreSettings): HTMLElement {
    if (core.payer !== "per_call") return section(words.settings.spending, element("p", { className: "settings-help", textContent: words.settings.limitNotNeeded(core.aiName) }));
    const said = feedback();
    const input = element("input", { type: "number", min: "0", max: "10000", step: "1", value: String(core.monthlyCapUsd), id: "settings-limit" });
    const save = () =>
      // An empty field is a mistake, never $0, which would stop every paid call (step 2's review, app 10).
      void surehand.request({ method: "change_settings", changes: { monthlyCapUsd: input.value.trim() === "" ? Number.NaN : Number(input.value) } }).then(
        (next) => {
          input.value = String(next.monthlyCapUsd);
          said.say(words.settings.saved, "saved");
        },
        (error: unknown) => said.say(fail(error), "failed"),
      );
    input.addEventListener("keydown", (event) => {
      if (event.key === "Enter") save();
    });
    return section(
      words.settings.spending,
      element("label", { className: "settings-label", htmlFor: "settings-limit", textContent: words.settings.limit }),
      element("div", { className: "settings-inline" }, element("span", { className: "settings-unit", textContent: "$" }), input, button(words.settings.saveLimit, save)),
      element("p", { className: "settings-help", textContent: words.settings.limitHelp }),
      core.spentThisMonthUsd !== null ? element("p", { className: "settings-help", textContent: words.settings.spent(`$${core.spentThisMonthUsd.toFixed(2)}`) }) : null,
      said.line,
    );
  }

  /** Email: connect a mailbox with an app password, or the mailbox connected, with Disconnect (v1-step5.md › 5a). */
  function emailSection(status: EmailStatus | null): HTMLElement | null {
    if (status === null) return null;
    if (status.kind === "not_connected") return section(words.email.title, element("p", { className: "settings-help", textContent: words.email.intro }), element("div", { className: "settings-actions" }, button(words.email.connect, () => emailView(dialog, surehand, openLink, () => void render(), status))));
    const said = feedback();
    const disconnect = button(words.email.disconnect, () => {
      disconnect.disabled = true;
      void surehand.request({ method: "email_disconnect" }).then(
        () => void render(),
        (error: unknown) => {
          disconnect.disabled = false;
          said.say(fail(error), "failed");
        },
      );
    });
    // A password the provider stopped accepting is said here, where the fix is (step 5's review, E11).
    const refused = status.refused ? element("p", { className: "settings-warning", textContent: status.refused.words }) : null;
    const page = status.refused?.page ? button(`${words.email.openPage(status.provider)} ↗`, () => openLink(status.refused!.page!)) : null;
    return section(words.email.title, element("p", { className: "settings-value", textContent: `${words.email.connected(status.address)} (${status.provider})` }), refused, element("p", { className: "settings-help", textContent: status.goesTo }), element("div", { className: "settings-actions" }, page, disconnect), said.line);
  }

  /** What connecting the calendar found, shown once on the next render. */
  let calendarFound: string | null = null;

  /** Calendar: connect one read-only, or the calendar connected, with Disconnect (v1-step5.md › 5c). */
  function calendarSection(status: CalendarStatus | null): HTMLElement | null {
    if (status === null) return null;
    if (status.kind === "not_connected") return section(words.calendar.title, element("p", { className: "settings-help", textContent: words.calendar.intro }), element("div", { className: "settings-actions" }, button(words.calendar.connect, () => calendarView(dialog, surehand, openLink, (found) => ((calendarFound = found ?? null), void render()), status))));
    const said = feedback();
    const disconnect = button(words.calendar.disconnect, () => {
      disconnect.disabled = true;
      void surehand.request({ method: "calendar_disconnect" }).then(
        () => void render(),
        (error: unknown) => {
          disconnect.disabled = false;
          said.say(fail(error), "failed");
        },
      );
    });
    const found = calendarFound;
    calendarFound = null;
    return section(words.calendar.title, element("p", { className: "settings-value", textContent: words.calendar.connected(status.provider) }), found ? element("p", { className: "settings-help calendar-found", textContent: found }) : null, element("p", { className: "settings-help", textContent: status.goesTo }), element("div", { className: "settings-actions" }, disconnect), said.line);
  }

  /** Telegram: connect a bot and pair it, or the bot paired, with Disconnect (v1-step3.md › 3a). */
  function telegramSection(status: TelegramStatus): HTMLElement {
    const open = (now: TelegramStatus) => telegramView(dialog, surehand, openLink, () => void render(), now);
    if (status.kind === "not_connected") return section(words.telegram.title, element("p", { className: "settings-help", textContent: words.telegram.what }), element("div", { className: "settings-actions" }, button(words.telegram.connect, () => open(status))));
    const said = feedback();
    const disconnect = button(words.telegram.disconnect, () => {
      disconnect.disabled = true;
      void surehand.request({ method: "telegram_disconnect" }).then(
        () => void render(),
        (error: unknown) => {
          disconnect.disabled = false;
          said.say(fail(error), "failed");
        },
      );
    });
    return section(
      words.telegram.title,
      element("p", { className: "settings-value", textContent: status.paired ? words.telegram.connected(status.bot) : words.telegram.notPaired(status.bot) }),
      element("div", { className: "settings-actions" }, status.paired ? null : button(words.telegram.pair, () => open(status), "primary"), disconnect),
      element("p", { className: "settings-help", textContent: words.telegram.disconnectHelp }),
      said.line,
    );
  }

  /** Discord, as Telegram's: connect a bot and pair it, or the bot paired, with Disconnect (0.3 item 3). */
  function discordSection(status: DiscordStatus): HTMLElement {
    const open = (now: DiscordStatus) => discordView(dialog, surehand, openLink, () => void render(), now);
    if (status.kind === "not_connected") return section(words.discord.title, element("p", { className: "settings-help", textContent: words.discord.what }), element("div", { className: "settings-actions" }, button(words.discord.connect, () => open(status))));
    const said = feedback();
    const disconnect = button(words.discord.disconnect, () => {
      disconnect.disabled = true;
      void surehand.request({ method: "discord_disconnect" }).then(
        () => void render(),
        (error: unknown) => {
          disconnect.disabled = false;
          said.say(fail(error), "failed");
        },
      );
    });
    return section(
      words.discord.title,
      element("p", { className: "settings-value", textContent: status.paired ? words.discord.connected(status.bot, status.pairedWith ?? words.discord.you) : words.discord.notPaired(status.bot) }),
      element("div", { className: "settings-actions" }, status.paired ? null : button(words.discord.pair, () => open(status), "primary"), disconnect),
      element("p", { className: "settings-help", textContent: words.discord.disconnectHelp }),
      said.line,
    );
  }

  function quietSection(core: CoreSettings): HTMLElement {
    const said = feedback();
    const choose = (id: string, selected: number) => element("select", { id }, ...hours.map((hour) => element("option", { value: String(hour), textContent: hourLabel(hour), selected: hour === selected })));
    const from = choose("settings-quiet-from", core.quietHours.from);
    const until = choose("settings-quiet-until", core.quietHours.until);
    const save = () =>
      void surehand.request({ method: "change_settings", changes: { quietHours: { from: Number(from.value), until: Number(until.value) } } }).then(
        () => said.say(words.settings.saved, "saved"),
        (error: unknown) => said.say(fail(error), "failed"),
      );
    from.addEventListener("change", save);
    until.addEventListener("change", save);
    return section(
      words.settings.quietHours,
      element(
        "div",
        { className: "settings-inline" },
        element("label", { htmlFor: "settings-quiet-from", textContent: words.settings.quietFrom }),
        from,
        element("label", { htmlFor: "settings-quiet-until", textContent: words.settings.quietUntil }),
        until,
      ),
      element("p", { className: "settings-help", textContent: words.settings.quietHelp }),
      said.line,
    );
  }

  async function render(): Promise<void> {
    let core: CoreSettings;
    let app: AppSettings;
    let telegram: TelegramStatus;
    let discord: DiscordStatus;
    let email: EmailStatus | null;
    let calendar: CalendarStatus | null;
    try {
      [core, app, telegram, discord, email, calendar] = await Promise.all([surehand.request({ method: "settings" }), surehand.appSettings(), surehand.request({ method: "telegram_status" }).catch((): TelegramStatus => ({ kind: "not_connected" })), surehand.request({ method: "discord_status" }).catch((): DiscordStatus => ({ kind: "not_connected" })), surehand.request({ method: "email_status" }).catch((): EmailStatus | null => null), surehand.request({ method: "calendar_status" }).catch((): CalendarStatus | null => null)]);
    } catch (error) {
      // Never nothing: why, and the way to another AI (step 2's review, app 1).
      dialog.replaceChildren(
        element(
          "div",
          { className: "settings" },
          element("header", { className: "settings-header" }, element("h2", { id: "settings-title", textContent: words.settings.title }), button(words.settings.done, () => dialog.close(), "primary")),
          section(words.settings.yourAi, element("p", { className: "settings-warning", textContent: words.settings.unreadable(fail(error)) }), element("div", { className: "settings-actions" }, button(words.firstRun.changeAi, () => (dialog.close(), changeAi())))),
        ),
      );
      return;
    }
    // Your assistant, built before the sheet is drawn so it appears whole; never in the way of the rest of Settings.
    // Not running yet (no AI chosen, or failed): why, in plain words, not as a save that failed (step 3's review, app 6).
    const assistant = await assistantSection({ surehand, app, telegramConnected: telegram.kind !== "not_connected", section, feedback, fail }).catch((error: unknown) => section(words.settings.assistantTitle, element("p", { className: "settings-help", textContent: error instanceof Error ? error.message : String(error) })));
    const aboutHubNexus = element("a", { href: "https://hubnx.com", textContent: words.app.aboutHubNexus, attributes: { "aria-label": words.app.aboutHubNexusSpoken } });
    aboutHubNexus.addEventListener("click", (event) => {
      event.preventDefault();
      openLink("https://hubnx.com");
    });
    dialog.replaceChildren(
      element(
        "div",
        { className: "settings" },
        element("header", { className: "settings-header" }, element("h2", { id: "settings-title", textContent: words.settings.title }), button(words.settings.done, () => dialog.close(), "primary")),
        aiSection(core, app),
        assistant,
        // Until the Memory sheet has its door (v1-step4.md › 4c), bringing in starts here too.
        spendingSection(core),
        emailSection(email),
        calendarSection(calendar),
        telegramSection(telegram),
        discordSection(discord),
        quietSection(core),
        section(words.settings.notificationsTitle, toggle(words.settings.notifications, app.notifications === "on", (on) => surehand.app({ method: "notifications", choice: on ? "on" : "not_now" }))),
        section(words.settings.awakeTitle, element("p", { className: "settings-help", textContent: words.settings.awakeWhileWorking }), toggle(words.settings.awakeForSchedules, app.awakeForSchedules, (on) => surehand.app({ method: "awake_for_schedules", on }), words.settings.awakeForSchedulesHelp)),
        section(words.settings.startingTitle, toggle(words.settings.openAtLogin, app.openAtLogin, (on) => surehand.app({ method: "open_at_login", on }), words.settings.openAtLoginHelp)),
        section(
          words.settings.folder,
          element("p", { className: "settings-value", textContent: core.toolsFolder }),
          element("p", { className: "settings-help", textContent: words.settings.folderHelp }),
          element("div", { className: "settings-actions" }, button(words.settings.showFolder, () => void surehand.app({ method: "show_folder" }))),
        ),
        section(words.settings.timeZone, element("p", { className: "settings-value", textContent: words.settings.timeZoneLine(core.timeZone) })),
        feedbackSection(app),
        aboutSection(app),
        // The version is About's; the footer keeps the link to Hub Nexus alone, so nothing is said twice.
        element("footer", { className: "settings-about" }, aboutHubNexus),
      ),
    );
  }

  dialog.setAttribute("aria-labelledby", "settings-title");
  return {
    /** `at`: the setting to show first, from a card that's about it (the cap's). */
    async open(at?: "monthly_cap"): Promise<void> {
      await render();
      if (!dialog.open) dialog.showModal();
      if (at === "monthly_cap") {
        const limit = dialog.querySelector<HTMLInputElement>("#settings-limit");
        limit?.scrollIntoView({ block: "center" });
        limit?.focus();
      }
    },
  };
}
