// Words someone else wrote, shown between quote marks on a card. The quote marks are the card's own: the card's
// values are never set apart inside them (channels/card-values.ts), so words that could close the quote early could
// start a "value" of their own choosing, such as a To line that isn't there (the cards review, 1).

export const quoteOpen = "“";
export const quoteClose = "”";

/** Every mark a reader could take for the end of a quote: replaced inside quoted words, with a plain apostrophe. */
const lookalikes = /[“”„‟«»❝❞〝〞〟＂"]/g;

/** `words` between the card's quote marks, with no mark of its own that could end the quote before its end. */
export function quotedWords(words: string): string {
  return `${quoteOpen}${words.replace(lookalikes, "'")}${quoteClose}`;
}
