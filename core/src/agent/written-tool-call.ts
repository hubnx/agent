// A small local model sometimes writes the call it meant to make as text (`<tool_call>{"name": …}`, fenced JSON,
// `web_fetch(url=…)`) instead of making it. In the chat the person reads that and asks again; a scheduled run that
// nobody watches would count it as done and send the person the raw text (OpenClaw fixed the same in 2026.11.12,
// #206441). This only says whether a reply's text is such a call: what follows is the caller's.

/** The wrappers models' own templates put around a call (Qwen and Hermes, Llama, Mistral, Claude's XML). */
const callMarkers: readonly RegExp[] = [/<\/?tool_call>/i, /<function=/i, /<\|tool_calls?\|>/i, /\[TOOL_CALLS\]/, /<\|python_tag\|>/, /<invoke\s+name=/i, /<\/?tool_use>/i];

/** Past this, a reply is long prose, not a call; it's scanned no further, so a long reply costs nothing extra. */
const longestScanned = 20_000;

/**
 * How far into the reply a written call may start: a model that writes one instead of acting writes little else ("I'll
 * check the page:" first at most). A briefing that quotes such text further down (a newsletter about AI) is a reply
 * (the 2026-11-29 review, finding 9: five of those in a row would have paused the schedule).
 */
const callStartsWithin = 120;

export function isWrittenToolCall(text: string, toolNames: readonly string[]): boolean {
  const scanned = text.trim().slice(0, longestScanned);
  const near = (index: number) => index >= 0 && index <= callStartsWithin;
  if (callMarkers.some((marker) => near(scanned.search(marker)))) return true;
  const names = new Set(toolNames);
  if (topLevelJson(scanned).some(({ start, value }) => near(start) && calledNames(value).some((name) => names.has(name)))) return true;
  // `web_fetch(url="…")` at the start of a line; a tool's name mid-sentence is only talk about it.
  return toolNames.some((name) => near(scanned.search(new RegExp(`^\\s*\`?${name.replace(/[^A-Za-z0-9_]/g, "\\$&")}\\s*\\(`, "m"))));
}

/** The tool names a parsed value calls: `{"name": …}`, `{"tool": …}`, `{"function": {"name": …}}`, or a list of them. */
function calledNames(value: unknown): string[] {
  if (Array.isArray(value)) return value.flatMap(calledNames);
  if (typeof value !== "object" || value === null) return [];
  const record = value as Record<string, unknown>;
  const named = [record.name, record.tool, record.tool_name, record.function];
  return named.flatMap((field) => (typeof field === "string" ? [field] : typeof field === "object" && field !== null && typeof (field as { name?: unknown }).name === "string" ? [(field as { name: string }).name] : []));
}

/** Every top-level `{…}` or `[…]` in the text that parses as JSON, with where it starts, found in one pass (strings and escapes respected). */
function topLevelJson(text: string): { readonly start: number; readonly value: unknown }[] {
  const found: { readonly start: number; readonly value: unknown }[] = [];
  let depth = 0;
  let start = -1;
  let inString = false;
  let escaped = false;
  for (let index = 0; index < text.length; index++) {
    const character = text[index];
    if (depth > 0 && inString) {
      if (escaped) escaped = false;
      else if (character === "\\") escaped = true;
      else if (character === '"') inString = false;
      continue;
    }
    if (depth > 0 && character === '"') inString = true;
    else if (character === "{" || character === "[") {
      if (depth === 0) start = index;
      depth++;
    } else if ((character === "}" || character === "]") && depth > 0) {
      depth--;
      if (depth === 0) {
        try {
          found.push({ start, value: JSON.parse(text.slice(start, index + 1)) });
        } catch {
          // Brackets in prose, not JSON.
        }
      }
    }
  }
  return found;
}
