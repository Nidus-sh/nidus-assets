"use client"

import * as React from "react"
import { cn } from "~/lib/utils"

const EMPTY_LABELS: readonly string[] = []

const TableLabelsContext = React.createContext<readonly string[]>(EMPTY_LABELS)
const TableDataSectionContext = React.createContext(false)

/** Flatten nested arrays and React fragments into direct elements. */
function flattenElements(children: React.ReactNode): React.ReactElement<Record<string, unknown>>[] {
  const out: React.ReactElement<Record<string, unknown>>[] = []
  const walk = (node: React.ReactNode) => {
    React.Children.forEach(node, (child) => {
      if (!React.isValidElement(child)) return
      if (child.type === React.Fragment) {
        walk((child.props as { children?: React.ReactNode }).children)
      } else {
        out.push(child as React.ReactElement<Record<string, unknown>>)
      }
    })
  }
  walk(children)
  return out
}

/** Extract visible text from a React node (skipping aria-hidden decorative icons). */
export function extractHeaderText(node: React.ReactNode): string {
  if (typeof node === "string" || typeof node === "number") return String(node)
  if (!node || typeof node === "boolean") return ""
  if (Array.isArray(node)) return node.map(extractHeaderText).join("")
  if (React.isValidElement(node)) {
    const props = node.props as Record<string, unknown>
    if (props["aria-hidden"] === true || props["aria-hidden"] === "true") return ""
    return extractHeaderText(props.children as React.ReactNode)
  }
  return ""
}

/**
 * Derive stacked mobile column labels from the last header row in `<TableHeader>`
 * declaratively during render, avoiding runtime DOM `MutationObserver` scans.
 */
export function extractTableHeaderLabels(children: React.ReactNode): string[] {
  const sections = flattenElements(children)
  const header = sections.find((el) => el.type === TableHeader || el.type === "thead")
  if (!header) return []
  const rows = flattenElements(header.props.children as React.ReactNode).filter(
    (el) => el.type === TableRow || el.type === "tr",
  )
  const headRow = rows[rows.length - 1]
  if (!headRow) return []
  const labels: string[] = []
  for (const cell of flattenElements(headRow.props.children as React.ReactNode)) {
    if (cell.type !== TableHead && cell.type !== "th") continue
    const explicit = cell.props["data-label"]
    const text = (typeof explicit === "string" ? explicit : extractHeaderText(cell.props.children as React.ReactNode)).trim()
    const colSpan = typeof cell.props.colSpan === "number" && cell.props.colSpan > 1 ? cell.props.colSpan : 1
    for (let span = 0; span < colSpan; span += 1) {
      labels.push(span === 0 ? text : "")
    }
  }
  return labels
}

function labelRowChildren(
  children: React.ReactNode,
  labels: readonly string[],
  columnRef: { current: number },
): React.ReactNode {
  return React.Children.map(children, (child) => {
    if (!React.isValidElement(child)) return child
    if (child.type === React.Fragment) {
      const props = child.props as { children?: React.ReactNode }
      return React.cloneElement(child, undefined, labelRowChildren(props.children, labels, columnRef))
    }
    if (child.type !== TableCell && child.type !== "td") return child
    const props = child.props as Record<string, unknown>
    const colSpan = typeof props.colSpan === "number" && props.colSpan > 1 ? props.colSpan : 1
    const column = columnRef.current
    columnRef.current += colSpan
    if (props["data-label-fixed"] !== undefined || props["data-label"] !== undefined || colSpan > 1) {
      return child
    }
    const label = labels[column] ?? ""
    if (!label) return child
    return React.cloneElement(child as React.ReactElement<Record<string, unknown>>, { "data-label": label })
  })
}

function Table({
  className,
  stack = true,
  children,
  ...props
}: React.ComponentProps<"table"> & {
  /** Below `md`, show each row as a card of label/value lines instead of a scrolling table. */
  stack?: boolean
}) {
  const labels = React.useMemo(
    () => (stack ? extractTableHeaderLabels(children) : EMPTY_LABELS),
    [stack, children],
  )
  return (
    <TableLabelsContext.Provider value={labels}>
      <div
        data-slot="table-container"
        className={cn("relative w-full overflow-x-auto", stack && "max-md:overflow-x-visible")}
      >
        <table
          data-slot="table"
          data-stack={stack ? "" : undefined}
          className={cn("w-full caption-bottom text-sm", className)}
          {...props}
        >
          {children}
        </table>
      </div>
    </TableLabelsContext.Provider>
  )
}

function TableHeader({ className, ...props }: React.ComponentProps<"thead">) {
  return (
    <TableDataSectionContext.Provider value={false}>
      <thead
        data-slot="table-header"
        className={cn("[&_tr]:border-b", className)}
        {...props}
      />
    </TableDataSectionContext.Provider>
  )
}

function TableBody({ className, ...props }: React.ComponentProps<"tbody">) {
  return (
    <TableDataSectionContext.Provider value={true}>
      <tbody
        data-slot="table-body"
        className={cn("[&_tr:last-child]:border-0", className)}
        {...props}
      />
    </TableDataSectionContext.Provider>
  )
}

function TableFooter({ className, ...props }: React.ComponentProps<"tfoot">) {
  return (
    <TableDataSectionContext.Provider value={true}>
      <tfoot
        data-slot="table-footer"
        className={cn(
          "border-t bg-muted/50 font-medium [&>tr]:last:border-b-0",
          className
        )}
        {...props}
      />
    </TableDataSectionContext.Provider>
  )
}

function TableRow({ className, children, ...props }: React.ComponentProps<"tr">) {
  const inDataSection = React.useContext(TableDataSectionContext)
  const labels = React.useContext(TableLabelsContext)
  const renderedChildren =
    inDataSection && labels.length > 0
      ? labelRowChildren(children, labels, { current: 0 })
      : children
  return (
    <tr
      data-slot="table-row"
      className={cn(
        "border-b transition-colors hover:bg-muted/50 has-aria-expanded:bg-muted/50 data-[state=selected]:bg-muted",
        className
      )}
      {...props}
    >
      {renderedChildren}
    </tr>
  )
}

function TableHead({ className, ...props }: React.ComponentProps<"th">) {
  return (
    <th
      data-slot="table-head"
      className={cn(
        "h-10 px-2 text-left align-middle font-medium whitespace-nowrap text-foreground [&:has([role=checkbox])]:pr-0 [&>[role=checkbox]]:translate-y-[2px]",
        className
      )}
      {...props}
    />
  )
}

function TableCell({ className, ...props }: React.ComponentProps<"td">) {
  return (
    <td
      data-slot="table-cell"
      className={cn(
        "p-2 align-middle whitespace-nowrap [&:has([role=checkbox])]:pr-0 [&>[role=checkbox]]:translate-y-[2px]",
        className
      )}
      {...props}
    />
  )
}

function TableCaption({
  className,
  ...props
}: React.ComponentProps<"caption">) {
  return (
    <caption
      data-slot="table-caption"
      className={cn("mt-4 text-sm text-muted-foreground", className)}
      {...props}
    />
  )
}

export {
  Table,
  TableHeader,
  TableBody,
  TableFooter,
  TableHead,
  TableRow,
  TableCell,
  TableCaption,
}
