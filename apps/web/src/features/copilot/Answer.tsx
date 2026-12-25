import Markdown, { type Components } from "react-markdown";
import { Link } from "react-router-dom";
import remarkGfm from "remark-gfm";
import { Folder, Inbox } from "../../components/icons";
import { t } from "../../lib/prefs";
import type { Rec } from "./actions";
import { BookOpen, CheckSquare } from "./icons";
import { copilot } from "./store";

/** On a phone the panel covers the page: following a link should show the page it opens. */
const closeOnPhone = () => { if (matchMedia("(max-width: 639px)").matches) copilot.close(); };

// App links navigate in place (the panel stays open); anything else renders as text, so data can't plant a link.
const components: Components = {
  a: ({ href, children }) => href && /^\/app([/?#]|$)/.test(href)
    ? <Link to={href} onClick={closeOnPhone} className="font-medium text-fg underline decoration-line-strong underline-offset-[3px] hover:decoration-fg">{children}</Link>
    : <span>{children}</span>,
  p: ({ node: _, ...p }) => <p className="my-2.5 first:mt-0 last:mb-0" {...p} />,
  ul: ({ node: _, ...p }) => <ul className="my-2.5 list-disc space-y-1 pl-5 marker:text-dim" {...p} />,
  ol: ({ node: _, ...p }) => <ol className="my-2.5 list-decimal space-y-1 pl-5 marker:text-mute" {...p} />,
  li: ({ node: _, ...p }) => <li className="pl-0.5 [&>p]:my-0.5" {...p} />,
  h1: ({ node: _, ...p }) => <p className="mb-1.5 mt-4 font-semibold first:mt-0" {...p} />,
  h2: ({ node: _, ...p }) => <p className="mb-1.5 mt-4 font-semibold first:mt-0" {...p} />,
  h3: ({ node: _, ...p }) => <p className="mb-1 mt-3 font-semibold first:mt-0" {...p} />,
  strong: ({ node: _, ...p }) => <strong className="font-semibold text-fg" {...p} />,
  blockquote: ({ node: _, ...p }) => <blockquote className="my-2.5 border-l-2 border-line-strong pl-3 text-mute" {...p} />,
  code: ({ node: _, ...p }) => <code className="rounded bg-fg/[.07] px-1 py-px font-mono text-[0.9em]" {...p} />,
  pre: ({ node: _, ...p }) => <pre className="my-2.5 overflow-x-auto rounded-lg bg-fg/[.05] p-3 text-[12.5px] [&_code]:bg-transparent [&_code]:p-0" {...p} />,
  table: ({ node: _, ...p }) => <div className="my-2.5 overflow-x-auto rounded-lg border border-line" tabIndex={0}><table className="w-full text-left text-[13px]" {...p} /></div>,
  th: ({ node: _, ...p }) => <th className="border-b border-line px-2.5 py-1.5 font-medium text-mute" {...p} />,
  td: ({ node: _, ...p }) => <td className="border-b border-line px-2.5 py-1.5 align-top [tr:last-child_&]:border-b-0" {...p} />,
  img: () => null,
};

export function AnswerText({ text }: { text: string }) {
  return (
    <div className="min-w-0 text-[14px] leading-[1.6] text-fg/90 [overflow-wrap:anywhere]">
      <Markdown remarkPlugins={[remarkGfm]} components={components}>{text}</Markdown>
    </div>
  );
}

const ICON = { ticket: Inbox, task: CheckSquare, project: Folder, article: BookOpen } as const;

/** The records the answer rests on, each a link to its page. */
export function Sources({ items }: { items: Rec[] }) {
  if (!items.length) return null;
  return (
    <div className="mt-3">
      <p className="mb-1.5 text-[11.5px] font-medium text-dim">{t("Based on")}</p>
      <ul className="flex flex-wrap gap-1.5">
        {items.map((r) => {
          const Icon = ICON[r.type];
          return (
            <li key={r.id} className="min-w-0 max-w-full">
              <Link to={r.to} onClick={closeOnPhone} className="flex min-w-0 items-center gap-1.5 rounded-full border border-line px-2.5 py-1 text-[12px] text-mute transition-colors hover:border-line-strong hover:text-fg">
                <Icon size={12} className="shrink-0" /><span className="truncate">{r.label}</span>
              </Link>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
