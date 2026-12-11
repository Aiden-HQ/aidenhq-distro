// The library page's schedule text and board links (web/library.mjs).
import { test } from "bun:test";
import assert from "node:assert/strict";
import { boardPath, cronText, readModule } from "./library.mjs";

test("cron schedules read as words; a form not spelled out is left off, never shown raw", () => {
  assert.equal(cronText("0 7 * * 1-5"), "Weekdays at 7:00");
  assert.equal(cronText("45 8 * * 1-5"), "Weekdays at 8:45");
  assert.equal(cronText("0 9,16 * * 1-5"), "Weekdays at 9:00 and 16:00");
  assert.equal(cronText("0 8-16/2 * * 1-5"), "Weekdays every 2 hours from 8:00 to 16:00");
  assert.equal(cronText("0 10 * * 1,4"), "Mondays and Thursdays at 10:00");
  assert.equal(cronText("0 10 * * *"), "Every day at 10:00");
  assert.equal(cronText("0 * * * *"), "Every hour, every day");
  for (const c of ["*/5 * * * *", "0 8 1 * *", "0 8 * * 1-3", "nonsense"]) assert.equal(cronText(c), "");
});

test("an official module opens its own page on the core board; a listed entry opens the Library install", () => {
  assert.equal(boardPath({ name: "pr-digest", tier: "official", marketplace: "aidenhq" }), "agents/modules/pr-digest");
  assert.equal(boardPath({ name: "acme-recipe", tier: "community", marketplace: "library" }), "agents/library?entry=acme-recipe@library");
});

test("a core manifest's needs read in flow or block style", () => {
  assert.deepEqual(readModule("name: a\nneeds: [google, meetings?]\n").needs, ["google", "meetings?"]);
  assert.deepEqual(readModule("name: a\nneeds:\n  - google\n  - meetings?\nuses:\n").needs, ["google", "meetings?"]);
});
