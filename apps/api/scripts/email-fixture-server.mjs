// Local stand-in for a mail provider's MCP server (stdio), for tests and the local demo. No network, no account.
// Usage: node scripts/email-fixture-server.mjs [messages.json]
// Messages carry `minutesAgo` instead of a date, so the demo mailbox is always "recent".
// Tools mirror common Gmail MCP servers: search_emails({ label, since, maxResults }) and read_email({ messageId }).
import { readFileSync } from "node:fs";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";

const file = process.argv[2] ?? new URL("./email-fixture.json", import.meta.url);
const started = Date.now();
const messages = JSON.parse(readFileSync(file, "utf8")).map(({ minutesAgo = 0, ...m }) => ({
  label: "INBOX", ...m, date: new Date(started - minutesAgo * 60_000).toISOString(),
}));
const json = (x) => ({ content: [{ type: "text", text: JSON.stringify(x) }] });

const server = new Server({ name: "email-fixture", version: "1.0.0" }, { capabilities: { tools: {} } });
server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: [
    { name: "search_emails", description: "List messages in a label received after `since` (ISO), oldest first, without bodies.",
      inputSchema: { type: "object", properties: { label: { type: "string" }, since: { type: "string" }, maxResults: { type: "number" } } } },
    { name: "read_email", description: "Read one message.", inputSchema: { type: "object", properties: { messageId: { type: "string" } }, required: ["messageId"] } },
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
  return { isError: true, content: [{ type: "text", text: `Unknown tool ${name}` }] };
});
await server.connect(new StdioServerTransport());
