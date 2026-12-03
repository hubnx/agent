// Send feedback and Send the log, from the app to Hub Nexus's feedback route as `surehand` (docs/decisions/v1-step8.md ›
// Decided 5), the report built by the one builder the site's form shares (src/shared/feedback.ts). A copy run from the
// repo (development, the checks) only ever sends dry runs, which check everything and keep, mail and count nothing.
import { feedbackLimits, feedbackRequest, feedbackResultOf, feedbackUrl, type FeedbackResult } from "../src/shared/feedback.ts";

export type FeedbackReport = {
  readonly kind: "problem" | "idea";
  readonly message: string;
  readonly email: string;
  readonly log: string | null;
  readonly locale: string;
  readonly theme: "light" | "dark";
};

export type FeedbackSystem = { readonly version: string; readonly platform: NodeJS.Platform; readonly osVersion: string; readonly arch: string };

const systemNames: Partial<Record<NodeJS.Platform, string>> = { darwin: "macos", win32: "windows", linux: "linux" };

/** Sends it; a refusal or no answer is said, never thrown, so the window can tell the person. */
export async function sendFeedback(report: FeedbackReport, system: FeedbackSystem, options: { readonly dryRun: boolean }): Promise<FeedbackResult | "too_short"> {
  if (report.message.trim().length < feedbackLimits.shortestMessage) return "too_short";
  const body = feedbackRequest({
    kind: report.kind,
    message: report.message,
    email: report.email,
    context: { locale: report.locale, theme: report.theme },
    app: { version: system.version, os: systemNames[system.platform] ?? "linux", osVersion: system.osVersion, arch: system.arch },
    log: report.log,
  });
  try {
    const answer = await fetch(options.dryRun ? `${feedbackUrl}?dryRun=1` : feedbackUrl, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(20_000) });
    const result = feedbackResultOf(answer.status);
    if (result !== "sent") console.error(`surehand_feedback_refused: ${answer.status} ${(await answer.text().catch(() => "")).slice(0, 200)}`);
    return result;
  } catch (error) {
    console.error(`surehand_feedback_unreachable: ${String(error)}`);
    return "unreachable";
  }
}
