import test from "node:test";
import assert from "node:assert/strict";
import { limiter, LIMITS, LimitError, today } from "./limits.js";

const fresh = () => { const usage = { day: "", leads: 0, searches: 0, visitors: {} }; return { usage, l: limiter(usage, async () => {}) }; };

test("caps one visitor at the per-visitor allowance", async () => {
  const { l } = fresh();
  await l.charge("a", 10, { isSearch: true });
  assert.equal(l.leadsLeft("a"), 0);
  await assert.rejects(l.charge("a", 1), LimitError);
});

test("caps the whole site at 15 leads a day", async () => {
  const { usage, l } = fresh();
  assert.equal(LIMITS.siteLeads, 15);
  await l.charge("a", 10, { isSearch: true });
  assert.equal(l.leadsLeft("b"), 5);
  await assert.rejects(l.charge("b", 10, { isSearch: true }), /only 5 more contacts today, for everyone/);
  await l.charge("b", 5, { isSearch: true });
  await assert.rejects(l.charge("c", 1), /found as many contacts as it can for today/);
  assert.equal(usage.leads, 15);
});

test("gives back leads a search did not find, on the same day only", async () => {
  const { usage, l } = fresh();
  const day = await l.charge("a", 10, { isSearch: true });
  await l.refund("a", 6, day);
  assert.equal(usage.leads, 4);
  await l.refund("a", 4, "2000-01-01");
  assert.equal(usage.leads, 4);
});

test("starts again each day", async () => {
  const { usage, l } = fresh();
  Object.assign(usage, { day: "2000-01-01", leads: 15, searches: 15, visitors: { a: { leads: 10, searches: 4 } } });
  assert.equal(l.leadsLeft("a"), 10);
  assert.equal(usage.day, today());
});

test("limits searches per visitor", async () => {
  const { l } = fresh();
  for (let i = 0; i < LIMITS.visitorSearches; i++) await l.charge("a", 1, { isSearch: true });
  await assert.rejects(l.charge("a", 1, { isSearch: true }), /searches for today/);
});
