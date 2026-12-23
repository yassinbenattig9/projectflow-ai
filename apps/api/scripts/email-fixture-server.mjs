// Local stand-in for a mail provider's MCP server (stdio), for tests and the local demo. No network, no account.
// Usage: node scripts/email-fixture-server.mjs [messages.json]
// Messages carry `minutesAgo` instead of a date, so the demo mailbox is always "recent".
// Tools mirror common Gmail MCP servers: search_emails({ label, since, maxResults }), read_email({ messageId }) and
// send_email({ to, subject, body, threadId?, inReplyTo? }) (nothing is sent: it answers with a made-up id).
// Each message gets the Authentication-Results pass a real provider would add, unless it has its own `headers` (e.g. {} for a spoof).
import { readFileSync } from "node:fs";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";

const file = process.argv[2] ?? new URL("./email-fixture.json", import.meta.url);
const started = Date.now();
const domain = (from) => /@([^>\s]+)/.exec(from)?.[1]?.toLowerCase() ?? "";
const messages = JSON.parse(readFileSync(file, "utf8")).map(({ minutesAgo = 0, ...m }) => ({
  label: "INBOX", headers: { "Authentication-Results": `fixture.local; dmarc=pass header.from=${domain(m.from)}` },
  ...m, date: new Date(started - minutesAgo * 60_000).toISOString(),
}));
let sent = 0;
const json = (x) => ({ content: [{ type: "text", text: JSON.stringify(x) }] });

const server = new Server({ name: "email-fixture", version: "1.0.0" }, { capabilities: { tools: {} } });
server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: [
    { name: "search_emails", description: "List messages in a label received after `since` (ISO), oldest first, without bodies.",
      inputSchema: { type: "object", properties: { label: { type: "string" }, since: { type: "string" }, maxResults: { type: "number" } } } },
    { name: "read_email", description: "Read one message.", inputSchema: { type: "object", properties: { messageId: { type: "string" } }, required: ["messageId"] } },
    { name: "send_email", description: "Pretend to send an email.",
      inputSchema: { type: "object", properties: { to: { type: "array", items: { type: "string" } }, subject: { type: "string" }, body: { type: "string" }, threadId: { type: "string" }, inReplyTo: { type: "string" } }, required: ["to", "subject", "body"] } },
  ],
}));
server.setRequestHandler(CallToolRequestSchema, async ({ params: { name, arguments: a = {} } }) => {
  if (name === "search_emails") {
    const since = a.since ? Date.parse(String(a.since)) : 0;
    const hits = messages.filter((m) => m.label.toLowerCase() === String(a.label ?? "INBOX").toLowerCase() && Date.parse(m.date) > since)
      .sort((x, y) => x.date.localeCompare(y.date)).slice(0, Number(a.maxResults ?? 50));
    return json({ messages: hits.map(({ body: _body, ...m }) => m) });
  }
  if (name === "read_email") {
    const m = messages.find((x) => x.id === a.messageId);
    return m ? json(m) : { isError: true, content: [{ type: "text", text: `No message ${a.messageId}` }] };
  }
  if (name === "send_email") {
    if (!Array.isArray(a.to) || !a.to.length || !a.subject || !a.body) return { isError: true, content: [{ type: "text", text: "to, subject and body are required" }] };
    return { content: [{ type: "text", text: `Email sent successfully with ID: fx-sent-${started}-${++sent}` }] };
  }
  return { isError: true, content: [{ type: "text", text: `Unknown tool ${name}` }] };
});
await server.connect(new StdioServerTransport());
