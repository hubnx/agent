// A stand-in CalDAV server on this computer for tests and checks (docs/decisions/v1-step5.md › 6): iCloud's calendars
// as tsdav reads them, never Apple's. It answers the discovery tsdav does (the account's principal, its calendar
// home, the calendars there) and a calendar query, from the calendar files it's given; Basic sign-in checked.

import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

const escape = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const multistatus = (responses: string) => `<?xml version="1.0" encoding="utf-8"?>\n<d:multistatus xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav" xmlns:cs="http://calendarserver.org/ns/">${responses}</d:multistatus>`;
const response = (href: string, props: string) => `<d:response><d:href>${href}</d:href><d:propstat><d:prop>${props}</d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>`;

export async function standInCaldav(options: { readonly user: string; readonly password: string; readonly calendars: readonly string[] }) {
  const requests: string[] = [];
  const server = createServer((request: IncomingMessage, reply: ServerResponse) => {
    let body = "";
    request.on("data", (chunk) => (body += chunk));
    request.on("end", () => {
      requests.push(`${request.method} ${request.url}`);
      const expected = `Basic ${Buffer.from(`${options.user}:${options.password}`).toString("base64")}`;
      if (request.headers.authorization !== expected) return void reply.writeHead(401, { "www-authenticate": 'Basic realm="stand-in"' }).end();
      const send = (xml: string) => reply.writeHead(207, { "content-type": "application/xml; charset=utf-8" }).end(xml);
      const url = request.url ?? "/";
      if (url.startsWith("/.well-known/caldav")) return void reply.writeHead(301, { location: "/" }).end();
      if (request.method === "PROPFIND" && /current-user-principal/.test(body)) return send(multistatus(response(url, "<d:current-user-principal><d:href>/principal/</d:href></d:current-user-principal>")));
      if (request.method === "PROPFIND" && /calendar-home-set/.test(body)) return send(multistatus(response("/principal/", "<c:calendar-home-set><d:href>/calendars/</d:href></c:calendar-home-set>")));
      if (request.method === "PROPFIND" && url.startsWith("/calendars/")) {
        return send(multistatus(`${response("/calendars/", "<d:resourcetype><d:collection/></d:resourcetype>")}${response("/calendars/home/", '<d:resourcetype><d:collection/><c:calendar/></d:resourcetype><d:displayname>Home</d:displayname><c:supported-calendar-component-set><c:comp name="VEVENT"/></c:supported-calendar-component-set><cs:getctag>1</cs:getctag>')}`));
      }
      if (request.method === "REPORT" && url.startsWith("/calendars/home/")) {
        return send(multistatus(options.calendars.map((text, index) => response(`/calendars/home/${index + 1}.ics`, `<d:getetag>"${index + 1}"</d:getetag><c:calendar-data>${escape(text)}</c:calendar-data>`)).join("")));
      }
      reply.writeHead(404).end();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    requests,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}
