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
const oneAddress = new RegExp(`^${addressPart}+@${addressPart}+\\.${addressPart}+$`, "u");
/**
 * One in a text: as loosely as above, and in letters and digits alone, of any script and then of the plain alphabet, since
 * typeset text and Chinese put their marks and words right against it (`“pay@shop.example”`). Each is tried only where a
 * run of its characters begins: at every one of them, 60,000 letters with no @ took 8 s.
 */
const addressInText = [
  `(?<!${addressPart})${addressPart}+@${addressPart}+\\.[^\\s@<>(),;:".]+`,
  ...[String.raw`\p{L}\p{M}\p{N}`, "a-z0-9"].map((letters) => `(?<![${letters}._%+'-])[${letters}._%+'-]+@(?:[${letters}-]+\\.)+[${letters}-]+`),
].map((pattern) => new RegExp(pattern, "giu"));

/** An address as one mailbox, or what's wrong with it. */
export function addressProblem(address: string): string | null {
  return oneAddress.test(address.trim()) ? null : "That doesn't look like an email address.";
}

/**
 * Every address in a text, lowercased, each way it can be read: with a mark before it and without (`_pay@shop.example` can be
 * an address, or one in emphasis), and without the marks no one sees that a mail program puts in a long one.
 */
export function addressesInText(text: string): string[] {
  const found = new Set<string>();
  for (const words of new Set([text, text.replace(/\p{Default_Ignorable_Code_Point}+/gu, "")])) {
    for (const pattern of addressInText) {
      for (const [match] of words.matchAll(pattern)) {
        let end = match.length;
        while (end > 0 && "'`*_!?-".includes(match[end - 1]!)) end--;
        const written = match.slice(0, end).toLowerCase();
        for (const address of [written.replace(/^['`*_]+/, ""), written]) if (addressProblem(address) === null) found.add(address);
      }
    }
  }
  return [...found];
}
