/**
 * Safe, zero-dependency Markdown parser and plain-text formatter for GUS
 * responses. Parses into a small AST (never raw HTML) so Web renders crisp
 * React elements and Mobile renders clean, readable plain text.
 */

export type GusInline =
  | { type: "text"; text: string }
  | { type: "code"; text: string }
  | { type: "bold"; children: GusInline[] }
  | { type: "italic"; children: GusInline[] }
  | { type: "boldItalic"; children: GusInline[] }
  | { type: "strike"; children: GusInline[] }
  | { type: "link"; href: string; children: GusInline[] }
  | { type: "break" };

export type GusListItem = {
  inlines: GusInline[];
  children?: GusMarkdownBlock[];
};

export type GusMarkdownBlock =
  | { type: "heading"; level: 1 | 2 | 3 | 4; inlines: GusInline[] }
  | { type: "paragraph"; inlines: GusInline[] }
  | { type: "list"; ordered: boolean; start: number; items: GusListItem[] }
  | { type: "code"; language: string; content: string }
  | { type: "blockquote"; blocks: GusMarkdownBlock[] }
  | { type: "table"; headers: GusInline[][]; rows: GusInline[][][] }
  | { type: "hr" };

const SAFE_URL_RE = /^(?:https?:\/\/|mailto:|\/(?!\/))/i;

function isWordChar(ch: string | undefined): boolean {
  return Boolean(ch && /[A-Za-z0-9]/.test(ch));
}

function isSafeHref(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed || !SAFE_URL_RE.test(trimmed)) return null;
  if (/[\u0000-\u001f\s]/.test(trimmed)) return null;
  return trimmed;
}

function pushText(out: GusInline[], text: string) {
  if (!text) return;
  const last = out[out.length - 1];
  if (last && last.type === "text") {
    last.text += text;
  } else {
    out.push({ type: "text", text });
  }
}

/** Find matching closing delimiter outside inline code spans. */
function findClosingDelimiter(
  text: string,
  from: number,
  delim: string,
  opts: { wordBoundary?: boolean; disallowSpaceEdge?: boolean } = {},
): number {
  let i = from;
  while (i < text.length) {
    if (text[i] === "\\") {
      i += 2;
      continue;
    }
    if (text[i] === "`") {
      const closeTick = text.indexOf("`", i + 1);
      if (closeTick !== -1) {
        i = closeTick + 1;
        continue;
      }
    }
    if (text.startsWith(delim, i)) {
      const before = i > 0 ? text[i - 1] : undefined;
      const after = text[i + delim.length];
      const okEdge = !opts.disallowSpaceEdge || (before !== undefined && !/\s/.test(before));
      const okBoundary = !opts.wordBoundary || !isWordChar(after);
      // Avoid matching "**" when looking for single "*"
      const exactSingle =
        delim.length !== 1 || (before !== delim && after !== delim);
      if (i > from && okEdge && okBoundary && exactSingle) {
        return i;
      }
    }
    i++;
  }
  return -1;
}

