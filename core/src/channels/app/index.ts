// The app channel's public surface (docs/decisions/v1-app.md › 6). Callers import from here and nowhere deeper.
export { appChannel, type AppChannel, type AppChannelOptions, type CardChoice, type WindowEvent } from "./channel.ts";
export type { CardView, ThreadEntry } from "./thread.ts";
