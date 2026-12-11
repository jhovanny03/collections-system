// Run: node --test functions/linkIssues.test.js
const test = require("node:test");
const assert = require("node:assert/strict");
const { linkHint, normTitle } = require("./linkIssues");

test("linkHint: reads which case a non-case MyCase link points at", () => {
  assert.deepEqual(linkHint("https://law-firm-of-moumita-rahman-pllc.mycase.com/contacts/clients/61675688"), { contactId: "61675688" });
  assert.deepEqual(linkHint("https://law-firm-of-moumita-rahman-pllc.mycase.com/bills/36907902#:~:text=A%20(03"), { invoiceId: "36907902" });
  assert.deepEqual(linkHint("https://law-firm-of-moumita-rahman-pllc.mycase.com/payment_plans?court_case_id=45403519&x=1"), { caseId: "45403519" });
  assert.deepEqual(linkHint("A (02-25) VIRK, NAGENDER SINGH (T-VISA IN REMOVAL +1 DERIVATIVE)"), {});
  assert.deepEqual(linkHint("https://rahman-law-firm.monday.com/boards/123/views/456"), {});
  assert.deepEqual(linkHint(""), {});
});

test("normTitle: ignores the A/F status letter, the hold note, punctuation and case", () => {
  const app = "A (02-25) VIRK, NAGENDER SINGH (T-VISA IN REMOVAL +1 DERIVATIVE) Sacramento (SAC)";
  const mycase = "F (02-25) VIRK, NAGENDER SINGH (T-VISA IN REMOVAL +1 DERIVATIVE) Sacramento (SAC)";
  assert.equal(normTitle(app), normTitle(mycase));
  assert.equal(normTitle(app), "02 25 VIRK NAGENDER SINGH T VISA IN REMOVAL 1 DERIVATIVE SACRAMENTO SAC");
  assert.equal(normTitle("A (03-25) VENTURA, MARISOL (SPOUSE I-360) Queens - (HOLD - Outstanding payments)"),
    normTitle("A (03-25) VENTURA, MARISOL (SPOUSE I-360) Queens"));
  assert.equal(normTitle("A(11-26) DOE, JANE (U-VISA)"), normTitle("F (11-26) doe, jane (u-visa)"));
  assert.equal(normTitle("  a (11-26) DOE"), "11 26 DOE");
  // Only a single leading letter before "(" is dropped; a name is kept.
  assert.equal(normTitle("AB (11-26) DOE"), "AB 11 26 DOE");
  assert.equal(normTitle(""), "");
  assert.equal(normTitle(null), "");
});
