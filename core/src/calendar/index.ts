// The calendar's public surface (docs/decisions/v1-step5.md › 5c): reading it, the tool, the setting.
export { caldavEvents, eventsFromIcs, eventsWords, fetchIcs, icsAddress, type CalendarEvent } from "./read.ts";
export { calendarTools, checkCalendar, isCalendarSetting, readEvents, type CalendarAccess, type CalendarSetting } from "./tools.ts";
