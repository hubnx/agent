// Reads a server-sent-events stream (the `text/event-stream` format OpenAI, Anthropic and Google stream
// replies in) and yields each event's data. Written here rather than taken from a library: it's 40 lines,
// and every dependency is one more package an agent holding people's keys has to trust.

export type ServerSentEvent = { readonly event: string | null; readonly data: string };

export async function* readServerSentEvents(body: ReadableStream<Uint8Array>): AsyncGenerator<ServerSentEvent> {
  const decoder = new TextDecoder();
  let event: string | null = null;
  let dataLines: string[] = [];

  function* flushLine(line: string): Generator<ServerSentEvent> {
    if (line === "") {
      // A blank line ends an event; one with no data lines carries nothing.
      if (dataLines.length > 0) yield { event, data: dataLines.join("\n") };
      event = null;
      dataLines = [];
      return;
    }
    if (line.startsWith(":")) return; // a comment, sent as a keep-alive
    const colon = line.indexOf(":");
    const field = colon === -1 ? line : line.slice(0, colon);
    // The format allows one space after the colon, and only one.
    let value = colon === -1 ? "" : line.slice(colon + 1);
    if (value.startsWith(" ")) value = value.slice(1);
    if (field === "data") dataLines.push(value);
    else if (field === "event") event = value;
  }

  // An unfinished line is kept as pieces and joined once it ends. Appending to one string and scanning
  // it again on every chunk is quadratic on a long line (OpenClaw's #122513 was the same trap).
  let pieces: string[] = [];
  // Lines end in \n, \r\n or a lone \r. A chunk ending in \r has ended its line; if the next chunk starts
  // with \n, that \n is the rest of the same \r\n.
  let skipLeadingNewline = false;

  for await (const chunk of body) {
    let text = decoder.decode(chunk, { stream: true });
    if (text === "") continue; // only part of a multi-byte character so far
    if (skipLeadingNewline && text.startsWith("\n")) text = text.slice(1);
    skipLeadingNewline = false;
    const lineEnd = /\r\n|\n|\r/g;
    let start = 0;
    let match: RegExpExecArray | null;
    while ((match = lineEnd.exec(text)) !== null) {
      pieces.push(text.slice(start, match.index));
      yield* flushLine(pieces.join(""));
      pieces = [];
      start = match.index + match[0].length;
      if (match[0] === "\r" && start === text.length) skipLeadingNewline = true;
    }
    if (start < text.length) pieces.push(text.slice(start));
  }
  pieces.push(decoder.decode());
  const lastLine = pieces.join("");
  if (lastLine !== "") yield* flushLine(lastLine);
  yield* flushLine(""); // a stream may end without the final blank line
}
