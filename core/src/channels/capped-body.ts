// A file's bytes from a response, for every chat channel that downloads one (Telegram, Discord): cut off at the limit
// however large the sender said the file was, never held whole. The caller says what each result means in its own
// chat's errors; this module never sees an address, so nothing here can put one in a message.

/** `too_big`: more than `mostBytes`, said or sent. `broken`: no body, or the connection failed part-way. */
export async function bytesUpTo(response: Response, mostBytes: number): Promise<Uint8Array | "too_big" | "broken"> {
  const declared = Number(response.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > mostBytes) return "too_big";
  if (!response.body) return "broken";
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for await (const chunk of response.body) {
      total += chunk.length;
      // A file bigger than it was said to be is cut off here, never held whole.
      if (total > mostBytes) return "too_big";
      chunks.push(chunk);
    }
  } catch {
    return "broken";
  }
  return Buffer.concat(chunks);
}