/** Parse inline Markdown spans safely into AST nodes. */
export function parseGusInlines(input: string, depth = 0): GusInline[] {
  if (!input) return [];
  if (depth > 6) return [{ type: "text", text: input }];

  const out: GusInline[] = [];
  let i = 0;

  while (i < input.length) {
    const ch = input[i]!;

    // Explicit line break inside a paragraph/list item
    if (ch === "\n") {
      out.push({ type: "break" });
      i++;
      continue;
    }

    // Backslash escape for punctuation
    if (ch === "\\" && i + 1 < input.length && /[\\`*_{}[\]()#+\-.!~|]/.test(input[i + 1]!)) {
      pushText(out, input[i + 1]!);
      i += 2;
      continue;
    }

    // Inline code (`code` or ``code``)
    if (ch === "`") {
      let ticks = 1;
      while (input[i + ticks] === "`") ticks++;
      const fence = "`".repeat(ticks);
      const close = input.indexOf(fence, i + ticks);
      if (close !== -1 && close > i + ticks) {
        const rawCode = input.slice(i + ticks, close);
        const cleaned = rawCode.length >= 2 && rawCode.startsWith(" ") && rawCode.endsWith(" ") && rawCode.trim().length > 0
          ? rawCode.slice(1, -1)
          : rawCode;
        out.push({ type: "code", text: cleaned });
        i = close + ticks;
        continue;
      }
    }

    // Link [label](url)
    if (ch === "[") {
      const closeBracket = input.indexOf("]", i + 1);
      if (closeBracket !== -1 && input[closeBracket + 1] === "(") {
        const closeParen = input.indexOf(")", closeBracket + 2);
        if (closeParen !== -1) {
          const label = input.slice(i + 1, closeBracket);
          const href = isSafeHref(input.slice(closeBracket + 2, closeParen));
          if (label && href) {
            out.push({ type: "link", href, children: parseGusInlines(label, depth + 1) });
            i = closeParen + 1;
            continue;
          }
        }
      }
    }

    // Bold + italic (***text***)
    if (input.startsWith("***", i) && !/\s/.test(input[i + 3] ?? " ")) {
      const close = findClosingDelimiter(input, i + 3, "***", { disallowSpaceEdge: true });
      if (close !== -1) {
        out.push({ type: "boldItalic", children: parseGusInlines(input.slice(i + 3, close), depth + 1) });
        i = close + 3;
        continue;
      }
    }

    // Bold (**text**)
    if (input.startsWith("**", i) && !/\s/.test(input[i + 2] ?? " ")) {
      const close = findClosingDelimiter(input, i + 2, "**", { disallowSpaceEdge: true });
      if (close !== -1) {
        out.push({ type: "bold", children: parseGusInlines(input.slice(i + 2, close), depth + 1) });
        i = close + 2;
        continue;
      }
    }

    // Bold (__text__) — word-boundary safe so identifiers stay intact
    if (input.startsWith("__", i) && !isWordChar(input[i - 1]) && !/\s/.test(input[i + 2] ?? " ")) {
      const close = findClosingDelimiter(input, i + 2, "__", { wordBoundary: true, disallowSpaceEdge: true });
      if (close !== -1) {
        out.push({ type: "bold", children: parseGusInlines(input.slice(i + 2, close), depth + 1) });
        i = close + 2;
        continue;
      }
    }

    // Strikethrough (~~text~~)
    if (input.startsWith("~~", i) && !/\s/.test(input[i + 2] ?? " ")) {
      const close = findClosingDelimiter(input, i + 2, "~~", { disallowSpaceEdge: true });
      if (close !== -1) {
        out.push({ type: "strike", children: parseGusInlines(input.slice(i + 2, close), depth + 1) });
        i = close + 2;
        continue;
      }
    }

    // Italic (*text*)
    if (ch === "*" && input[i + 1] !== "*" && !/\s/.test(input[i + 1] ?? " ")) {
      const close = findClosingDelimiter(input, i + 1, "*", { disallowSpaceEdge: true });
      if (close !== -1) {
        out.push({ type: "italic", children: parseGusInlines(input.slice(i + 1, close), depth + 1) });
        i = close + 1;
        continue;
      }
    }

    // Italic (_text_) — strictly word-boundary safe so UX3405CA_UX3405CA / in_stock never italicize!
    if (ch === "_" && input[i + 1] !== "_" && !isWordChar(input[i - 1]) && !/\s/.test(input[i + 1] ?? " ")) {
      const close = findClosingDelimiter(input, i + 1, "_", { wordBoundary: true, disallowSpaceEdge: true });
      if (close !== -1) {
        out.push({ type: "italic", children: parseGusInlines(input.slice(i + 1, close), depth + 1) });
        i = close + 1;
        continue;
      }
    }

    pushText(out, ch);
    i++;
  }

  return out;
}

const HEADING_RE = /^(#{1,6})\s+(.+?)\s*#*$/;
const HR_RE = /^\s*(?:---+|\*\*\*+|___+)\s*$/;
const FENCE_RE = /^\s*```([\w-]*)\s*$/;
const UL_RE = /^(\s*)[-*•]\s+(.*)$/;
const OL_RE = /^(\s*)(\d+)[.)]\s+(.*)$/;
const TABLE_SEP_RE = /^\s*\|?\s*:?-{3,}:?\s*(?:\|\s*:?-{3,}:?\s*)*\|?\s*$/;

function splitTableRow(line: string): string[] {
  let trimmed = line.trim();
  if (trimmed.startsWith("|")) trimmed = trimmed.slice(1);
  if (trimmed.endsWith("|")) trimmed = trimmed.slice(0, -1);
  return trimmed.split("|").map((cell) => cell.trim());
}

function isBlockStart(lines: readonly string[], idx: number): boolean {
  const line = lines[idx] ?? "";
  if (!line.trim()) return true;
  if (FENCE_RE.test(line)) return true;
  if (HEADING_RE.test(line)) return true;
  if (HR_RE.test(line)) return true;
  if (/^\s*>\s?/.test(line)) return true;
  if (UL_RE.test(line) || OL_RE.test(line)) return true;
  if (line.includes("|") && idx + 1 < lines.length && TABLE_SEP_RE.test(lines[idx + 1]!)) return true;
  return false;
}

function parseListBlock(
  lines: readonly string[],
  startIdx: number,
  baseIndent: number,
  ordered: boolean,
): { block: Extract<GusMarkdownBlock, { type: "list" }>; nextIdx: number } {
  const items: GusListItem[] = [];
  let startNum = 1;
  let i = startIdx;

  while (i < lines.length) {
    const line = lines[i]!;
    if (!line.trim()) {
      // Peek past blank lines to see if the same list continues
      let peek = i + 1;
      while (peek < lines.length && !lines[peek]!.trim()) peek++;
      if (peek >= lines.length) break;
      const nextLine = lines[peek]!;
      const nextMatch = ordered ? OL_RE.exec(nextLine) : UL_RE.exec(nextLine);
      if (nextMatch && nextMatch[1]!.length === baseIndent) {
        i = peek;
        continue;
      }
      break;
    }

    const match = ordered ? OL_RE.exec(line) : UL_RE.exec(line);
    if (!match) break;

    const indent = match[1]!.length;
    if (indent < baseIndent) break;
    if (indent > baseIndent) {
      // Nested list attached to previous item
      if (items.length === 0) break;
      const subOrdered = OL_RE.test(line);
      const sub = parseListBlock(lines, i, indent, subOrdered);
      const prev = items[items.length - 1]!;
      prev.children = [...(prev.children ?? []), sub.block];
      i = sub.nextIdx;
      continue;
    }

    if (ordered && items.length === 0) {
      startNum = Math.max(1, Number.parseInt(match[2]!, 10) || 1);
    }
    const textLines: string[] = [ordered ? match[3]! : match[2]!];
    const children: GusMarkdownBlock[] = [];
    i++;

    while (i < lines.length) {
      const cont = lines[i]!;
      if (!cont.trim()) break;
      const ulNext = UL_RE.exec(cont);
      const olNext = OL_RE.exec(cont);
      if (ulNext) {
        if (ulNext[1]!.length > baseIndent) {
          const sub = parseListBlock(lines, i, ulNext[1]!.length, false);
          children.push(sub.block);
          i = sub.nextIdx;
          continue;
        }
        break;
      }
      if (olNext) {
        if (olNext[1]!.length > baseIndent) {
          const sub = parseListBlock(lines, i, olNext[1]!.length, true);
          children.push(sub.block);
          i = sub.nextIdx;
          continue;
        }
        break;
      }
      if (FENCE_RE.test(cont) || HEADING_RE.test(cont) || HR_RE.test(cont) || /^\s*>\s?/.test(cont)) {
        break;
      }
      textLines.push(cont.trim());
      i++;
    }

    items.push({
      inlines: parseGusInlines(textLines.join("\n")),
      ...(children.length ? { children } : {}),
    });
  }

  return { block: { type: "list", ordered, start: startNum, items }, nextIdx: i };
}

/** Parse a GUS Markdown response into safe structured blocks. */
export function parseGusMarkdown(input: string): GusMarkdownBlock[] {
  const normalized = input.replace(/\r\n?/g, "\n").trim();
  if (!normalized) return [];

  const lines = normalized.split("\n");
  const blocks: GusMarkdownBlock[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i]!;
    if (!line.trim()) {
      i++;
      continue;
    }

    // Fenced code block
    const fence = FENCE_RE.exec(line);
    if (fence) {
      const language = fence[1] ?? "";
      const codeLines: string[] = [];
      i++;
      while (i < lines.length && !/^\s*```\s*$/.test(lines[i]!)) {
        codeLines.push(lines[i]!);
        i++;
      }
      if (i < lines.length) i++;
      blocks.push({ type: "code", language, content: codeLines.join("\n") });
      continue;
    }

    // Horizontal rule
    if (HR_RE.test(line)) {
      blocks.push({ type: "hr" });
      i++;
      continue;
    }

    // Heading
    const heading = HEADING_RE.exec(line);
    if (heading) {
      const level = Math.min(4, heading[1]!.length) as 1 | 2 | 3 | 4;
      blocks.push({ type: "heading", level, inlines: parseGusInlines(heading[2]!) });
      i++;
      continue;
    }

    // Blockquote
    if (/^\s*>\s?/.test(line)) {
      const quoteLines: string[] = [];
      while (i < lines.length && /^\s*>\s?/.test(lines[i]!)) {
        quoteLines.push(lines[i]!.replace(/^\s*>\s?/, ""));
        i++;
      }
      blocks.push({ type: "blockquote", blocks: parseGusMarkdown(quoteLines.join("\n")) });
      continue;
    }

    // Markdown table
    if (line.includes("|") && i + 1 < lines.length && TABLE_SEP_RE.test(lines[i + 1]!)) {
      const headerCells = splitTableRow(line);
      const headers = headerCells.map((cell) => parseGusInlines(cell));
      const rows: GusInline[][][] = [];
      i += 2;
      while (i < lines.length && lines[i]!.trim() && lines[i]!.includes("|")) {
        const rawRow = splitTableRow(lines[i]!);
        const padded = headerCells.map((_, colIdx) => parseGusInlines(rawRow[colIdx] ?? ""));
        rows.push(padded);
        i++;
      }
      blocks.push({ type: "table", headers, rows });
      continue;
    }

    // Unordered or ordered list
    const ul = UL_RE.exec(line);
    if (ul) {
      const parsed = parseListBlock(lines, i, ul[1]!.length, false);
      blocks.push(parsed.block);
      i = parsed.nextIdx;
      continue;
    }
    const ol = OL_RE.exec(line);
    if (ol) {
      const parsed = parseListBlock(lines, i, ol[1]!.length, true);
      blocks.push(parsed.block);
      i = parsed.nextIdx;
      continue;
    }

    // Paragraph (consecutive plain lines)
    const paraLines: string[] = [line.trim()];
    i++;
    while (i < lines.length && !isBlockStart(lines, i)) {
      paraLines.push(lines[i]!.trim());
      i++;
    }
    blocks.push({ type: "paragraph", inlines: parseGusInlines(paraLines.join("\n")) });
  }

  return blocks;
}

