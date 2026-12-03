// A page's readable text, for a person or a model: scripts, styles and tags left out, a line per block. Every
// scan is linear: a page of unclosed tags made a pattern version take minutes and freeze every chat (the
// schedules review, 2026-11-13).

export function textOfPage(html: string): string {
  let text = withoutBlocks(withoutComments(html), ["script", "style", "noscript", "template", "svg"]);
  text = text.replace(/<\/?(?:p|div|br|li|tr|h[1-6]|section|article|header|footer|table|ul|ol|blockquote|pre)\b[^<>]*>/gi, "\n").replace(/<[^<>]*>/g, " ");
  return decodeEntities(text)
    .split("\n")
    .map((line) => line.replace(/\s+/g, " ").trim())
    .filter((line) => line !== "")
    .join("\n");
}

function withoutComments(html: string): string {
  let out = "";
  let at = 0;
  for (let open = html.indexOf("<!--", at); open !== -1; open = html.indexOf("<!--", at)) {
    out += html.slice(at, open);
    const close = html.indexOf("-->", open + 4);
    if (close === -1) return out; // an unclosed comment runs to the end
    at = close + 3;
  }
  return out + html.slice(at);
}

/** The text with each named element and its contents removed; an element left unclosed removes the rest. */
function withoutBlocks(html: string, names: readonly string[]): string {
  const lower = html.toLowerCase();
  const opening = new RegExp(`<(${names.join("|")})\\b`, "gi");
  let out = "";
  let at = 0;
  for (let match = opening.exec(html); match; match = opening.exec(html)) {
    if (match.index < at) continue;
    out += html.slice(at, match.index);
    const close = lower.indexOf(`</${match[1]!.toLowerCase()}`, match.index + 1);
    if (close === -1) return out;
    const end = lower.indexOf(">", close);
    at = end === -1 ? html.length : end + 1;
    opening.lastIndex = at;
  }
  return out + html.slice(at);
}

/** Each named element's inner text, in order: one pass, with a missing closing tag ending the search. */
export function elements(xml: string, lower: string, name: string, from = 0, to = xml.length): string[] {
  const found: string[] = [];
  const opening = new RegExp(`<${name}\\b[^<>]*>`, "gi");
  opening.lastIndex = from;
  for (let match = opening.exec(xml); match && match.index < to; match = opening.exec(xml)) {
    const start = match.index + match[0].length;
    const close = lower.indexOf(`</${name.toLowerCase()}`, start);
    if (close === -1 || close > to) break;
    found.push(xml.slice(start, close));
    opening.lastIndex = close;
  }
  return found;
}

export function decodeEntities(text: string): string {
  const named: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
  return text.replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z]{2,8});/gi, (whole, name: string) => {
    if (name.startsWith("#x") || name.startsWith("#X")) return safeCodePoint(Number.parseInt(name.slice(2), 16), whole);
    if (name.startsWith("#")) return safeCodePoint(Number(name.slice(1)), whole);
    return named[name.toLowerCase()] ?? whole;
  });
}

function safeCodePoint(code: number, fallback: string): string {
  return Number.isInteger(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : fallback;
}
