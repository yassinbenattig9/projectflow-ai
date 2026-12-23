// Lists the tools a configured mail MCP server offers, with their input schemas, to fill EMAIL_MCP_*_LIST_TOOL / _LIST_ARGS.
// Usage: pnpm email:tools [source]   (source = a name from EMAIL_MCP_SOURCES; omit for the unprefixed EMAIL_MCP_* server)
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { mailConfigs } from "../src/lib/email.js";

const want = process.argv[2]?.toLowerCase();
const cfg = mailConfigs().find((c) => (c.name ?? undefined) === want);
if (!cfg) { console.error(`No mail server named ${want ?? "(default)"} is configured.`); process.exit(1); }
const client = new Client({ name: "projectflow-email-tools", version: "1.0.0" });
await client.connect(cfg.url
  ? new StreamableHTTPClientTransport(new URL(cfg.url), { requestInit: { headers: cfg.token ? { Authorization: `Bearer ${cfg.token}` } : {} } })
  : new StdioClientTransport({ command: cfg.command!, args: cfg.args, stderr: "inherit" }));
for (const t of (await client.listTools()).tools) console.log(`\n${t.name}: ${t.description?.split("\n")[0] ?? ""}\n  ${JSON.stringify(t.inputSchema.properties ?? {})}`);
await client.close();
