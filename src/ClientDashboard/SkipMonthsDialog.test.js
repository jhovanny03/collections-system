import React from "react";
import { render, screen, fireEvent, waitFor, within } from "@testing-library/react";
import SkipMonthsDialog from "./SkipMonthsDialog";

jest.mock("../firebase", () => ({ __esModule: true, default: {} }));
jest.mock("../auth/actor", () => ({ getActor: () => ({ name: "Ana Billing", uid: "u1" }) }));
const mockUpdate = jest.fn(() => Promise.resolve());
jest.mock("firebase/firestore", () => ({
  doc: (_db, col, id) => `${col}/${id}`,
  updateDoc: (...a) => mockUpdate(...a),
  arrayUnion: (...items) => ({ arrayUnion: items }),
  serverTimestamp: () => "TS",
}));

// Plan from Jan 2025 ($500/month, $6,000): before the old Dec 2025 limit.
const client = {
  id: "c1",
  status: "active",
  invoiceTotal: 7000,
  initialPaymentAmount: 1000,
  initialPaymentDate: "2024-12-01",
  firstInstallmentDate: "2025-01-15",
  installmentSchedule: [{ amount: 500, start: "2025-01-01", end: "2045-01-01" }],
  payments: ["2025-01-15", "2025-02-15", "2025-03-15"].map((date) => ({ date, amount: 500 })),
  skipMonths: ["2025-06"],
  skipNotes: { "2025-06": { reason: "Hardship", note: "", by: "Luis", at: "2025-06-01T00:00:00Z" } },
  skipHistory: [{ action: "skip", months: ["2025-06"], reason: "Hardship", note: "", by: "Luis", at: "2025-06-01T00:00:00Z" }],
};

beforeEach(() => mockUpdate.mockClear());

test("shows 2025 months, previews the effect and saves who/why", async () => {
  const onSaved = jest.fn();
  render(<SkipMonthsDialog open client={client} onClose={() => {}} onSaved={onSaved} />);
  expect(screen.getByText("2025")).toBeInTheDocument();
  expect(screen.getByText(/Luis skipped June 2025 · Hardship/)).toBeInTheDocument();

  // April 2025 is missed; skip it.
  // eslint-disable-next-line testing-library/no-node-access -- the month tile is a role=button Box; its label is the text inside
  const april = screen.getAllByText("Apr")[0].closest("[role=button]");
  expect(within(april).getByText("Missed")).toBeInTheDocument();
  fireEvent.click(april);
  expect(within(april).getByText("Skip (new)")).toBeInTheDocument();
  expect(screen.getByText("Skipping 1 month")).toBeInTheDocument();
  expect(screen.getByText("Plan ends")).toBeInTheDocument();

  // A reason is required.
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  expect(await screen.findByText(/Choose a reason/)).toBeInTheDocument();
  expect(mockUpdate).not.toHaveBeenCalled();

  fireEvent.mouseDown(screen.getByLabelText(/Reason/));
  fireEvent.click(await screen.findByRole("option", { name: "Attorney approved" }));
  // A note is required too.
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  expect(await screen.findByText(/Write a note/)).toBeInTheDocument();
  expect(mockUpdate).not.toHaveBeenCalled();
  fireEvent.change(screen.getByLabelText(/Note/), { target: { value: "approved on the call" } });
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(mockUpdate).toHaveBeenCalled());
  const [, data] = mockUpdate.mock.calls[0];
  expect(data.skipMonths).toEqual(["2025-04", "2025-06"]);
  expect(data.skipNotes["2025-06"].by).toBe("Luis");
  expect(data.skipNotes["2025-04"]).toMatchObject({ reason: "Attorney approved", note: "approved on the call", by: "Ana Billing" });
  expect(data.skipHistory.arrayUnion[0]).toMatchObject({ action: "skip", months: ["2025-04"], by: "Ana Billing" });
  expect(onSaved).toHaveBeenCalledWith(expect.objectContaining({ skipMonths: ["2025-04", "2025-06"] }));
}, 30000);

test("a new client snapshot keeps what is being typed; changed saved months reset it", async () => {
  const noop = () => {};
  const { rerender } = render(<SkipMonthsDialog open client={client} onClose={noop} onSaved={noop} />);
  // eslint-disable-next-line testing-library/no-node-access -- the month tile is a role=button Box; its label is the text inside
  const april = () => screen.getAllByText("Apr")[0].closest("[role=button]");
  fireEvent.click(april());
  fireEvent.change(screen.getByLabelText(/Note/), { target: { value: "half typed" } });
  expect(within(april()).getByText("Skip (new)")).toBeInTheDocument();

  // Same saved months, new object (a sync or a teammate's note): nothing is reset.
  rerender(<SkipMonthsDialog open client={{ ...client, communicationLogs: [{ message: "hi" }] }} onClose={noop} onSaved={noop} />);
  expect(within(april()).getByText("Skip (new)")).toBeInTheDocument();
  expect(screen.getByLabelText(/Note/)).toHaveValue("half typed");

  // The saved months really changed: back to what is saved.
  rerender(<SkipMonthsDialog open client={{ ...client, skipMonths: ["2025-06", "2025-07"] }} onClose={noop} onSaved={noop} />);
  await waitFor(() => expect(within(april()).queryByText("Skip (new)")).not.toBeInTheDocument());
  expect(screen.queryByLabelText(/Note/)).not.toBeInTheDocument();
}, 30000);
