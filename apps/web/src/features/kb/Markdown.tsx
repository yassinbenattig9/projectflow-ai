import clsx from "clsx";
import Markdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";

/** Article typography: a ~68ch measure, a calm vertical rhythm, and tokens only so both themes read well. */
const components: Components = {
  h1: ({ node: _, ...p }) => <h2 className="mt-10 mb-3 text-[24px] font-medium leading-tight tracking-[-0.03em] first:mt-0" {...p} />,
  h2: ({ node: _, ...p }) => <h2 className="mt-10 mb-3 text-[20px] font-medium leading-snug tracking-[-0.025em] first:mt-0" {...p} />,
  h3: ({ node: _, ...p }) => <h3 className="mt-8 mb-2 text-[16.5px] font-semibold leading-snug tracking-[-0.015em] first:mt-0" {...p} />,
  h4: ({ node: _, ...p }) => <h4 className="mt-6 mb-2 text-[15px] font-semibold first:mt-0" {...p} />,
  p: ({ node: _, ...p }) => <p className="my-4 first:mt-0 last:mb-0" {...p} />,
  ul: ({ node: _, ...p }) => <ul className="my-4 list-disc space-y-1.5 pl-6 marker:text-dim" {...p} />,
  ol: ({ node: _, ...p }) => <ol className="my-4 list-decimal space-y-2 pl-6 marker:font-medium marker:text-mute" {...p} />,
  li: ({ node: _, ...p }) => <li className="pl-1.5 [&>p]:my-1" {...p} />,
  a: ({ node: _, href, ...p }) => {
    const external = /^https?:\/\//.test(href ?? "");
    return <a href={href} className="font-medium text-fg underline decoration-line-strong decoration-1 underline-offset-[3px] hover:decoration-fg"
      {...(external ? { target: "_blank", rel: "noopener noreferrer" } : {})} {...p} />;
  },
  strong: ({ node: _, ...p }) => <strong className="font-semibold text-fg" {...p} />,
  blockquote: ({ node: _, ...p }) => <blockquote className="my-5 rounded-r-xl border-l-2 border-line-strong bg-fg/[.03] py-3 pl-4 pr-4 text-mute [&>p]:my-1" {...p} />,
  hr: () => <hr className="my-8 border-line" />,
  code: ({ node: _, className, children, ...p }) => {
    const block = /language-/.test(className ?? "") || String(children).includes("\n");
    return block
      ? <code className={clsx("block", className)} {...p}>{children}</code>
      : <code className="rounded-md bg-fg/[.07] px-1.5 py-0.5 font-mono text-[0.88em] text-fg" {...p}>{children}</code>;
  },
  pre: ({ node: _, ...p }) => <pre className="my-5 overflow-x-auto rounded-xl border border-line bg-fg/[.04] p-4 font-mono text-[13px] leading-relaxed" {...p} />,
  table: ({ node: _, ...p }) => (
    <div className="my-6 overflow-x-auto rounded-xl border border-line" tabIndex={0}>
      <table className="w-full border-collapse text-left text-[14px]" {...p} />
    </div>
  ),
  thead: ({ node: _, ...p }) => <thead className="bg-fg/[.03]" {...p} />,
  th: ({ node: _, ...p }) => <th className="border-b border-line px-3.5 py-2.5 text-[12.5px] font-semibold text-mute" {...p} />,
  td: ({ node: _, ...p }) => <td className="border-b border-line px-3.5 py-2.5 align-top [tr:last-child_&]:border-b-0" {...p} />,
  img: ({ node: _, alt, ...p }) => <img alt={alt ?? ""} className="my-5 max-w-full rounded-xl border border-line" loading="lazy" {...p} />,
};

export function ArticleBody({ markdown, className }: { markdown: string; className?: string }) {
  return (
    <div className={clsx("max-w-[68ch] text-[16px] leading-[1.7] text-fg/90 [overflow-wrap:anywhere]", className)}>
      <Markdown remarkPlugins={[remarkGfm]} components={components}>{markdown}</Markdown>
    </div>
  );
}

/** Search snippets come back as plain text with [[match]] markers; render them as <mark> without any HTML injection. */
export function Snippet({ text, className }: { text: string; className?: string }) {
  const parts = text.split(/\[\[|\]\]/);
  return (
    <p className={clsx("text-[13px] leading-relaxed text-mute", className)}>
      {parts.map((s, i) => (i % 2 ? <mark key={i} className="rounded-[3px] bg-fg/[.09] px-0.5 font-medium text-fg">{s}</mark> : s))}
    </p>
  );
}
