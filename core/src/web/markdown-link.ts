// A link in Markdown that can't be broken by what it carries (step 2's review, agent finding 9): its text without
// brackets or line breaks, and its address with the characters that would end it early escaped. Only http(s).

/** "[CP — Trains](https://cp.pt/en)", or the bare text where the address isn't a web one. */
export function markdownLink(text: string, url: string): string {
  const label = text.replace(/[[\]\n\r]/g, " ").replace(/\s+/g, " ").trim() || "page";
  if (!/^https?:\/\//i.test(url)) return label;
  const address = url.replace(/[()<>\s]/g, (character) => `%${character.charCodeAt(0).toString(16).toUpperCase().padStart(2, "0")}`);
  return `[${label}](${address})`;
}
