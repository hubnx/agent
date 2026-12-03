// Connecting the person's calendar (docs/decisions/v1-step5.md › 5c), inside Settings' sheet: which calendar, its own
// steps, the private address (Google's secret one, Outlook's published one with its warning, any other) or iCloud's
// account and app-specific password (never a public link: decision 1), and where read events go. "Connect" reads the
// calendar once first; nothing is kept until it can be read.
import type { CalendarProvider, CalendarStatus, SurehandBridge } from "../shared/protocol.ts";
import { words } from "../shared/words.ts";
import { button, element } from "./dom.ts";
import { radioGroup } from "./radio-group.ts";

const said = words.calendar;
const providers: readonly CalendarProvider[] = ["google", "outlook", "icloud", "other"];

export function calendarView(dialog: HTMLDialogElement, surehand: SurehandBridge, openLink: (url: string) => void, back: (found?: string) => void, status: CalendarStatus): void {
  let provider: CalendarProvider = "google";
  const address = element("input", { type: "password", id: "calendar-address", autocomplete: "off", spellcheck: false, className: "settings-wide-input" });
  const user = element("input", { type: "email", id: "calendar-user", autocomplete: "off", spellcheck: false, value: status.icloudMail ?? "", className: "settings-wide-input" });
  const password = element("input", { type: "password", id: "calendar-password", autocomplete: "off", spellcheck: false, className: "settings-wide-input" });
  const problem = element("p", { className: "settings-warning", attributes: { role: "alert" } });
  problem.hidden = true;
  const body = element("div", { className: "email-connect" });

  function draw(): void {
    const connect = button(said.connectNow, () => {
      connect.disabled = true;
      connect.textContent = said.connecting;
      problem.hidden = true;
      const request = provider === "icloud" ? { method: "calendar_connect" as const, provider, user: user.value, password: password.value } : { method: "calendar_connect" as const, provider, address: address.value };
      // What the first read found goes back to Settings, so the person sees it read the right calendar (step 5's review, C12).
      void surehand.request(request).then((answer) => back(answer.found), (error: unknown) => {
        connect.disabled = false;
        connect.textContent = said.connectNow;
        problem.textContent = error instanceof Error ? error.message : String(error);
        problem.hidden = false;
      });
    }, "primary");
    const field = (input: HTMLInputElement, label: string, help: string | null) => element("div", { className: "settings-field" }, element("label", { className: "settings-label", htmlFor: input.id, textContent: label }), input, help ? element("p", { className: "settings-help", textContent: help }) : "");
    body.replaceChildren(
      element("p", { className: "settings-help", textContent: said.intro }),
      element("p", { className: "settings-label", id: "calendar-provider-label", textContent: said.which }),
      radioGroup({ className: "email-providers", labelledBy: "calendar-provider-label" }, providers.map((each) => ({ key: `calendar-${each}`, checked: each === provider, label: said.providers[each], className: "email-provider", content: said.providers[each], choose: () => ((provider = each), draw()) }))),
      element("section", { className: "settings-section" },
        element("p", { className: "email-steps", textContent: said.steps[provider] }),
        provider === "outlook" ? element("p", { className: "settings-warning", textContent: said.outlookWarning }) : "",
        provider === "google" ? element("p", { className: "settings-help", textContent: said.googleNote }) : "",
        provider === "icloud" ? element("div", { className: "settings-actions" }, button(`${said.openPage} ↗`, () => openLink("https://account.apple.com"))) : "",
      ),
      ...(provider === "icloud" ? [field(user, said.user, null), field(password, said.password, status.icloudMail ? said.samePassword : null)] : [field(address, said.address, null)]),
      element("p", { className: "email-goes-to", textContent: status.goesTo }),
      problem,
      element("div", { className: "settings-actions" }, connect),
    );
  }

  dialog.replaceChildren(element("div", { className: "settings" }, element("header", { className: "settings-header" }, element("h2", { id: "settings-title", textContent: said.title, tabIndex: -1, className: "screen-heading" }), button(said.back, () => back(), "quiet")), body));
  draw();
  dialog.querySelector<HTMLElement>("#settings-title")?.focus();
}
