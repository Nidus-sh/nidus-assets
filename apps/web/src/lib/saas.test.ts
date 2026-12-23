import { filterSaasApps } from "@itam/shared";
import assert from "node:assert/strict";
import test from "node:test";

test("SaaS filters distinguish grants, successful sign-ins and review decisions", () => {
  const base = {
    name: "Editor",
    appId: "one",
    users: 0,
    grants: 1,
    scopes: ["Sites.Read.All"],
    licenseName: null,
    unapproved: false,
  };
  const apps = [
    base,
    { ...base, appId: "two", users: 5, grants: 0, licenseName: "Creative suite", scopes: [] },
    { ...base, appId: "three", unapproved: true, publisher: "Other" },
  ];
  const ids = (filter: string, search = "") => filterSaasApps(apps, filter, search).map((app) => app.appId);
  assert.deepEqual(ids("active"), ["two"]);
  assert.deepEqual(ids("grants"), ["one", "three"]);
  assert.deepEqual(ids("new", "sites.read"), ["one"]);
  assert.deepEqual(ids("unapproved", "OTHER"), ["three"]);
  assert.deepEqual(ids("linked", "suite"), ["two"]);
});
