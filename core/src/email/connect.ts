// Connecting a mailbox (docs/decisions/v1-step5.md › 1): IMAP signed in (trying each username the provider allows),
// then SMTP's sign-in checked without sending anything. What comes back is the account Settings keeps; the password
// is the caller's to put in the key store. Nodemailer is reached only here and in sending (5b).

import nodemailer from "nodemailer";
import { addressProblem } from "./address.ts";
import { MailError, signInImap, type EmailAccount, type StandInServers } from "./mailbox.ts";
import { emailProviders, providerNames, type EmailProviderId, type ServerSettings } from "./providers.ts";

export type ConnectRequest = {
  readonly provider: EmailProviderId;
  readonly address: string;
  readonly password: string;
  /** "Another provider": the servers the person typed. */
  readonly imap?: ServerSettings;
  readonly smtp?: ServerSettings;
};


/** SMTP's sign-in, checked without sending: a refusal said as the provider's. */
export async function verifySmtp(provider: EmailProviderId, address: string, smtp: ServerSettings, password: string, standIn: StandInServers | null): Promise<void> {
  const transport = nodemailer.createTransport(standIn ? { host: standIn.smtp.host, port: standIn.smtp.port, secure: false, ignoreTLS: true, auth: { user: address, pass: password } } : { host: smtp.host, port: smtp.port, secure: smtp.secure, requireTLS: !smtp.secure, auth: { user: address, pass: password }, connectionTimeout: 20_000 });
  try {
    await transport.verify();
  } catch (error) {
    const text = error instanceof Error ? error.message : String(error);
    if (/535|534|auth/i.test(text)) throw new MailError(/534-5\.7\.9|application-specific/i.test(text) ? "app_password_needed" : "wrong_password", `${providerNames(provider).start}'s sending server didn't accept that password.`);
    throw new MailError("cant_reach", `hubnx Agent couldn't reach ${providerNames(provider).within}'s sending server.`);
  } finally {
    transport.close();
  }
}

/** Signs in to both servers; the account to keep, or the provider's refusal as a MailError. */
export async function connectEmail(request: ConnectRequest, standIn: StandInServers | null): Promise<EmailAccount> {
  const address = request.address.trim();
  const problem = addressProblem(address);
  if (problem) throw new MailError("refused", problem);
  const provider = emailProviders[request.provider];
  const imap = provider.imap ?? request.imap;
  const smtp = provider.smtp ?? request.smtp;
  if (!imap || !smtp) throw new MailError("refused", "Fill in the incoming (IMAP) and outgoing (SMTP) servers.");
  // App passwords are often shown in groups of four with spaces; the servers take them either way, but never a line break.
  const password = request.password.replace(/[\r\n]/g, "").trim();
  if (password === "") throw new MailError("refused", "Paste the app password first.");
  const imapUser = await signInImap(request.provider, address, imap, password, standIn);
  await verifySmtp(request.provider, address, smtp, password, standIn);
  return { provider: request.provider, address, imap, smtp, imapUser };
}

/** An account as Settings read it back: every field checked, so a hand-edited file can't point mail elsewhere oddly. */
export function isEmailAccount(value: unknown): value is EmailAccount {
  const server = (each: unknown) => typeof each === "object" && each !== null && typeof (each as ServerSettings).host === "string" && Number.isInteger((each as ServerSettings).port) && typeof (each as ServerSettings).secure === "boolean";
  const account = value as EmailAccount | null;
  return typeof account === "object" && account !== null && typeof account.provider === "string" && account.provider in emailProviders && typeof account.address === "string" && addressProblem(account.address) === null && typeof account.imapUser === "string" && server(account.imap) && server(account.smtp);
}
