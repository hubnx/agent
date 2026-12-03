// How this computer shows the time, read once as the app starts and handed to the core's process and the window, so
// every time hubnx Agent words reads as the system's clock does (v1-step2.md › Review of 2b, 5). Chromium
// formats by the app's language alone (en-US: 12-hour), never the system's switch, so the switch is read here.
import { app, systemPreferences } from "electron";
import { localeClockStyle, localeDateOrder, type ClockStyle, type DateOrder } from "@surehand/core/schedules";
export { clockArgument } from "../src/shared/protocol.ts";

export function systemClockStyle(): ClockStyle {
  // macOS: Date & Time's "24-hour time" switch, kept as these two settings when it differs from the region's own.
  if (process.platform === "darwin") {
    if (systemPreferences.getUserDefault("AppleICUForce24HourTime", "boolean")) return "24_hour";
    if (systemPreferences.getUserDefault("AppleICUForce12HourTime", "boolean")) return "12_hour";
  }
  // Elsewhere, and on a Mac left at its region's own: the region's clock (Windows' and Linux's own time formats,
  // set apart from the region, are the backlog's).
  return localeClockStyle(app.getSystemLocale());
}

/** Whether this computer's region writes "December 1" or "1 December" (v1-step3.md › 3b: spending). */
export function systemDateOrder(): DateOrder {
  return localeDateOrder(app.getSystemLocale());
}
