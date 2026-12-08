// What every channel gives the running hubnx Agent. Each channel's own surface is beside it (./telegram, ./app).
export { appChannelName, cardLines, cardOutcomeWords, looksLikeTypedAnswer, receiptLineWords, receiptOneLine, useTheButtons, type Asking, type AskedAgain, type CardOutcome, type Channel, type ChannelMaker, type Delivery, type IncomingMessage, type MessageOutcome, type Receipt, type SaidElsewhere, type TellExtras } from "./channel.ts";
export { replyBlocks, type Block, type Span } from "./markdown.ts";
export { valueSpans, type CardSpan } from "./card-values.ts";
// The marks receipts use, for a screen that shows them too (the app's Log).
export { marks, type Mark } from "../agent/marks.ts";
