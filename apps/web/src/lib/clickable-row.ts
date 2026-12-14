import * as React from "react";

const INTERACTIVE_ROW_CHILD_SELECTOR =
  "a, button, input, select, textarea, label, summary, [role='button'], [role='link'], [role='checkbox'], [role='switch'], [role='menuitem'], [contenteditable='true']";

/** True when an event started inside an interactive control nested within a clickable row. */
export function isNestedInteractiveTarget(target: EventTarget | null, currentTarget: EventTarget | null): boolean {
  if (!target || typeof (target as { closest?: unknown }).closest !== "function") {
    return false;
  }
  const match = (target as Element).closest(INTERACTIVE_ROW_CHILD_SELECTOR);
  return match !== null && match !== currentTarget;
}

/** Row props that make a table row open something on click or Enter/Space. */
export function clickableRow(onOpen: () => void, label?: string) {
  return {
    role: "link" as const,
    ...(label ? { "aria-label": label } : {}),
    className: "cursor-pointer",
    tabIndex: 0,
    onClick: (event: React.MouseEvent) => {
      if (event.defaultPrevented || isNestedInteractiveTarget(event.target, event.currentTarget)) {
        return;
      }
      if (typeof window !== "undefined" && window.getSelection()?.toString()) {
        return;
      }
      onOpen();
    },
    onKeyDown: (event: React.KeyboardEvent) => {
      if (event.defaultPrevented || event.target !== event.currentTarget) {
        return;
      }
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        onOpen();
      }
    },
  };
}
