// Email's public surface (docs/decisions/v1-step5.md): the providers, the mailbox, the tools, the stand-ins for checks.
export { emailProviders, isEmailProviderId, isMicrosoftAddress, providerForAddress, providerNames, type EmailProvider, type EmailProviderId, type ProviderNames, type ServerSettings } from "./providers.ts";
export { listInbox, MailError, openMessage, searchMail, signInImap, type EmailAccount, type MailProblem, type MessageSummary, type OpenedMessage, type StandInServers } from "./mailbox.ts";
export { emailTools, type EmailToolOptions } from "./tools.ts";
export { parseRecipients, saveDraft, sendMail, type Outgoing, type SentCopy } from "./send.ts";
export { addressProblem, addressesInText } from "./address.ts";
export { connectEmail, isEmailAccount, verifySmtp, type ConnectRequest } from "./connect.ts";
export { standInImap, standInSmtp } from "./stand-in.ts";
