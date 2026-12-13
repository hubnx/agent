// What "Send the log" sends is hubnx Agent's log with anything personal taken out first, and shown exactly as it will go
// (docs/decisions/v1-step8.md › 2). Only hubnx Agent's own event lines (`surehand_…`), never what anyone said: a quoted
// sentence, where an error could echo a message, is replaced (decided 2026-11-18: a log never carries what people
// said). Then email addresses, keys and tokens, addresses' queries (a calendar's private address is its query or path
// secret), every home folder as ~, and file names outside hubnx Agent's own folders. Redacted first, cut short last, so a
// cut never leaves half a secret or a quote without its end (step 8's review, privacy 2).

/** hubnx Agent's own event line: an optional time, then `surehand_<name>`, then its detail (`: …`, ` key=value`) or nothing. */
const eventLine = /^(\d{4}-\d{2}-\d{2}T[\d:.]+Z )?surehand_[a-z0-9_]*(:|\s|$)/;
const longestLine = 400;

/**
 * A value after a label that names a secret, however it's written: `password: str = "hunter2"`, `api_key=…`,
 * `"token": "…"`, `Authorization: Basic …`, `sessionToken=…`. Short values passed every other rule (Hermes #157615,
 * 2026-11-18: a label-prefixed field dump went out verbatim). The label stays, to read the problem; the value goes.
 */
const labeledSecret = /\b([\w-]*(?:password|passwd|secret|token|api[_-]?key|apikey|authorization|cookie|private[_-]?key))(\s*:\s*[A-Za-z_][\w\[\]<>|.]*)?(\s*[:=]\s*|"\s*:\s*)((?:Bearer|Basic)\s+)?("[^"\n]*"|'[^'\n]*'|[^\s,;}\]]+)/gi;
const withoutLabeledSecrets = (line: string) => line.replace(labeledSecret, (_, label: string, type: string | undefined, separator: string, scheme: string | undefined) => `${label}${type ?? ""}${separator}${scheme ?? ""}<secret>`);

/**
 * Quoted strings, matched in order from the line's start, escapes and all, so one string's closing quote never pairs
 * with the next one's opening (privacy 3: `{"code": "x", "message": "Remind me…"}`). A string with a space in it, or
 * long, is what someone said or a file's name: it goes. Short codes stay ("invalid_api_key").
 */
function withoutSentences(line: string): string {
  const said = (quote: string, inner: string) => (/\s/.test(inner) || inner.length > 40 ? `${quote}…${quote}` : `${quote}${inner}${quote}`);
  return line
    .replace(/"((?:[^"\\\n]|\\.)*)"/g, (_, inner: string) => said('"', inner))
    // A single-quoted run too (Node quotes file names so): an apostrophe may pair with it, and then more goes, never less.
    .replace(/'((?:[^'\\\n]|\\.)*)'/g, (_, inner: string) => said("'", inner))
    .replace(/“[^”\n]*”/g, "“…”")
    .replace(/‘[^’\n]*’/g, "‘…’");
}

/**
 * Any person's home folder, in every spelling a log can hold it (privacy 5): either slash, any case, a file URL, a
 * name with spaces or written %20, Windows' short form (SAMANT~1). Then a path under it outside hubnx Agent's own folders
 * loses everything after its first folder: a file's name is the person's.
 */
function withoutHomes(text: string, home: string): string {
  let said = home.length > 1 ? text.split(home).join("~") : text;
  said = said.replace(/(?:file:\/\/\/?)?(?:[A-Za-z]:)?[\\/](?:Users|home)[\\/](?:[^\\/"'<>\n:]{1,40}?(?=[\\/])|[^\\/\s"'<>]+)/gi, "~");
  // The files folder's name holds a space ("~/hubnx Agent"), and so may the names of files in it: everything after it
  // goes, to the next quote, bracket or the line's end.
  said = said.replace(/~[\\/]hubnx Agent[\\/][^"'<>)\n]*/g, "~/hubnx Agent/…");
  // Its own folders, whose names hold a space ("hubnx Agent"), read whole so they stay readable.
  const ours = /^~[\\/](Library[\\/]Application Support[\\/]hubnx Agent|AppData[\\/](Roaming|Local)[\\/]hubnx Agent|\.config[\\/]hubnx-agent|\.local[\\/]share[\\/]hubnx-agent)/i;
  return said.replace(/~[\\/](?:(?:Library[\\/]Application Support|AppData[\\/](?:Roaming|Local))[\\/]hubnx Agent(?: Check)?)?[^\s"'<>]*/g, (path) => (ours.test(path) ? path : path.replace(/^(~[\\/][^\\/]*)[\\/].*$/, "$1/…")));
}

export function redactLog(text: string, home: string): string {
  const lines = text.split("\n").filter((line) => eventLine.test(line));
  return withoutHomes(lines.map(withoutLabeledSecrets).map(withoutSentences).join("\n"), home)
    // Addresses' queries and fragments, where private tokens live: the address itself stays, to read the problem.
    .replace(/(https?:\/\/[^\s?#"'<>]+)[?#][^\s"'<>]*/gi, "$1?…")
    // A calendar's private address carries its secret in the path (Google's /private-<token>/).
    .replace(/\/private-[A-Za-z0-9]+/g, "/private-…")
    // An address, written plain or inside an address as %40 (Google's calendar: sam%40gmail.com: privacy 4).
    .replace(/[\p{L}\p{N}._%+-]+(?:@|%40)[\p{L}\p{N}.-]+\.[\p{L}]{2,}/gu, "<email>")
    // A Telegram bot's token: digits, a colon, 35 characters.
    .replace(/\b\d{6,12}:[A-Za-z0-9_-]{30,}\b/g, "<key>")
    // A Discord bot's token: three parts joined by dots.
    .replace(/\b[A-Za-z0-9_-]{24,}\.[A-Za-z0-9_-]{6}\.[A-Za-z0-9_-]{27,}\b/g, "<key>")
    // Keys by their makers' prefixes, then any long run of key characters.
    .replace(/\b(sk|pk|rk|xox[abp])-[A-Za-z0-9_-]{8,}/g, "<key>")
    .replace(/\bBearer\s+[A-Za-z0-9._~+/-]+=*/gi, "Bearer <key>")
    .replace(/\b[A-Za-z0-9_-]{32,}\b/g, "<key>")
    .split("\n")
    .map((line) => (line.length > longestLine ? `${line.slice(0, longestLine - 1)}…` : line))
    .join("\n");
}
