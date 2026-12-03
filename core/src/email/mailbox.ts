// The person's mailbox over IMAP (docs/decisions/v1-step5.md › 3), behind this one module so the library (ImapFlow)
// can be replaced in one file: signing in with an app password, the inbox's headers, a message's text, the server's
// own search. Reading never marks anything read (`BODY.PEEK`), and nothing is kept on disk: each step signs in, reads
// and signs out. Every refusal is said in the provider's terms (v1-step5.md › 1), never "authentication failed".

import { ImapFlow, type FetchMessageObject, type MessageAddressObject } from "imapflow";
import { simpleParser } from "mailparser";
import { emailProviders, providerNames, type EmailProviderId, type ServerSettings } from "./providers.ts";
import { bodyText } from "./text.ts";

/** The account as Settings keeps it: never the password, which lives in the key store. */
export type EmailAccount = {
  readonly provider: EmailProviderId;
  readonly address: string;
  readonly imap: ServerSettings;
  readonly smtp: ServerSettings;
  /** The IMAP username that signed in (iCloud's may be the name before the @). */
  readonly imapUser: string;
};

/** Where a check run's stand-ins are: plain TCP on this computer, never TLS (honored only in unpackaged checks). */
export type StandInServers = { readonly imap: { readonly host: string; readonly port: number }; readonly smtp: { readonly host: string; readonly port: number } };

export type MailProblem = "app_password_needed" | "wrong_password" | "imap_off" | "cant_reach" | "not_encrypted" | "refused";

export class MailError extends Error {
  readonly problem: MailProblem;
  constructor(problem: MailProblem, message: string) {
    super(message);
    this.problem = problem;
    this.name = "MailError";
  }
}

/** One message's headers, as a list shows it. */
/**
 * A message's headers as shown: each on one line and capped (step 5's review, E4 and E9). `sender`: the first From
 * address as the header gives it, and `addresses` every address shown, for knowing who sent what (never read back from
 * the words shown, which the sender writes).
 */
export type MessageSummary = { readonly id: string; readonly folder: string; readonly date: string; readonly from: string; readonly to: string; readonly subject: string; readonly unread: boolean; readonly size: number; readonly sender: string | null; readonly messageId: string | null; readonly addresses: readonly string[] };

/** An opened message: its headers, its text (hidden parts out, cut), its attachments by name; `cut`: only its start was downloaded. */
export type OpenedMessage = MessageSummary & { readonly cc: string; readonly replyTo: string; readonly text: string; readonly attachments: readonly string[]; readonly attachmentsMore: number; readonly cut: boolean };

/** The most of one message downloaded: its text comes first, so only attachments past it are left on the server (E8). */
export const largestDownload = 4 * 1024 * 1024;
/** The most addresses one header shows, and the longest name, subject and attachment name (E9). */
const mostAddresses = 10;
const longestName = 80;
const longestSubject = 200;
const mostAttachments = 20;

/** A header value on one line, control characters out, cut to `most`: a line break in a name can't fake another header (E4). */
export function oneLine(text: string, most: number): string {
  const flat = Array.from(text.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, " ").replace(/\s+/g, " ").trim());
  return flat.length > most ? `${flat.slice(0, most - 1).join("")}…` : flat.join("");
}

/** How many headers one list gives, and how far back the inbox is read by default (v1-step5.md › 3). */
export const listLimit = 50;
export const defaultDays = 14;

/** One IMAP connection as every mail step makes it, so the rules for its security live in one place. */
export function imapClient(account: Pick<EmailAccount, "imap">, user: string, password: string, standIn: StandInServers | null): ImapFlow {
  // Off port 993, STARTTLS is required, never only used when offered: a server that doesn't offer it (or a network
  // that strips the offer) would otherwise get the app password in clear (step 5's review, E7).
  const server = standIn ? { host: standIn.imap.host, port: standIn.imap.port, secure: false, doSTARTTLS: false } : account.imap.secure ? { host: account.imap.host, port: account.imap.port, secure: true } : { host: account.imap.host, port: account.imap.port, secure: false, doSTARTTLS: true };
  return new ImapFlow({ ...server, auth: { user, pass: password }, logger: false, emitLogs: false, disableAutoIdle: true, connectionTimeout: 20_000, greetingTimeout: 15_000, socketTimeout: 60_000 });
}

