import assert from "node:assert/strict";
import test from "node:test";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { extractHeaderText, extractTableHeaderLabels, labelTableRowChildren } from "./table-labels.ts";

test("extractHeaderText collects text and skips aria-hidden decorative icons", () => {
  const node = React.createElement(
    React.Fragment,
    null,
    React.createElement("span", { "aria-hidden": true }, "ICON"),
    "Asset tag",
    React.createElement("span", null, " #"),
  );
  assert.equal(extractHeaderText(node), "Asset tag #");
});

test("extractTableHeaderLabels handles colSpan, fragments, explicit data-label, and multiple header rows", () => {
  const tableChildren = [
    React.createElement(
      "thead",
      { key: "h" },
      React.createElement("tr", { key: "r0" }, React.createElement("th", { colSpan: 4 }, "Ignored group row")),
      React.createElement(
        "tr",
        { key: "r1" },
        React.createElement("th", { key: "1" }, "Tag"),
        React.createElement(
          React.Fragment,
          { key: "frag" },
          React.createElement("th", { key: "2", "data-label": "Owner" }, "Assigned to"),
          React.createElement("th", { key: "3", colSpan: 2 }, "Metrics"),
        ),
        React.createElement("th", { key: "4" }),
      ),
    ),
  ];

  assert.deepEqual(extractTableHeaderLabels(tableChildren), ["Tag", "Owner", "Metrics", "", ""]);
});

test("labelTableRowChildren sets data-label on body cells during SSR without MutationObserver", () => {
  const labels = ["Tag", "Name", ""];
  const rowChildren = [
    React.createElement("td", { key: "1" }, "LAP-100"),
    React.createElement("td", { key: "2" }, "MacBook Pro"),
    React.createElement("td", { key: "3" }, "Open"),
  ];
  const html = renderToStaticMarkup(
    React.createElement(
      "table",
      null,
      React.createElement("tbody", null, React.createElement("tr", null, labelTableRowChildren(rowChildren, labels, { current: 0 }))),
    ),
  );
  assert.match(html, /<td data-label="Tag">LAP-100<\/td>/);
  assert.match(html, /<td data-label="Name">MacBook Pro<\/td>/);
  assert.match(html, /<td>Open<\/td>/);

  // colSpan > 1 cells (empty states) and explicit data-label-fixed cells are never overwritten.
  const emptyRow = [React.createElement("td", { key: "e", colSpan: 3 }, "No assets")];
  const emptyHtml = renderToStaticMarkup(
    React.createElement(
      "table",
      null,
      React.createElement("tbody", null, React.createElement("tr", null, labelTableRowChildren(emptyRow, labels, { current: 0 }))),
    ),
  );
  assert.doesNotMatch(emptyHtml, /data-label=/);
});