function inlinesToPlainText(inlines: readonly GusInline[]): string {
  return inlines
    .map((node) => {
      switch (node.type) {
        case "text":
        case "code":
          return node.text;
        case "break":
          return "\n";
        case "bold":
        case "italic":
        case "boldItalic":
        case "strike":
        case "link":
          return inlinesToPlainText(node.children);
      }
    })
    .join("");
}

function blocksToPlainText(blocks: readonly GusMarkdownBlock[], indent = ""): string {
  const parts: string[] = [];
  for (const block of blocks) {
    if (block.type === "heading" || block.type === "paragraph") {
      parts.push(inlinesToPlainText(block.inlines));
    } else if (block.type === "list") {
      const lines: string[] = [];
      block.items.forEach((item, idx) => {
        const bullet = block.ordered ? `${block.start + idx}.` : "•";
        const body = inlinesToPlainText(item.inlines).replace(/\n/g, `\n${indent}  `);
        lines.push(`${indent}${bullet} ${body}`);
        if (item.children?.length) {
          lines.push(blocksToPlainText(item.children, `${indent}  `));
        }
      });
      parts.push(lines.join("\n"));
    } else if (block.type === "code") {
      parts.push(block.content);
    } else if (block.type === "blockquote") {
      parts.push(blocksToPlainText(block.blocks, `${indent}  `));
    } else if (block.type === "table") {
      const header = block.headers.map((h) => inlinesToPlainText(h)).join(" · ");
      const rows = block.rows.map((row) => row.map((c) => inlinesToPlainText(c)).join(" · "));
      parts.push([header, ...rows].filter(Boolean).join("\n"));
    }
  }
  return parts.filter(Boolean).join("\n\n");
}

/** Converts GUS Markdown into clean plain text (no raw **, `, or # markers) for mobile & summaries. */
export function stripGusMarkdown(input: string): string {
  const blocks = parseGusMarkdown(input);
  if (blocks.length === 0) return input.trim();
  return blocksToPlainText(blocks);
}
