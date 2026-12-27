import test from "node:test";
import assert from "node:assert/strict";
import { checkEmail, checkPhone, socialKey } from "./claude.js";

const evidence = { text: "write to pressinfo@acme.co.uk or sales@acme.co.uk. call +44 (0)20 7946 0123 or 98765 43210", links: new Set() };

test("keeps only emails that were really on a page", () => {
  assert.equal(checkEmail("Sales@acme.co.uk", evidence), "Sales@acme.co.uk");
  assert.equal(checkEmail("info@acme.co.uk", evidence), "");
  assert.equal(checkEmail("sales@acme.co", evidence), "");
  assert.equal(checkEmail("not found", evidence), "");
});

test("keeps only phone numbers that were really on a page", () => {
  assert.equal(checkPhone("+91 98765 43210", evidence), "919876543210");
  assert.equal(checkPhone("442079460123", evidence), "442079460123");
  assert.equal(checkPhone("919999999999", evidence), "");
  assert.equal(checkPhone("", evidence), "");
});

test("recognises the same social profile in different forms", () => {
  assert.equal(socialKey("https://uk.linkedin.com/in/Jane-Doe/?trk=x", "person_linkedin"), socialKey("https://www.linkedin.com/in/jane-doe", "person_linkedin"));
  assert.equal(socialKey("https://www.linkedin.com/company/acme", "person_linkedin"), "");
  assert.equal(socialKey("https://www.facebook.com/sharer/sharer.php?u=x", "company_facebook"), "");
  assert.equal(socialKey("https://www.facebook.com/profile.php?id=123", "company_facebook"), "facebook.com/123");
  assert.equal(socialKey("https://evil.com/linkedin.com/in/jane", "person_linkedin"), "");
});
