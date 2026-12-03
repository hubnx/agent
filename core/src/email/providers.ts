// Each mail provider hubnx Agent connects to with an app password (docs/decisions/v1-step5.md › 1), in one place: its
// servers, the page where the person makes the password, the steps said on the screen. Outlook isn't here: since
// 16 September 2024 it accepts only Microsoft's own sign-in (decision 9's "after v1").

export type ServerSettings = { readonly host: string; readonly port: number; readonly secure: boolean };

export type EmailProviderId = "gmail" | "icloud" | "yahoo" | "fastmail" | "other";

export type EmailProvider = {
  readonly id: EmailProviderId;
  readonly title: string;
  /** The provider's own page for making an app password; null for "Another provider". */
  readonly passwordPage: string | null;
  /** The steps, in the provider's own menu words. */
  readonly steps: string;
  /** What must be on first, said before the person goes looking. */
  readonly needsFirst: string | null;
  readonly imap: ServerSettings | null;
  readonly smtp: ServerSettings | null;
  /** The IMAP usernames to try, in order (iCloud takes the name before the @ first). */
  readonly imapUsers: (address: string) => readonly string[];
};

const fullAddress = (address: string) => [address];

export const emailProviders: Readonly<Record<EmailProviderId, EmailProvider>> = {
  gmail: {
    id: "gmail",
    title: "Gmail",
    passwordPage: "https://myaccount.google.com/apppasswords",
    steps: "Make an app password for hubnx Agent on Google's page, then paste it here.",
    needsFirst: "2-Step Verification on your Google account",
    imap: { host: "imap.gmail.com", port: 993, secure: true },
    smtp: { host: "smtp.gmail.com", port: 465, secure: true },
    imapUsers: fullAddress,
  },
  icloud: {
    id: "icloud",
    title: "iCloud Mail",
    passwordPage: "https://account.apple.com",
    steps: "On Apple's page: Sign-In and Security › App-Specific Passwords › add one named hubnx Agent.",
    needsFirst: "two-factor authentication on your Apple Account",
    imap: { host: "imap.mail.me.com", port: 993, secure: true },
    smtp: { host: "smtp.mail.me.com", port: 587, secure: false },
    imapUsers: (address) => [address.split("@")[0] ?? address, address],
  },
  yahoo: {
    id: "yahoo",
    title: "Yahoo Mail",
    passwordPage: "https://login.yahoo.com/account/security",
    steps: "On Yahoo's page: External connections › Create app password.",
    needsFirst: "two-step verification on your Yahoo account",
    imap: { host: "imap.mail.yahoo.com", port: 993, secure: true },
    smtp: { host: "smtp.mail.yahoo.com", port: 465, secure: true },
    imapUsers: fullAddress,
  },
  fastmail: {
    id: "fastmail",
    title: "Fastmail",
    passwordPage: "https://app.fastmail.com/settings/security/apps",
    steps: "In Fastmail: Settings › Privacy & Security › Connected apps & API tokens › New app password, with mail access.",
    needsFirst: "a paid Fastmail plan (not Basic)",
    imap: { host: "imap.fastmail.com", port: 993, secure: true },
    smtp: { host: "smtp.fastmail.com", port: 465, secure: true },
    imapUsers: fullAddress,
  },
  other: {
    id: "other",
    title: "Another provider",
    passwordPage: null,
    steps: "Most email services list these under IMAP settings, and many need an app password rather than your usual one.",
    needsFirst: null,
    imap: null,
    smtp: null,
    imapUsers: fullAddress,
  },
};

export function isEmailProviderId(value: unknown): value is EmailProviderId {
  return typeof value === "string" && value in emailProviders;
}

/** The provider an address most likely is, to start the screen on: Gmail's, Apple's and Yahoo's own domains. */
/** How words name a provider: never "Another provider", which reads as nonsense in a sentence (step 5's review, E15). */
export type ProviderNames = { readonly start: string; readonly within: string; readonly own: string };

export function providerNames(provider: EmailProviderId): ProviderNames {
  if (provider === "other") return { start: "Your mail provider", within: "your mail provider", own: "usual" };
  const title = emailProviders[provider].title;
  return { start: title, within: title, own: title };
}

/** Outlook, Hotmail and Live addresses: Microsoft accepts only its own sign-in, which hubnx Agent doesn't have yet. */
export function isMicrosoftAddress(address: string): boolean {
  const domain = address.split("@")[1]?.trim().toLowerCase() ?? "";
  return /^(outlook|hotmail|live|msn|passport|windowslive)\.[a-z.]+$/.test(domain);
}

export function providerForAddress(address: string): EmailProviderId {
  const domain = address.split("@")[1]?.toLowerCase() ?? "";
  if (domain === "gmail.com" || domain === "googlemail.com") return "gmail";
  if (domain === "icloud.com" || domain === "me.com" || domain === "mac.com") return "icloud";
  if (/^yahoo\.|^ymail\.com$|^rocketmail\.com$/.test(domain)) return "yahoo";
  if (domain.startsWith("fastmail.")) return "fastmail";
  return "other";
}
