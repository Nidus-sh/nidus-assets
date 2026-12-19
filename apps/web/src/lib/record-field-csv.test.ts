import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { toCsv } from "@itam/shared";
import { displayFieldValue, parseFieldUpdates, type RecordFieldSpec } from "./record-field-csv.ts";

const fields: RecordFieldSpec[] = [
  { key: "cost_center", label: "Cost center", fieldType: "text", required: true, allowedValues: [], defaultJson: null, isArchived: false },
  { key: "seats", label: "Seats", fieldType: "number", required: false, allowedValues: [], defaultJson: null, isArchived: false },
  { key: "critical", label: "Critical", fieldType: "boolean", required: false, allowedValues: [], defaultJson: null, isArchived: false },
];

describe("record-field-csv", () => {
  test("displayFieldValue renders booleans as Yes/No and blanks as em-dash", () => {
    assert.equal(displayFieldValue("boolean", "true"), "Yes");
    assert.equal(displayFieldValue("boolean", "false"), "No");
    assert.equal(displayFieldValue("text", ""), "—");
    assert.equal(displayFieldValue("text", undefined), "—");
    assert.equal(displayFieldValue("number", "42"), "42");
  });

  test("parseFieldUpdates accepts Excel uppercase booleans, yes/no, blank lines, and formula-escaped text", () => {
    const exported = toCsv(
      ["id", "name", "cost_center", "seats", "critical"],
      [
        ["id1", "Alpha", "=CC-1", "10", "true"],
        ["id2", "Beta", "CC-2", "", "false"],
      ],
    );
    const edited = `${exported.replace(",true", ",TRUE").replace(",false", ",no")}\r\n,,,,\r\n`;
    const updates = parseFieldUpdates(edited, fields);
    assert.deepEqual(updates, [
      {
        id: "id1",
        values: [
          { key: "cost_center", valueJson: '"=CC-1"' },
          { key: "seats", valueJson: "10" },
          { key: "critical", valueJson: "true" },
        ],
      },
      {
        id: "id2",
        values: [
          { key: "cost_center", valueJson: '"CC-2"' },
          { key: "critical", valueJson: "false" },
        ],
      },
    ]);
  });

  test("parseFieldUpdates strips formula apostrophe before fullwidth and tab/cr characters", () => {
    const csv = "id,name,cost_center,seats,critical\r\nid1,Alpha,'＝SUM(A1),,yes\r\n";
    const updates = parseFieldUpdates(csv, fields);
    assert.deepEqual(updates[0]?.values[0], { key: "cost_center", valueJson: '"＝SUM(A1)"' });
    assert.deepEqual(updates[0]?.values[1], { key: "critical", valueJson: "true" });
  });

  test("parseFieldUpdates rejects invalid boolean, number, missing required, or wrong headers", () => {
    assert.throws(() => parseFieldUpdates("id,name,wrong\r\nid1,A,x\r\n", fields), /headers/i);
    assert.throws(() => parseFieldUpdates("id,name,cost_center,seats,critical\r\nid1,A,CC,10,maybe\r\n", fields), /true\/false/i);
    assert.throws(() => parseFieldUpdates("id,name,cost_center,seats,critical\r\nid1,A,CC,abc,\r\n", fields), /number/i);
    assert.throws(() => parseFieldUpdates("id,name,cost_center,seats,critical\r\nid1,A,,10,\r\n", fields), /Cost center/i);
  });
});
