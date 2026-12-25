const DROP = new Set(["style", "script", "head", "title", "svg", "template", "noscript", "object", "iframe"]);
const BREAK = new Set(["br", "p", "div", "tr", "table", "ul", "ol", "li", "hr", "h1", "h2", "h3", "h4", "h5", "h6", "pre", "section", "article", "blockquote"]);
// where mail apps start the copy of the previous message (Gmail, Outlook, Yahoo, Thunderbird, Proton)
const HISTORY = /gmail_quote|gmail_attr|divrplyfwdmsg|appendonsend|yahoo_quoted|moz-cite-prefix|protonmail_quote/i;
const ENTITIES: Record<string, string> = { nbsp: " ", amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", eacute: "é", egrave: "è", agrave: "à", ecirc: "ê", ccedil: "ç", ocirc: "ô", ucirc: "û", icirc: "î", rsquo: "’", lsquo: "‘", ldquo: "“", rdquo: "”", hellip: "…", ndash: "–", mdash: "—", euro: "€", laquo: "«", raquo: "»" };
const decode = (s: string) => s.replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z]{2,8});/gi, (m, e: string) => {
  if (e[0] !== "#") return ENTITIES[e.toLowerCase()] ?? m;
  const n = /^#x/i.test(e) ? parseInt(e.slice(2), 16) : Number(e.slice(1));
  return n > 0 && n <= 0x10ffff && !(n >= 0xd800 && n <= 0xdfff) ? String.fromCodePoint(n) : "";
});

/**
 * Readable text of an HTML email. One pass with indexOf, never a regular expression over the whole document: hostile markup
 * (a million "<") must cost linear time. The result is plain text and is only ever shown as text.
 */
export function htmlToText(input: string, dropHistory = true): string {
  const html = input.slice(0, 1_000_000), lower = html.toLowerCase();
  let out = "", i = 0, quoted = 0;
  while (i < html.length) {
    const lt = html.indexOf("<", i);
    if (!quoted) out += html.slice(i, lt < 0 ? html.length : lt).replace(/\s+/g, " ");
    if (lt < 0) break;
    if (html.startsWith("<!--", lt)) { const e = html.indexOf("-->", lt + 4); if (e < 0) break; i = e + 3; continue; }
    const tag = /^<(\/?)([a-z][a-z0-9]{0,15})/.exec(lower.slice(lt, lt + 20));
    if (!tag && !/^<[/!?]/.test(html.slice(lt, lt + 2))) { if (!quoted) out += "<"; i = lt + 1; continue; } // "a < b"
    const gt = html.indexOf(">", lt + 1);
    if (gt < 0) break;
    i = gt + 1;
    if (!tag) continue;
    const [, close, name] = tag as unknown as [string, string, string];
    if (!close && DROP.has(name) && html[gt - 1] !== "/") {
      const e = lower.indexOf(`</${name}`, gt);
      if (e < 0) break;
      const g = html.indexOf(">", e);
      if (g < 0) break;
      i = g + 1;
      continue;
    }
    if (dropHistory) {
      if (!close && out.trim() && HISTORY.test(html.slice(lt, Math.min(gt, lt + 500)))) break;
      if (name === "blockquote") { quoted = Math.max(0, quoted + (close ? -1 : 1)); continue; }
    }
    if (quoted) continue;
    if (BREAK.has(name)) out += name === "li" && !close ? "\n- " : "\n";
    else if (name === "td" || name === "th") out += " ";
  }
  const text = decode(out).split("\n").map((l) => l.replace(/[ \t\u00a0]+/g, " ").trim()).join("\n").replace(/\n{3,}/g, "\n\n").trim();
  return !text && dropHistory ? htmlToText(input, false) : text; // everything was a quote (a bare forward): better all of it than nothing
}
