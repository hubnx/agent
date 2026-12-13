// What every channel gives the running hubnx Agent. Each channel's own surface is beside it (./telegram, ./app).
export { appChannelName, cardLines, cardOutcomeWords, looksLikeTypedAnswer, receiptLineWords, receiptOneLine, useTheButtons, type Asking, type AskedAgain, type CardOutcome, type Channel, type ChannelMaker, type Delivery, type IncomingMessage, type MessageOutcome, type Receipt, type SaidElsewhere, type TellExtras } from "./channel.ts";
// A file sent with a message: what is accepted, what it becomes for the AI, and where it is kept (docs/decisions/0.3-features.md › 1).
export { acceptedFilesLine, attachmentLimits, fileNameFor, outsideContentNaming, readAttachments, readClaimedFiles, refusalBeforeReading, type Attachment, type ClaimedFile, type FileClaim, type ReadAttachments, type ReadingOptions } from "./attachments.ts";
export { attachmentsFolderName, saveAttachments, type SavedAttachment, type WhereToSave } from "./saved-attachments.ts";
export { replyBlocks, type Block, type Span } from "./markdown.ts";
export { valueSpans, type CardSpan } from "./card-values.ts";
// The marks receipts use, for a screen that shows them too (the app's Log).
export { marks, type Mark } from "../agent/marks.ts";
