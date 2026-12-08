// What an email address is, as one rule (no imports, so the guard can use it without the mail libraries): checking a
// recipient and finding addresses in the person's words and mail use the same one (step 5's review, S4).

/** What an address can't hold, as the inside of a negated character class: space, @, brackets, commas, semicolons, colons and straight quotes. */
export const notInAddress = String.raw`\s@<>(),;:"`;

/**
 * What an address may hold, as loosely as mail servers allow (any script, apostrophes): one rule for checking a
 * recipient and for finding addresses in mail, so an address a send accepts is always one an email is known to have
 * shown (step 5's review, S4).
 */
const addressPart = `[^${notInAddress}]`;

/** An address as one mailbox, or what's wrong with it. */
export function addressProblem(address: string): string | null {
  return new RegExp(`^${addressPart}+@${addressPart}+\\.${addressPart}+$`, "u").test(address.trim()) ? null : "That doesn't look like an email address.";
}

/** Every address in a text, lowercased, by the same rule a recipient is checked with. */
export function addressesInText(text: string): string[] {
  const found = new Set<string>();
  for (const match of text.matchAll(new RegExp(`${addressPart}+@${addressPart}+\\.[^\\s@<>(),;:".]+`, "gu"))) {
    const address = match[0].replace(/^['"`*_]+/, "").replace(/['"`*_!?]+$/, "").toLowerCase();
    if (addressProblem(address) === null) found.add(address);
  }
  return [...found];
}
