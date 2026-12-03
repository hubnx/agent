// Sending and drafting (docs/decisions/v1-step5.md › 5b): one message composed once (Nodemailer's composer), sent by
// SMTP with the envelope hubnx Agent parsed itself (never what a header parser makes of the text: Nodemailer's 2026
// address advisories), saved to Drafts by IMAP APPEND, and a copy saved to Sent where the provider doesn't keep one
// itself (Gmail does). A send runs only after the person's yes on its card (safety/gate.ts, "sends").

import { randomUUID } from "node:crypto";
import MailComposer from "nodemailer/lib/mail-composer";
import nodemailer from "nodemailer";
import { addressProblem } from "./address.ts";
import { imapClient, MailError, type EmailAccount, type StandInServers } from "./mailbox.ts";

export type Outgoing = {
  readonly to: readonly string[];
  readonly cc: readonly string[];
  readonly bcc: readonly string[];
  readonly subject: string;
  readonly text: string;
  /** A reply's Message-ID and thread, so it lands in the same conversation in the person's mail. */
  readonly inReplyTo: string | null;
};

/** Recipients as given ("Ann <ann@example.com>", "ann@example.com", a list or a comma-separated line): each checked. */
export function parseRecipients(value: unknown): readonly string[] | string {
  const given = Array.isArray(value) ? value : typeof value === "string" ? value.split(/,(?=(?:[^"]*"[^"]*")*[^"]*$)/) : value === undefined || value === null ? [] : null;
  if (given === null) return "Recipients must be email addresses.";
  const out: string[] = [];
  for (const each of given) {
    if (typeof each !== "string") return "Recipients must be email addresses.";
    const trimmed = each.trim();
    if (trimmed === "") continue;
    const address = /<([^<>]+)>\s*$/.exec(trimmed)?.[1]?.trim() ?? trimmed;
    if (addressProblem(address) !== null || /[\r\n]/.test(trimmed)) return `“${trimmed}” isn't an email address.`;
    out.push(address.toLowerCase());
  }
  return [...new Set(out)];
}

/**
 * The message as bytes. `keepBcc` only for the person's own folders (a draft, the Sent copy): what SMTP sends never
 * carries the Bcc line, or every recipient would see who else got it (step 5b's test caught exactly that).
 */
async function composed(account: EmailAccount, outgoing: Outgoing, options: { readonly keepBcc: boolean; readonly messageId: string; readonly date: Date }): Promise<Buffer> {
  const composer = new MailComposer({
    from: account.address,
    // One Message-ID and Date for what's sent and its Sent copy, so replies thread with the copy (step 5's review, S13).
    messageId: options.messageId,
    date: options.date,
    to: [...outgoing.to],
    ...(outgoing.cc.length > 0 ? { cc: [...outgoing.cc] } : {}),
    ...(outgoing.bcc.length > 0 ? { bcc: [...outgoing.bcc] } : {}),
    subject: outgoing.subject,
    text: outgoing.text,
    ...(outgoing.inReplyTo ? { inReplyTo: outgoing.inReplyTo, references: [outgoing.inReplyTo] } : {}),
  });
  const node = composer.compile();
  // A draft or Sent copy keeps its Bcc line, as the person's own mail client does; SMTP's envelope is given apart.
  (node as unknown as { keepBcc: boolean }).keepBcc = options.keepBcc;
  return node.build();
}

/** Signs in to IMAP for a folder by its special use (\Sent, \Drafts), never its name, which differs per provider. */
async function appendTo(account: EmailAccount, password: string, use: "\\Sent" | "\\Drafts", raw: Buffer, flags: readonly string[], standIn: StandInServers | null): Promise<boolean> {
  const imap = imapClient(account, account.imapUser, password, standIn);
  imap.on("error", () => undefined);
  try {
    await imap.connect();
    const folder = (await imap.list()).find((each) => each.specialUse === use);
    if (!folder) return false;
    await imap.append(folder.path, raw, [...flags]);
    return true;
  } finally {
    await imap.logout().catch(() => imap.close());
  }
}

/** What sending did with a copy: kept by the provider itself (Gmail), saved to Sent, or not saved (said in the tool's result). */
export type SentCopy = "kept_by_provider" | "saved" | "not_saved";

/** Sends exactly this message to exactly these recipients, then keeps a Sent copy where the server doesn't; `refused`: recipients the server turned down. */
export async function sendMail(account: EmailAccount, password: string, outgoing: Outgoing, standIn: StandInServers | null, signal?: AbortSignal): Promise<{ readonly copy: SentCopy; readonly refused: readonly string[] }> {
  const messageId = `<${randomUUID()}@${account.address.split("@")[1] ?? "surehand.local"}>`;
  const date = new Date();
  const raw = await composed(account, outgoing, { keepBcc: false, messageId, date });
  if (signal?.aborted) throw new MailError("refused", "Not sent: the person stopped first.");
  const transport = nodemailer.createTransport(standIn ? { host: standIn.smtp.host, port: standIn.smtp.port, secure: false, ignoreTLS: true, auth: { user: account.address, pass: password } } : { host: account.smtp.host, port: account.smtp.port, secure: account.smtp.secure, requireTLS: !account.smtp.secure, auth: { user: account.address, pass: password }, connectionTimeout: 20_000 });
  let refused: readonly string[] = [];
  try {
    const info = await transport.sendMail({ envelope: { from: account.address, to: [...outgoing.to, ...outgoing.cc, ...outgoing.bcc] }, raw });
    // Some recipients refused while others took it: said, never "sent to" them (S8).
    refused = ((info as { rejected?: readonly unknown[] }).rejected ?? []).map((each) => String(typeof each === "object" && each !== null && "address" in each ? (each as { address: string }).address : each));
  } catch (error) {
    const text = error instanceof Error ? error.message : String(error);
    throw new MailError(/535|534|auth/i.test(text) ? "wrong_password" : /ECONN|ETIMEDOUT|ENOTFOUND/i.test(text) ? "cant_reach" : "refused", `The email wasn't sent: ${text.slice(0, 200)}`);
  } finally {
    transport.close();
  }
  // Google's sending server files what it sends, for Gmail and Workspace alike (by the server, not the provider chosen:
  // S18); a copy saved too would show twice (research › A6).
  if (/(^|\.)gmail\.com$|(^|\.)googlemail\.com$/i.test(account.smtp.host)) return { copy: "kept_by_provider", refused };
  if (signal?.aborted) return { copy: "not_saved", refused };
  const copy = await composed(account, outgoing, { keepBcc: true, messageId, date });
  return { copy: (await appendTo(account, password, "\\Sent", copy, ["\\Seen"], standIn).catch(() => false)) ? "saved" : "not_saved", refused };
}

/** Saves the message to the person's Drafts, sending nothing. */
export async function saveDraft(account: EmailAccount, password: string, outgoing: Outgoing, standIn: StandInServers | null): Promise<void> {
  const raw = await composed(account, outgoing, { keepBcc: true, messageId: `<${randomUUID()}@${account.address.split("@")[1] ?? "surehand.local"}>`, date: new Date() });
  const saved = await appendTo(account, password, "\\Drafts", raw, ["\\Draft", "\\Seen"], standIn).catch((error: unknown) => {
    throw new MailError("refused", `The draft wasn't saved: ${error instanceof Error ? error.message : String(error)}`);
  });
  if (!saved) throw new MailError("refused", "Your mailbox has no Drafts folder hubnx Agent can find, so the draft wasn't saved.");
}
