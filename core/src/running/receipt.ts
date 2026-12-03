// A reply's receipt, with what the turn cost in words people can read (docs/decisions/v1-app.md › 8): "Used your
// ChatGPT plan · $0 extra", "Ran on this computer · $0", or "$0.03 · $4.10 of your $20 this month". The second
// complaint about every agent is "the usage meter doesn't add up".

import type { SessionReply } from "../agent/session.ts";
import type { Receipt } from "../channels/channel.ts";
import { routePayer, type ModelRoute } from "../models/index.ts";
import type { SpendLedger } from "../safety/index.ts";

type TurnEnded = Extract<SessionReply, { kind: "turn_ended" }>;
type Spending = { readonly route: ModelRoute; readonly capUsd: number; readonly ledger: SpendLedger; readonly now: Date };

/** Null for a turn that only looked: no receipt. */
export async function receiptFor(reply: TurnEnded, spending: Spending): Promise<Receipt | null> {
  if (reply.receipt.length === 0) return null;
  return { lines: reply.receipt, cost: await costWords(reply.cost, spending) };
}

async function costWords(cost: TurnEnded["cost"], spending: Spending): Promise<string> {
  const payer = routePayer(spending.route);
  if (payer === "plan") return "Used your ChatGPT plan · $0 extra";
  if (payer === "this_computer") return "Ran on this computer · $0";
  // The month's total is a nicety: a busy spending record leaves it out rather than holding the reply.
  const spent = await spending.ledger.spentInMonth(spending.now).catch(() => null);
  const turn = `${money(cost.usd)}${cost.unpriced ? ", and calls with no price to count" : ""}`;
  return spent === null ? turn : `${turn} · ${money(spent)} of your ${money(spending.capUsd)} this month`;
}

function money(usd: number): string {
  if (usd === 0) return "$0";
  if (usd < 0.01) return "under 1¢";
  return Number.isInteger(usd) ? `$${usd}` : `$${usd.toFixed(2)}`;
}
