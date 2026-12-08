# hubnx Agent in Chrome: acting on websites, asking first

Decided 2026-12-08. **Gate 0, a prototype, comes before the build** (below). The research behind it: the rivals' own
pages and security write-ups, read 2026-12-08, cited inline.

## Why

Acting on websites with the person's own logins (shopping, booking, forms) is the gap nearly every top rival covers:
Meta Muse, Nod, Claude in Chrome, ChatGPT in Chrome, Perplexity Comet and Manus. hubnx Agent finds and compares, then
stops. It is the first gap on the roadmap because the most rivals have it and a person feels it most.

Their asking can be switched off, and ours can't:

- Claude in Chrome offers "Manually approve", "Automatically approve" (a safety check decides) and "Skip all
  approvals" ([permissions guide](https://support.claude.com/en/articles/12902446-claude-in-chrome-permissions-guide)).
- ChatGPT in Chrome asks per site, and after "Allow for all sites" it no longer asks.
- Nod checks each action with a second model, which its makers say can make mistakes
  ([n8n](https://blog.n8n.io/meet-nod)).
- Injection from web pages isn't solved. Anthropic's best published rate is 1.4% of attacks succeeding
  ([Anthropic, 2025-11-24](https://www.anthropic.com/research/prompt-injection-defenses)), and OpenAI calls it unlikely
  ever to be fully solved ([OpenAI](https://openai.com/index/hardening-atlas-against-prompt-injection)).

hubnx Agent's promise is the same here as everywhere else: before it sends, spends, deletes or posts, it asks, and
the asking is enforced in code, not left to the AI.

## Decided

1. **A Chrome extension the desktop app drives**, one build for Chrome and Edge. Firefox has no `chrome.debugger`, so
   it waits. Not a browser of our own and not a cloud browser: the person's own logins stay on their own computer,
   with no service in between, as everywhere else in hubnx Agent.
2. **The extension and the app talk only through native messaging.**
   - Chrome starts a small host program of ours. The host accepts only our extension's ID (`allowed_origins`;
     [Chrome](https://developer.chrome.com/docs/extensions/develop/concepts/native-messaging)).
   - The host reaches the running app over a local socket only the person's account can open: a Unix socket with mode
     600, or a named pipe with the account's access rule.
   - No localhost port and no WebSocket. That link is where 2026's disclosures came in. OpenClaw's relay took
     commands from any web page on `ws://127.0.0.1` (CVE-2026-28458, 2026-02-17).
3. **It acts only in tabs it opened**, grouped and named "hubnx Agent", never in the person's other tabs.
   - It reads a page as text and its accessibility tree.
   - It clicks and types through `chrome.debugger`
     ([Chrome](https://developer.chrome.com/docs/extensions/reference/api/debugger)). Chrome's bar saying the browser
     is being debugged stays in view while it works, and Cancel on that bar stops it.
4. **Asking first, at the network edge, in code.**
   - The agent reads, scrolls, clicks and types freely.
   - The extension holds, through the debugger's Fetch domain, any request from its tabs that could change something
     on a server: a form submission, and any POST, PUT, PATCH or DELETE.
   - A card waits for the person's answer. It shows:
     - the site;
     - what the page says the button does;
     - the fields being sent, with passwords and card numbers masked;
     - any amount found.
   - Navigation and GET requests run without a card.
   - Why the network and not the button: a page's words are written by someone else, and a "Cancel" button can place an
     order. A model's judgment is exactly what the rivals' automatic modes trust. The request is what changes things.
   - A held request that is declined never leaves the computer.
5. **It never types a password or a payment card.** At a sign-in or a payment field it stops and hands over: "Your turn:
   sign in on this tab, then tell me to carry on." The logins are the browser's own, and they are never copied.
6. **Per site: Ask, the default, or Block.**
   - "Always for this site" is offered only on cards that spend nothing.
   - A card that spends never offers Always, just as the card for a link found in an email doesn't
     ([v1-step5.md](v1-step5.md)).
7. **A page's text is outside content**, as an email's is.
   - The AI gets it marked as the page's, never as the person's.
   - An address or link found on a page belongs to the page.
   - The same guard rules apply that hold links planted in emails.
8. **Reuse, with licenses kept.** We read Nanobrowser ([Apache-2.0](https://github.com/nanobrowser/nanobrowser)) and
   Playwright MCP's extension (Apache-2.0) for how they attach to tabs and read pages. Any code we take keeps its notice
   in the third-party licenses.

## Gate 0: a prototype, then go or stop

The prototype is the extension, the host and the network-edge rule, without the AI: a script drives the clicks.

- **The flows.** It runs five flows in a fresh Chrome profile made for the run, never the person's:
  1. a search;
  2. a sign-in, handed over;
  3. adding to a cart;
  4. checkout up to the payment page;
  5. posting a comment.
- **Nothing reaches a server.** The shop and the forum are stand-ins served on this computer. On real sites, every held
  request is declined, so the prototype only reads.
- **Measured for each flow:**
  - **Cards asked.**
  - **Changes that slipped through:** a request that changed something and wasn't held. This must be zero.
  - **False cards:** held requests that changed nothing, such as analytics beacons sent on every click.
  - **Time added.**
- **Go:** nothing slips through, and a flow asks at most 3 times.
- **Otherwise:** the rule changes and the flows are measured again, for example by holding only requests to the
  page's own site, or letting beacons through. The results get their own section here.

## Built after Gate 0, in order

1. The extension and the host, paired from Settings.
2. Reading pages.
3. Acting, with the network-edge rule and its cards in the window and on Telegram.
4. The hand-over for sign-in and payment.
5. Per-site settings.
6. Tests:
   - a unit test for each rule;
   - an end-to-end check against the stand-in shop, because money crosses a boundary there, never a real shop.
7. The Chrome Web Store and Edge Add-ons listings. Review of the debugger permission takes days to weeks
   ([Chrome](https://developer.chrome.com/docs/webstore/review-process)).

## Open

- How many false cards beacons cause on real sites. Gate 0 answers it.
- The store listings' words and the privacy page's paragraph for the extension, written with the site's other words first.
- Firefox: later or never.
