// Connecting the person's own Discord bot and pairing it (docs/decisions/0.3-features.md › 3), inside Settings' sheet, on
// the shape of telegram-view.ts: the developer portal's steps and the token, checked with Discord before it's kept; then
// the bot's invitation to a server and the code to send it, watched until the message arrives. Connecting never answers
// Return, as no button that connects does.
import { clockTime } from "@surehand/core/schedules";
import type { DiscordStatus, SurehandBridge } from "../shared/protocol.ts";
import { words } from "../shared/words.ts";
import { button, element } from "./dom.ts";

const said = words.discord;
const localZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
/** Where a new app is made: Discord's own guide links here, and the page opens its "new app" box. */
const newAppPage = "https://discord.com/developers/applications?new_application=true";

export function discordView(dialog: HTMLDialogElement, surehand: SurehandBridge, openLink: (url: string) => void, back: () => void, status: DiscordStatus): void {
  const header = () => element("header", { className: "settings-header" }, element("h2", { id: "settings-title", textContent: said.title, tabIndex: -1, className: "screen-heading" }), button(said.back, back, "quiet"));
  const showIn = (body: HTMLElement) => {
    dialog.replaceChildren(element("div", { className: "settings" }, header(), body));
    dialog.querySelector<HTMLElement>("#settings-title")?.focus();
  };

  function connecting(): void {
    const token = element("input", { type: "password", id: "discord-token", autocomplete: "off", spellcheck: false, className: "settings-wide-input" });
    const problem = element("p", { className: "settings-warning", attributes: { role: "alert" } });
    problem.hidden = true;
    const connect = button(said.check, () => {
      connect.disabled = true;
      problem.hidden = true;
      void surehand.request({ method: "discord_connect", token: token.value }).then(pairing, (error: unknown) => {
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
        element("ol", { className: "bot-steps" },
          element("li", {}, element("p", { textContent: said.stepOne }), button(`${said.openPortal} ↗`, () => openLink(newAppPage))),
          element("li", {}, element("p", { textContent: said.stepTwo }), element("label", { htmlFor: "discord-token", textContent: said.tokenLabel }), token, element("p", { className: "settings-help", textContent: said.tokenHelp }), element("div", { className: "settings-actions" }, connect), problem),
        ),
      ),
    );
  }

  function pairing(now: DiscordStatus): void {
    if (now.kind !== "connected") return connecting();
    if (now.paired) return showIn(element("section", { className: "settings-section" }, element("p", { className: "settings-value", attributes: { role: "status" }, textContent: said.paired(now.bot, now.pairedWith ?? said.you) }), element("div", { className: "settings-actions" }, button(said.back, back, "primary"))));
    const waiting = element("p", { className: "settings-help", attributes: { role: "status" }, textContent: now.pairing ? said.waiting : now.reached ? said.expired : said.unreached });
    // "New code", disabled while it's asked for, and why not when it can't be (as Telegram's "New link": step 3's review, app 14).
    const newCode = button(
      said.newCode,
      () => {
        newCode.disabled = true;
        void surehand.request({ method: "discord_new_code" }).then(pairing, (error: unknown) => {
          newCode.disabled = false;
          waiting.textContent = error instanceof Error ? error.message : String(error);
        });
      },
      "primary",
    );
    const invite = now.invite;
    const body = element(
      "section",
      { className: "settings-section" },
      element("p", { className: "settings-value", textContent: said.connectedAs(now.bot) }),
      element("ol", { className: "bot-steps" },
        element("li", {}, element("p", { textContent: said.addToServer }), invite ? button(`${said.openInvite} ↗`, () => openLink(invite)) : null),
        element(
          "li",
          {},
          element("p", { textContent: said.sendCode }),
          now.pairing ? element("p", { className: "pairing-code", textContent: now.pairing.code, attributes: { "aria-label": said.codeLabel } }) : null,
          now.pairing ? element("p", { className: "settings-help", textContent: said.until(clockTime(now.pairing.expiresAt, localZone)) }) : null,
          waiting,
          now.pairing || !now.reached ? null : element("div", { className: "settings-actions" }, newCode),
        ),
      ),
    );
    showIn(body);
    // Watched while this shows, as Telegram's: the pairing lives in the channel's own state, read two seconds after each
    // answer, so a slow Discord never piles requests up (app 21).
    const watch = () => {
      setTimeout(() => {
        if (!body.isConnected || !dialog.open) return;
        void surehand.request({ method: "discord_status" }).then(
          (next) => {
            if (!body.isConnected) return;
            const changed = next.kind !== "connected" || next.paired || next.reached !== now.reached || (next.pairing === null) !== (now.pairing === null) || next.invite !== now.invite;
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
