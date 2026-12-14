"use client"

import * as React from "react"
import { extractTableHeaderLabels, labelTableRowChildren } from "~/lib/table-labels"
import { cn } from "~/lib/utils"

const EMPTY_LABELS: readonly string[] = []

const TableLabelsContext = React.createContext<readonly string[]>(EMPTY_LABELS)
const TableDataSectionContext = React.createContext(false)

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
    () =>
      stack
        ? extractTableHeaderLabels(children, {
            headerType: TableHeader,
            rowType: TableRow,
            headType: TableHead,
          })
        : EMPTY_LABELS,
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
      ? labelTableRowChildren(children, labels, { current: 0 }, TableCell)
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
