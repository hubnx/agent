// Connecting the person's own Telegram bot and pairing it (docs/decisions/v1-step3.md › 3a), inside Settings' sheet:
// BotFather's two steps and the token, checked with Telegram before it's kept; then a QR code of the one-use link,
// watched until the person presses Start. Connecting never answers Return, as no button that connects does.
import { clockTime } from "@surehand/core/schedules";
import type { SurehandBridge, TelegramStatus } from "../shared/protocol.ts";
import { words } from "../shared/words.ts";
import { button, element } from "./dom.ts";
import { qrImage } from "./qr.ts";

const said = words.telegram;
const localZone = Intl.DateTimeFormat().resolvedOptions().timeZone;

export function telegramView(dialog: HTMLDialogElement, surehand: SurehandBridge, openLink: (url: string) => void, back: () => void, status: TelegramStatus): void {
  const header = () => element("header", { className: "settings-header" }, element("h2", { id: "settings-title", textContent: said.title, tabIndex: -1, className: "screen-heading" }), button(said.back, back, "quiet"));
  const showIn = (body: HTMLElement) => {
    dialog.replaceChildren(element("div", { className: "settings" }, header(), body));
    dialog.querySelector<HTMLElement>("#settings-title")?.focus();
  };

  function connecting(): void {
    const token = element("input", { type: "password", id: "telegram-token", autocomplete: "off", spellcheck: false, className: "settings-wide-input" });
    const problem = element("p", { className: "settings-warning", attributes: { role: "alert" } });
    problem.hidden = true;
    const connect = button(said.check, () => {
      connect.disabled = true;
      problem.hidden = true;
      void surehand.request({ method: "telegram_connect", token: token.value }).then(pairing, (error: unknown) => {
        connect.disabled = false;
        problem.textContent = error instanceof Error ? error.message : String(error);
        problem.hidden = false;
      });
    }, "primary");
    connect.addEventListener("keydown", (event) => {
      if (event.key === "Enter") event.preventDefault();
    });
    showIn(
      element(
        "section",
        { className: "settings-section" },
        element("p", { className: "settings-help", textContent: said.what }),
        element("ol", { className: "telegram-steps" },
          element("li", {}, element("p", { textContent: said.stepOne }), button(`${said.openBotFather} ↗`, () => openLink("https://t.me/BotFather"))),
          element("li", {}, element("label", { htmlFor: "telegram-token", textContent: said.stepTwo }), token, element("p", { className: "settings-help", textContent: said.tokenHelp }), element("div", { className: "settings-actions" }, connect), problem),
        ),
      ),
    );
  }

  function pairing(now: TelegramStatus): void {
    if (now.kind !== "connected") return connecting();
    if (now.paired) return showIn(element("section", { className: "settings-section" }, element("p", { className: "settings-value", attributes: { role: "status" }, textContent: said.paired(now.bot) }), element("div", { className: "settings-actions" }, button(said.back, back, "primary"))));
    const waiting = element("p", { className: "settings-help", attributes: { role: "status" }, textContent: now.pairing ? said.waiting : now.reached ? said.expired : said.unreached });
    // "New link", disabled while it's asked for, and why not when it can't be (step 3's review, app 14).
    const newLink = button(
      said.newLink,
      () => {
        newLink.disabled = true;
        void surehand.request({ method: "telegram_new_link" }).then(pairing, (error: unknown) => {
          newLink.disabled = false;
          waiting.textContent = error instanceof Error ? error.message : String(error);
        });
      },
      "primary",
    );
    const body = element(
      "section",
      { className: "settings-section telegram-pairing" },
      now.pairing ? qrImage(now.pairing.link, said.qrLabel) : null,
      now.pairing ? element("p", { className: "settings-help", textContent: said.scan }) : null,
      now.pairing ? element("p", { className: "telegram-link" }, button(`${now.pairing.link} ↗`, () => openLink(now.pairing!.link), "quiet")) : null,
      now.pairing ? element("p", { className: "settings-help", textContent: said.until(clockTime(now.pairing.expiresAt, localZone)) }) : null,
      waiting,
      now.pairing || !now.reached ? null : element("div", { className: "settings-actions" }, newLink),
    );
    showIn(body);
    // Watched while this shows: the pairing lives in the channel's own state, read two seconds after each answer, so
    // a slow Telegram never piles requests up (app 21).
    const watch = () => {
      setTimeout(() => {
        if (!body.isConnected || !dialog.open) return;
        void surehand.request({ method: "telegram_status" }).then(
          (next) => {
            if (!body.isConnected) return;
            const changed = next.kind !== "connected" || next.paired || next.reached !== now.reached || (next.pairing === null) !== (now.pairing === null);
            if (changed) pairing(next);
            else watch();
          },
          () => watch(),
        );
      }, 2_000);
    };
    watch();
  }

  if (status.kind === "connected") pairing(status);
  else connecting();
}
