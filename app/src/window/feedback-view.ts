// Send feedback and Send the log (docs/decisions/v1-step8.md › 2), in Settings' sheet: what it's about, the message, an
// address only if the person wants an answer, and hubnx Agent's log shown exactly as it would go, sent only if ticked.
// Sent by the main process to Hub Nexus's feedback route (electron/feedback.ts).
import type { SurehandBridge } from "../shared/protocol.ts";
import { words } from "../shared/words.ts";
import { button, element } from "./dom.ts";

const said = words.feedback;

export async function feedbackView(dialog: HTMLDialogElement, surehand: SurehandBridge, options: { readonly withLog: boolean }, back: () => void): Promise<void> {
  const kinds = (["problem", "idea"] as const).map((kind) => {
    const radio = element("input", { type: "radio", name: "feedback-kind", id: `feedback-${kind}`, value: kind, checked: kind === "problem" });
    return { kind, radio, row: element("label", { htmlFor: radio.id, className: "settings-choice" }, radio, element("span", { textContent: said[kind] })) };
  });
  const message = element("textarea", { id: "feedback-message", rows: 5, maxLength: 5000 });
  const email = element("input", { type: "email", id: "feedback-email", maxLength: 320, autocomplete: "email" });
  const includeLog = element("input", { type: "checkbox", id: "feedback-log", checked: options.withLog });
  const shownLog = element("pre", { className: "feedback-log", attributes: { "aria-label": said.includeLog } });
  shownLog.hidden = !options.withLog;
  const status = element("p", { className: "settings-help", attributes: { role: "status" } });
  // What's sent is exactly what's shown here: the main process keeps that text under this token and sends it, never a
  // fresh read (step 8's review, privacy 1). A log that couldn't be shown is unticked, so nothing unseen goes.
  let logToken: string | null = null;
  const showLog = async () => {
    shownLog.hidden = !includeLog.checked;
    if (!includeLog.checked || logToken !== null) return;
    try {
      const shown = await surehand.app({ method: "feedback_log" });
      shownLog.textContent = shown.text;
      logToken = shown.token;
    } catch (error) {
      includeLog.checked = false;
      shownLog.hidden = true;
      status.textContent = error instanceof Error ? error.message : String(error);
    }
  };
  includeLog.addEventListener("change", () => void showLog());
  const body = element("div", { className: "settings-section" });
  const send = button(said.send, () => {
    send.disabled = true;
    send.textContent = said.sending;
    status.textContent = "";
    const kind = kinds.find((each) => each.radio.checked)?.kind ?? "problem";
    void surehand.app({ method: "send_feedback", kind, message: message.value, email: email.value, logToken: includeLog.checked ? (logToken ?? "not_shown") : null, theme: matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light" }).then(
      (result) => {
        if (result === "sent") {
          body.replaceChildren(element("p", { className: "settings-value", attributes: { role: "status" }, textContent: said.sent }), element("div", { className: "settings-actions" }, button(said.back, back, "primary")));
          return;
        }
        status.textContent = said.results[result];
        send.disabled = false;
        send.textContent = said.send;
        if (result === "too_short") message.focus();
      },
      (error: unknown) => {
        status.textContent = error instanceof Error ? error.message : String(error);
        send.disabled = false;
        send.textContent = said.send;
      },
    );
  }, "primary");
  body.replaceChildren(
    element("p", { className: "settings-help", textContent: said.intro }),
    element("fieldset", { className: "settings-choices" }, element("legend", { textContent: said.kindLabel }), ...kinds.map(({ row }) => row)),
    element("label", { htmlFor: message.id, className: "settings-label", textContent: said.message }),
    message,
    element("label", { htmlFor: email.id, className: "settings-label", textContent: said.email }),
    email,
    element("label", { htmlFor: includeLog.id, className: "settings-switch" }, includeLog, element("span", { textContent: said.includeLog })),
    element("p", { className: "settings-help", textContent: said.logHint }),
    shownLog,
    element("p", { className: "settings-help", textContent: said.details }),
    status,
    // Back is said once, in the header.
    element("div", { className: "settings-actions" }, send),
  );
  dialog.replaceChildren(element("div", { className: "settings" }, element("header", { className: "settings-header" }, element("h2", { id: "settings-title", textContent: said.title, tabIndex: -1, className: "screen-heading" }), button(said.back, back, "quiet")), body));
  if (options.withLog) await showLog();
  message.focus();
}
