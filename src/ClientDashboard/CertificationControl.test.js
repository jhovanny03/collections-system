import { certificationReceivedUpdates, isUVisa } from "./CertificationControl";
import { clientPosition } from "../billing/ledger";

test("certification received: the plan starts on the chosen month, and installments come due from there", () => {
  const client = {
    status: "active", source: "mycase", caseType: "U VISA", invoiceTotal: 6000, initialPaymentAmount: 1500, initialPaymentDate: "2026-01-03",
    firstInstallmentDate: "2026-02-15", waitingCertification: { since: "2026-01-10", by: "Arleen" },
    plans: [{ invoiceId: "20", invoiceNumber: "20", total: 4500, monthlyAmount: 500, startDate: "2026-02-15" }],
    payments: [{ amount: 1500, date: "2026-01-03", kind: "initial" }],
  };
  const u = certificationReceivedUpdates(client, "2026-05", "Arleen", "2026-04-20T15:00:00Z");
  expect(u.waitingCertification).toBeNull();
  expect(u.firstInstallmentDate).toBe("2026-05-15");
  expect(u.certification).toMatchObject({ since: "2026-01-10", receivedAt: "2026-04-20", firstDue: "2026-05-15" });
  expect(u.plans[0].startDate).toBe("2026-05-15");
  const after = clientPosition({ ...client, ...u }, new Date(2026, 6, 20));
  expect(after.monthsBehind).toBe(3); // May, June, July
  expect(isUVisa({ caseType: "U VISA" })).toBe(true);
  expect(isUVisa({ caseType: "T VISA" })).toBe(false);
});
