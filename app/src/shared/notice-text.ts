// The words of a system notice for what a schedule says (electron/notifications.ts): its name above, what it says below,
// line by line, without Markdown's marks and short enough for a banner. The whole of it stands in the conversation.

/** What a banner shows of the words, more than any system draws; and how far into a long brief they're looked for. */
const shownCharacters = 200;
const readCharacters = 4_000;

export function scheduleNotice(said: { readonly schedule: string; readonly text: string }): { readonly title: string; readonly body: string } {
  const title = shortened(plain(said.schedule).replace(/\n/g, " "), 80);
  // A brief and a watch's find begin with the schedule's name, which stands above already.
  const text = said.text.startsWith(`${said.schedule}:`) ? said.text.slice(said.schedule.length + 1) : said.text;
  const body = shortened(plain(text), shownCharacters);
  return { title, body: body.toLowerCase() === title.toLowerCase() ? "" : body };
}

function plain(text: string): string {
  return text
    .slice(0, readCharacters)
    // A page's or an email's words can hold marks a system refuses a notice for, or that turn the writing round.
    .replace(/(?:(?!\n)[\p{Cc}\u202A-\u202E\u2066-\u2069])+/gu, " ")
    .replace(/!?\[([^[\]\n]{0,300})\]\([^()\s]{0,2000}\)/g, "$1")
    // Only marks that are never the words' own: "12. March", "- 5 °C" and "__init__" stay as they are.
    .replace(/^[ \t]{0,8}#{1,6}[ \t]+/gm, "")
    .replace(/\*\*|`/g, "")
    .replace(/[^\S\n]+/g, " ")
    .replace(/ ?\n[\n ]*/g, "\n")
    .trim();
}

function shortened(text: string, characters: number): string {
  const all = Array.from(text);
  return all.length <= characters ? text : `${all.slice(0, characters - 1).join("").trimEnd()}…`;
}
