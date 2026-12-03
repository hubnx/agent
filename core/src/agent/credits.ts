// The credits a reply owes for the data it used, added under it by code (2026-11-20: a data license's attribution must
// never depend on the model writing it). A tool whose data comes under such a license names its credit
// (turn.ts › AgentTool › credit: MET Norway's forecasts, CC BY 4.0); a turn in which it succeeded ends with that line
// unless the reply already carries it. The system prompt asks the model to write it too, so it isn't said twice.

/** The reply with each credit it lacks on a line of its own under it; a reply with no words is left as it is. */
export function withCredits(reply: string, credits: Iterable<string>): string {
  if (reply.trim() === "") return reply;
  const said = reply.toLowerCase();
  const missing = [...new Set(credits)].filter((credit) => !said.includes(credit.toLowerCase()));
  return missing.length === 0 ? reply : `${reply.trimEnd()}\n\n${missing.join("\n")}`;
}
