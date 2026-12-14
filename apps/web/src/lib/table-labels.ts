import * as React from "react";

export type TableElementMatch = {
  headerType?: unknown;
  rowType?: unknown;
  headType?: unknown;
  cellType?: unknown;
};

/** Flatten nested arrays and React fragments into direct elements. */
function flattenElements(children: React.ReactNode): React.ReactElement<Record<string, unknown>>[] {
  const out: React.ReactElement<Record<string, unknown>>[] = [];
  const walk = (node: React.ReactNode) => {
    React.Children.forEach(node, (child) => {
      if (!React.isValidElement(child)) return;
      if (child.type === React.Fragment) {
        walk((child.props as { children?: React.ReactNode }).children);
      } else {
        out.push(child as React.ReactElement<Record<string, unknown>>);
      }
    });
  };
  walk(children);
  return out;
}

/** Extract visible text from a React node (skipping aria-hidden decorative icons). */
export function extractHeaderText(node: React.ReactNode): string {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (!node || typeof node === "boolean") return "";
  if (Array.isArray(node)) return node.map(extractHeaderText).join("");
  if (React.isValidElement(node)) {
    const props = node.props as Record<string, unknown>;
    if (props["aria-hidden"] === true || props["aria-hidden"] === "true") return "";
    return extractHeaderText(props.children as React.ReactNode);
  }
  return "";
}

/**
 * Derive stacked mobile column labels from the last header row in `<TableHeader>`
 * declaratively during render, avoiding runtime DOM `MutationObserver` scans.
 */
export function extractTableHeaderLabels(
  children: React.ReactNode,
  match: TableElementMatch = {},
): string[] {
  const sections = flattenElements(children);
  const header = sections.find(
    (el) => el.type === "thead" || (match.headerType !== undefined && el.type === match.headerType),
  );
  if (!header) return [];
  const rows = flattenElements(header.props.children as React.ReactNode).filter(
    (el) => el.type === "tr" || (match.rowType !== undefined && el.type === match.rowType),
  );
  const headRow = rows[rows.length - 1];
  if (!headRow) return [];
  const labels: string[] = [];
  for (const cell of flattenElements(headRow.props.children as React.ReactNode)) {
    if (cell.type !== "th" && (match.headType === undefined || cell.type !== match.headType)) continue;
    const explicit = cell.props["data-label"];
    const text = (
      typeof explicit === "string" ? explicit : extractHeaderText(cell.props.children as React.ReactNode)
    ).trim();
    const colSpan = typeof cell.props.colSpan === "number" && cell.props.colSpan > 1 ? cell.props.colSpan : 1;
    for (let span = 0; span < colSpan; span += 1) {
      labels.push(span === 0 ? text : "");
    }
  }
  return labels;
}

/** Propagate column labels into `data-label` on body/footer cells during React render. */
export function labelTableRowChildren(
  children: React.ReactNode,
  labels: readonly string[],
  columnRef: { current: number },
  cellType?: unknown,
): React.ReactNode {
  return React.Children.map(children, (child) => {
    if (!React.isValidElement(child)) return child;
    if (child.type === React.Fragment) {
      const props = child.props as { children?: React.ReactNode };
      return React.cloneElement(child, undefined, labelTableRowChildren(props.children, labels, columnRef, cellType));
    }
    if (child.type !== "td" && (cellType === undefined || child.type !== cellType)) return child;
    const props = child.props as Record<string, unknown>;
    const colSpan = typeof props.colSpan === "number" && props.colSpan > 1 ? props.colSpan : 1;
    const column = columnRef.current;
    columnRef.current += colSpan;
    if (props["data-label-fixed"] !== undefined || props["data-label"] !== undefined || colSpan > 1) {
      return child;
    }
    const label = labels[column] ?? "";
    if (!label) return child;
    return React.cloneElement(child as React.ReactElement<Record<string, unknown>>, { "data-label": label });
  });
}
