import {
  parseGusMarkdown,
  type GusInline,
  type GusMarkdownBlock,
} from "@itam/shared";
import { Fragment, useMemo } from "react";
import { cn } from "~/lib/utils";

function renderInlines(inlines: readonly GusInline[], keyPrefix: string) {
  return inlines.map((node, idx) => {
    const key = `${keyPrefix}-${idx}`;
    switch (node.type) {
      case "text":
        return <Fragment key={key}>{node.text}</Fragment>;
      case "break":
        return <br key={key} />;
      case "code":
        return (
          <code
            key={key}
            className="rounded-md bg-muted/85 px-1.5 py-0.5 font-mono text-[12px] text-foreground ring-1 ring-inset ring-border/60"
          >
            {node.text}
          </code>
        );
      case "bold":
        return (
          <strong key={key} className="font-semibold text-foreground">
            {renderInlines(node.children, key)}
          </strong>
        );
      case "italic":
        return (
          <em key={key} className="italic">
            {renderInlines(node.children, key)}
          </em>
        );
      case "boldItalic":
        return (
          <strong key={key} className="font-semibold italic text-foreground">
            {renderInlines(node.children, key)}
          </strong>
        );
      case "strike":
        return (
          <del key={key} className="text-muted-foreground line-through">
            {renderInlines(node.children, key)}
          </del>
        );
      case "link": {
        const external = /^https?:\/\//i.test(node.href);
        return (
          <a
            key={key}
            href={node.href}
            {...(external ? { target: "_blank", rel: "noopener noreferrer" } : {})}
            className="font-medium text-brand underline decoration-brand/40 underline-offset-2 transition-colors hover:decoration-brand"
          >
            {renderInlines(node.children, key)}
          </a>
        );
      }
    }
  });
}

function renderBlocks(blocks: readonly GusMarkdownBlock[], keyPrefix: string) {
  return blocks.map((block, idx) => {
    const key = `${keyPrefix}-${idx}`;
    switch (block.type) {
      case "heading": {
        const sizeClass =
          block.level <= 2
            ? "text-[14px] font-semibold tracking-tight text-foreground pt-1"
            : "text-[13px] font-semibold text-foreground pt-0.5";
        return (
          <p key={key} role="heading" aria-level={Math.min(6, block.level + 2)} className={sizeClass}>
            {renderInlines(block.inlines, key)}
          </p>
        );
      }
      case "paragraph":
        return (
          <p key={key} className="leading-[1.6] text-foreground/95">
            {renderInlines(block.inlines, key)}
          </p>
        );
      case "list": {
        const ListTag = block.ordered ? "ol" : "ul";
        return (
          <ListTag
            key={key}
            {...(block.ordered && block.start !== 1 ? { start: block.start } : {})}
            className={cn(
              "space-y-1.5 text-foreground/95",
              block.ordered
                ? "list-decimal pl-5 marker:text-muted-foreground/75"
                : "list-disc pl-4.5 marker:text-muted-foreground/60",
            )}
          >
            {block.items.map((item, itemIdx) => {
              const itemKey = `${key}-i${itemIdx}`;
              return (
                <li key={itemKey} className="pl-0.5 leading-[1.55]">
                  <div>{renderInlines(item.inlines, itemKey)}</div>
                  {item.children?.length ? (
                    <div className="mt-1.5 space-y-1.5">
                      {renderBlocks(item.children, `${itemKey}-c`)}
                    </div>
                  ) : null}
                </li>
              );
            })}
          </ListTag>
        );
      }
      case "code":
        return (
          <pre
            key={key}
            className="overflow-x-auto rounded-lg border border-border/70 bg-muted/60 px-3 py-2 font-mono text-[12px] leading-relaxed text-foreground"
          >
            <code>{block.content}</code>
          </pre>
        );
      case "blockquote":
        return (
          <blockquote
            key={key}
            className="space-y-1.5 border-l-2 border-brand/40 pl-3 text-muted-foreground"
          >
            {renderBlocks(block.blocks, key)}
          </blockquote>
        );
      case "table":
        return (
          <div key={key} className="overflow-x-auto rounded-lg border border-border/75 bg-card/70">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-border/70 bg-muted/40 text-muted-foreground">
                  {block.headers.map((cell, cIdx) => (
                    <th key={`${key}-h${cIdx}`} className="px-2.5 py-1.5 font-medium">
                      {renderInlines(cell, `${key}-h${cIdx}`)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-border/60">
                {block.rows.map((row, rIdx) => (
                  <tr key={`${key}-r${rIdx}`}>
                    {row.map((cell, cIdx) => (
                      <td key={`${key}-r${rIdx}-c${cIdx}`} className="px-2.5 py-1.5 align-top text-foreground/95">
                        {renderInlines(cell, `${key}-r${rIdx}-c${cIdx}`)}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        );
      case "hr":
        return <hr key={key} className="my-2 border-border/70" />;
    }
  });
}

/** Renders GUS's Markdown reply cleanly as safe React elements (no raw HTML). */
export function GusMarkdown({ content, className }: { content: string; className?: string }) {
  const blocks = useMemo(() => parseGusMarkdown(content), [content]);
  if (blocks.length === 0) return null;
  return (
    <div className={cn("space-y-2.5 text-[13.5px] break-words", className)}>
      {renderBlocks(blocks, "md")}
    </div>
  );
}
