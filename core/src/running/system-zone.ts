// The computer's time zone now, for saying a schedule's zone only when it differs (schedules/zoned.ts › zoneNote).
// Read from /etc/localtime (macOS and Linux) each time, because Node reads the zone once at start: after a trip, a
// hubnx Agent left running would still think it was at home. Elsewhere, Node's own answer.
import { readlinkSync } from "node:fs";

export function currentSystemZone(): string {
  try {
    const target = readlinkSync("/etc/localtime");
    const at = target.indexOf("zoneinfo/");
    if (at !== -1) return target.slice(at + "zoneinfo/".length);
  } catch {
    // No such link (Windows, or a system that copies the file instead): Node's zone, read at start, is the best left.
  }
  return Intl.DateTimeFormat().resolvedOptions().timeZone;
}
