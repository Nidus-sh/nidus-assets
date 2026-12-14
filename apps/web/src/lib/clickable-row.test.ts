import assert from "node:assert/strict";
import test from "node:test";
import { clickableRow, isNestedInteractiveTarget } from "./clickable-row.ts";

test("clickableRow sets link role, keyboard focus, and triggers on plain row clicks", () => {
  let opened = 0;
  const props = clickableRow(() => {
    opened += 1;
  }, "Open LAP-100");

  assert.equal(props.role, "link");
  assert.equal(props["aria-label"], "Open LAP-100");
  assert.equal(props.tabIndex, 0);

  const row = { closest: () => null };
  props.onClick({ defaultPrevented: false, target: row, currentTarget: row } as never);
  assert.equal(opened, 1);

  let prevented = false;
  props.onKeyDown({
    key: "Enter",
    defaultPrevented: false,
    target: row,
    currentTarget: row,
    preventDefault: () => {
      prevented = true;
    },
  } as never);
  assert.equal(opened, 2);
  assert.equal(prevented, true);
});

test("clickableRow ignores clicks and key presses on nested buttons, links, or inputs", () => {
  let opened = 0;
  const props = clickableRow(() => {
    opened += 1;
  });
  const row = { closest: () => null };
  const nestedButton = { closest: () => ({ tagName: "BUTTON" }) };

  assert.equal(isNestedInteractiveTarget(nestedButton as never, row as never), true);
  assert.equal(isNestedInteractiveTarget(row as never, row as never), false);

  props.onClick({ defaultPrevented: false, target: nestedButton, currentTarget: row } as never);
  props.onKeyDown({
    key: " ",
    defaultPrevented: false,
    target: nestedButton,
    currentTarget: row,
    preventDefault: () => undefined,
  } as never);
  assert.equal(opened, 0);
});