/** A sign-in failure in the provider's own terms, for the person (the screen's words come from `problem`). */
export function mailError(error: unknown, provider: EmailProviderId): MailError {
  const text = `${(error as { responseText?: string }).responseText ?? ""} ${error instanceof Error ? error.message : String(error)}`;
  const name = providerNames(provider);
  if ((error as { tlsFailed?: boolean }).tlsFailed || /STARTTLS/i.test(text)) return new MailError("not_encrypted", `${name.start}'s server didn't offer an encrypted connection, so hubnx Agent didn't send it the password.`);
  if (/application-specific password required|app password|\b534-5\.7\.9\b/i.test(text)) return new MailError("app_password_needed", `${name.start} needs an app password for hubnx Agent, not your usual password.`);
  if (/AUTHENTICATIONFAILED|invalid credentials|authentication failed|LOGIN failed|Username and Password not accepted|\b535\b/i.test(text)) return new MailError("wrong_password", `${name.start} didn't accept that password.`);
  if (/IMAP (access )?(is )?disabled|IMAP is not enabled|\bimap\b.*\bdisabled\b/i.test(text)) return new MailError("imap_off", "IMAP is turned off for this account.");
  if (/ENOTFOUND|ECONNREFUSED|ETIMEDOUT|EHOSTUNREACH|ENETUNREACH|timed? ?out|socket/i.test(text)) return new MailError("cant_reach", `hubnx Agent couldn't reach ${name.within}'s mail server.`);
  return new MailError("refused", `${name.start} refused: ${text.trim().slice(0, 200)}`);
}

/** Signs in, does the work, signs out; a failure said as a MailError. */
async function withMailbox<T>(account: Pick<EmailAccount, "imap" | "provider" | "imapUser">, password: string, standIn: StandInServers | null, work: (imap: ImapFlow) => Promise<T>): Promise<T> {
  const imap = imapClient(account, account.imapUser, password, standIn);
  // A dropped connection is said by the step that was running, never thrown into nothing.
  imap.on("error", () => undefined);
  try {
    await imap.connect();
  } catch (error) {
    throw mailError(error, account.provider);
  }
  try {
    return await work(imap);
  } finally {
    await imap.logout().catch(() => imap.close());
  }
}

/** Tries each IMAP username the provider allows; the one that signed in, or the provider's refusal. */
export async function signInImap(provider: EmailProviderId, address: string, imap: ServerSettings, password: string, standIn: StandInServers | null): Promise<string> {
  let last: MailError | null = null;
  for (const user of emailProviders[provider].imapUsers(address)) {
    const connection = imapClient({ imap }, user, password, standIn);
    connection.on("error", () => undefined);
    try {
      await connection.connect();
      await connection.logout().catch(() => connection.close());
      return user;
    } catch (error) {
      last = mailError(error, provider);
      // A wrong password with one username may be right with the other (iCloud); anything else is final.
      if (last.problem !== "wrong_password") throw last;
    }
  }
  throw last ?? new MailError("refused", "No username to sign in with.");
}

type Mailbox = { readonly name?: string | undefined; readonly address?: string | undefined };

/** A header's addresses as shown: at most `mostAddresses`, each name on one line. */
function addressText(list: readonly Mailbox[] | undefined): string {
  const all = (list ?? []).filter((each) => each.address || each.name);
  const shown = all.slice(0, mostAddresses).map((each) => (each.name ? `${oneLine(each.name, longestName)} <${oneLine(each.address ?? "", longestName)}>` : oneLine(each.address ?? "", longestName)));
  return `${shown.join(", ")}${all.length > mostAddresses ? ` and ${(all.length - mostAddresses).toLocaleString("en")} more` : ""}`;
}

/** The addresses a header shows (the same ones addressText shows), lowercased. */
const shownAddresses = (list: readonly Mailbox[] | undefined) => (list ?? []).slice(0, mostAddresses).flatMap((each) => (each.address ? [each.address.trim().toLowerCase()] : []));

function summaryOf(message: FetchMessageObject, folder: string): MessageSummary {
  const envelope = message.envelope;
  const from = envelope?.from as readonly MessageAddressObject[] | undefined;
  return {
    id: `${folder}:${message.uid}`,
    folder,
    date: (envelope?.date ?? message.internalDate ?? new Date(0)) instanceof Date ? ((envelope?.date ?? message.internalDate) as Date).toISOString() : String(message.internalDate ?? ""),
    from: addressText(from),
    to: addressText(envelope?.to),
    subject: oneLine(envelope?.subject || "(no subject)", longestSubject),
    unread: !(message.flags ?? new Set()).has("\\Seen"),
    size: message.size ?? 0,
    sender: from?.[0]?.address?.trim().toLowerCase() || null,
    messageId: envelope?.messageId?.trim() || null,
    addresses: [...new Set([...shownAddresses(from), ...shownAddresses(envelope?.to)])],
  };
}

