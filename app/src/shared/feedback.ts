// A report to Hub Nexus's feedback route, from the app (Send feedback, Send the log) or the site's form: one builder,
// so both send the same shape (docs/decisions/v1-step8.md › Decided 5). hubnx Agent is `surehand` on hubnx's app list;
// the route answers the site's origin and keeps, mails and counts nothing on `?dryRun=1`.

export const feedbackUrl = "https://www.hubnx.com/api/feedback";
export const feedbackLimits = { shortestMessage: 10, longestMessage: 5000, longestEmail: 320, longestLog: 64 * 1024, longestSubject: 150 } as const;

export type FeedbackResult = "sent" | "too_many" | "refused" | "unreachable";

/** The route's body: the message's first line as its subject, the address only when given, the log only when sent. */
export function feedbackRequest(report: {
  readonly kind?: "problem" | "idea";
  readonly message: string;
  readonly email: string;
  readonly context: { readonly locale: string; readonly theme: "light" | "dark" };
  readonly app?: { readonly version: string; readonly os: string; readonly osVersion: string; readonly arch: string };
  readonly log?: string | null;
  readonly url?: string;
}): Record<string, unknown> {
  const message = report.message.trim();
  const firstLine = message.split("\n")[0]!.trim();
  const longest = feedbackLimits.longestSubject;
  return {
    source: "app",
    app: { name: "surehand", ...report.app },
    subject: (firstLine.length > longest ? `${firstLine.slice(0, longest - 1)}…` : firstLine) || "hubnx Agent",
    message,
    ...(report.kind ? { kind: report.kind } : {}),
    ...(report.email.trim() ? { email: report.email.trim() } : {}),
    context: report.context,
    ...(report.log ? { log: report.log.slice(-feedbackLimits.longestLog) } : {}),
    ...(report.url ? { url: report.url } : {}),
  };
}

/** What the route's answer means for the person. */
export function feedbackResultOf(status: number): FeedbackResult {
  return status >= 200 && status < 300 ? "sent" : status === 429 ? "too_many" : "refused";
}
