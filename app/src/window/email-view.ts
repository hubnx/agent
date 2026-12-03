// Connecting the person's mailbox (docs/decisions/v1-step5.md › 1, 5a), inside Settings' sheet: the provider, its own
// steps and page (opened in the browser), the address and the app password, and where read mail goes (decision 3)
// before the first read. "Connect" checks both servers' sign-ins with the provider first; a refusal is said in its
// terms, and nothing is kept until both accept.
import { isMicrosoftAddress, providerForAddress, type EmailProviderId } from "@surehand/core/email";
import type { EmailStatus, SurehandBridge } from "../shared/protocol.ts";
import { words } from "../shared/words.ts";
import { button, element } from "./dom.ts";
import { radioGroup } from "./radio-group.ts";

const said = words.email;

export function emailView(dialog: HTMLDialogElement, surehand: SurehandBridge, openLink: (url: string) => void, back: () => void, status: EmailStatus): void {
  let provider: EmailProviderId = "gmail";
  const address = element("input", { type: "email", id: "email-address", autocomplete: "off", spellcheck: false, className: "settings-wide-input" });
  const password = element("input", { type: "password", id: "email-password", autocomplete: "off", spellcheck: false, className: "settings-wide-input" });
  const server = (id: string, port: string) => ({ host: element("input", { type: "text", id: `${id}-host`, autocomplete: "off", spellcheck: false, className: "settings-wide-input" }), port: element("input", { type: "number", id: `${id}-port`, value: port, min: "1", max: "65535", className: "email-port" }) });
  const imap = server("email-imap", "993");
  const smtp = server("email-smtp", "465");
  const problem = element("p", { className: "settings-warning", attributes: { role: "alert" } });
  problem.hidden = true;
  const body = element("div", { className: "email-connect" });
  // An address whose provider hubnx Agent knows picks that provider, so its steps and words are the right ones; a
  // Microsoft address is told at once that it can't be connected yet (step 5's review, E15).
  address.addEventListener("change", () => {
    if (isMicrosoftAddress(address.value)) {
      problem.textContent = said.microsoft;
      problem.hidden = false;
      return;
    }
    const guessed = providerForAddress(address.value);
    if (guessed !== "other" && guessed !== provider) {
      provider = guessed;
      draw();
      address.focus();
    }
  });

  function draw(): void {
    const chosen = status.providers.find((each) => each.id === provider)!;
    const connect = button(said.connectNow, () => {
      connect.disabled = true;
      connect.textContent = said.connecting;
      problem.hidden = true;
      const servers = provider === "other" ? { imap: { host: imap.host.value, port: Number(imap.port.value), secure: Number(imap.port.value) === 993 }, smtp: { host: smtp.host.value, port: Number(smtp.port.value), secure: Number(smtp.port.value) === 465 } } : {};
      void surehand.request({ method: "email_connect", provider, address: address.value, password: password.value, ...servers }).then(back, (error: unknown) => {
        connect.disabled = false;
        connect.textContent = said.connectNow;
        problem.textContent = error instanceof Error ? error.message : String(error);
        problem.hidden = false;
      });
    }, "primary");
    const serverRow = (label: string, fields: ReturnType<typeof server>) => element("div", { className: "settings-field email-server" }, element("label", { className: "settings-label", htmlFor: fields.host.id, textContent: label }), element("div", { className: "email-server-row" }, fields.host, element("label", { className: "visually-hidden", htmlFor: fields.port.id, textContent: said.port }), fields.port));
    body.replaceChildren(
      element("p", { className: "settings-help", textContent: said.intro }),
      element("p", { className: "settings-label", id: "email-provider-label", textContent: said.provider }),
      radioGroup(
        { className: "email-providers", labelledBy: "email-provider-label" },
        status.providers.map((each) => ({ key: `provider-${each.id}`, checked: each.id === provider, label: each.title, className: "email-provider", content: each.title, choose: () => ((provider = each.id), draw()) })),
      ),
      element("p", { className: "settings-help", textContent: said.outlook }),
      element("section", { className: "settings-section" },
        element("p", { className: "email-steps", textContent: chosen.steps }),
        chosen.needsFirst ? element("p", { className: "settings-help", textContent: said.needsFirst(chosen.needsFirst) }) : null,
        chosen.page ? element("div", { className: "settings-actions" }, button(`${said.openPage(chosen.title)} ↗`, () => openLink(chosen.page!))) : null,
      ),
      element("div", { className: "settings-field" }, element("label", { className: "settings-label", htmlFor: address.id, textContent: said.address }), address),
      element("div", { className: "settings-field" }, element("label", { className: "settings-label", htmlFor: password.id, textContent: said.password }), password, element("p", { className: "settings-help", textContent: said.passwordHelp })),
      provider === "other" ? serverRow(said.imapServer, imap) : "",
      provider === "other" ? serverRow(said.smtpServer, smtp) : "",
      // Consent before the first read, and simply true (decision 3).
      element("p", { className: "email-goes-to", textContent: status.goesTo }),
      problem,
      element("div", { className: "settings-actions" }, connect),
    );
  }

  dialog.replaceChildren(element("div", { className: "settings" }, element("header", { className: "settings-header" }, element("h2", { id: "settings-title", textContent: said.title, tabIndex: -1, className: "screen-heading" }), button(said.back, back, "quiet")), body));
  draw();
  dialog.querySelector<HTMLElement>("#settings-title")?.focus();
}