/** The inbox's newest headers from the last `days`, at most `listLimit`; with `unreadOnly`, unread ones only. */
export async function listInbox(account: EmailAccount, password: string, options: { readonly days?: number; readonly unreadOnly?: boolean; readonly now?: Date; readonly standIn?: StandInServers | null } = {}): Promise<{ readonly messages: readonly MessageSummary[]; readonly more: number }> {
  const since = new Date((options.now ?? new Date()).getTime() - (options.days ?? defaultDays) * 86_400_000);
  return withMailbox(account, password, options.standIn ?? null, async (imap) => {
    const lock = await imap.getMailboxLock("INBOX", { readOnly: true });
    try {
      const found = (await imap.search({ since, ...(options.unreadOnly ? { seen: false } : {}) }, { uid: true })) || [];
      const newest = [...found].sort((a, b) => b - a).slice(0, listLimit);
      const messages: MessageSummary[] = [];
      if (newest.length > 0) for await (const message of imap.fetch(newest, { uid: true, envelope: true, flags: true, internalDate: true, size: true }, { uid: true })) messages.push(summaryOf(message, "INBOX"));
      return { messages: messages.sort((a, b) => b.date.localeCompare(a.date)), more: Math.max(found.length - listLimit, 0) };
    } finally {
      lock.release();
    }
  });
}

/** The server's own search across the inbox (and a named folder), never downloading mail to search it. */
export async function searchMail(account: EmailAccount, password: string, query: string, options: { readonly folder?: string; readonly standIn?: StandInServers | null } = {}): Promise<{ readonly messages: readonly MessageSummary[]; readonly more: number }> {
  const folder = options.folder ?? "INBOX";
  return withMailbox(account, password, options.standIn ?? null, async (imap) => {
    const lock = await imap.getMailboxLock(folder, { readOnly: true });
    try {
      const found = (await imap.search({ or: [{ subject: query }, { from: query }, { body: query }] }, { uid: true })) || [];
      const newest = [...found].sort((a, b) => b - a).slice(0, listLimit);
      const messages: MessageSummary[] = [];
      if (newest.length > 0) for await (const message of imap.fetch(newest, { uid: true, envelope: true, flags: true, internalDate: true, size: true }, { uid: true })) messages.push(summaryOf(message, folder));
      return { messages: messages.sort((a, b) => b.date.localeCompare(a.date)), more: Math.max(found.length - listLimit, 0) };
    } finally {
      lock.release();
    }
  });
}

/** One message opened, read without marking it read: its text as the person sees it, its attachments by name only. */
export async function openMessage(account: EmailAccount, password: string, id: string, options: { readonly standIn?: StandInServers | null } = {}): Promise<OpenedMessage> {
  const match = /^(.+):(\d+)$/.exec(id);
  if (!match) throw new MailError("refused", `There's no email ${id}: use an id from a list or a search.`);
  const [, folder, uid] = match as unknown as [string, string, string];
  return withMailbox(account, password, options.standIn ?? null, async (imap) => {
    const lock = await imap.getMailboxLock(folder, { readOnly: true });
    try {
      // Never more than the first few megabytes: the text comes first, attachments after it stay on the server (E8).
      const message = await imap.fetchOne(uid, { uid: true, envelope: true, flags: true, internalDate: true, size: true, source: { start: 0, maxLength: largestDownload } }, { uid: true });
      if (!message || !message.source) throw new MailError("refused", `There's no email ${id} any more.`);
      const parsed = await simpleParser(message.source, { skipImageLinks: true, skipTextToHtml: true });
      const summary = summaryOf(message, folder);
      const mailboxes = (value: unknown): readonly Mailbox[] => (Array.isArray(value) ? value : value ? [value] : []).flatMap((each) => ((each as { value?: Mailbox[] }).value ?? []));
      const cc = mailboxes(parsed.cc);
      const replyTo = mailboxes(parsed.replyTo);
      const attachments = parsed.attachments.map((attachment) => `${oneLine(attachment.filename ?? "an attachment", longestName)} (${Math.max(1, Math.round(attachment.size / 1024)).toLocaleString("en")} KB)`);
      return {
        ...summary,
        cc: addressText(cc),
        replyTo: addressText(replyTo),
        messageId: summary.messageId ?? parsed.messageId?.trim() ?? null,
        addresses: [...new Set([...summary.addresses, ...shownAddresses(cc), ...shownAddresses(replyTo)])],
        text: bodyText({ text: parsed.text ?? null, html: parsed.html || null }),
        attachments: attachments.slice(0, mostAttachments),
        attachmentsMore: Math.max(attachments.length - mostAttachments, 0),
        cut: (message.size ?? 0) > largestDownload,
      };
    } finally {
      lock.release();
    }
  });
}
