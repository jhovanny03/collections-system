import React from "react";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import LinkProblems, { COMBINE_TEXT } from "./LinkProblems";

jest.mock("../firebase", () => ({ __esModule: true, default: {}, app: {} }));
jest.mock("../tasks/Assign", () => ({ AssignBar: () => null, AssignCheck: () => null, AssigneeChip: () => null }));
let mockIssues = [];
jest.mock("firebase/firestore", () => ({
  collection: () => "col",
  onSnapshot: (_q, next) => { next({ docs: mockIssues.map((i) => ({ id: i.id, data: () => i })) }); return () => {}; },
}));
const mockCall = jest.fn(() => Promise.resolve({ data: {} }));
const mockNames = [];
jest.mock("firebase/functions", () => ({
  getFunctions: () => ({}),
  httpsCallable: (_f, name) => (payload) => { mockNames.push(name); return mockCall(payload); },
}));
let mockAdmin = true;
jest.mock("../auth/useAuth", () => ({ useAuth: () => ({ canManageUsers: () => mockAdmin }) }));

const cand = (over = {}) => ({
  caseId: "38161155", name: "F (03-25) EVANS, LILIETHA", status: "open", clientNames: ["Lilietha Evans"], practiceArea: "U Visa",
  reason: "The link is this client's MyCase contact page; it is their only case.", invoiceTotal: 6000, invoicePaid: 1500, ...over,
});
const issue = (over = {}) => ({
  id: "unlinked_keep", type: "unlinked", clientId: "keep", clientName: "LILIETHA EVANS", caseTitle: "A (03-25) EVANS, LILIETHA",
  invoiceTotal: 6000, paid: 500, payments: 2, ...over,
});
const show = () => render(<MemoryRouter><LinkProblems /></MemoryRouter>);

beforeEach(() => { mockCall.mockClear(); mockNames.length = 0; mockAdmin = true; });

test("a case that already has a MyCase record: Link is replaced by Combine (admins), with a confirm", async () => {
  mockIssues = [issue({ candidates: [cand({ existingClientId: "dup", existingClientName: "LILIETHA EVANS", existingClientSource: "mycase" })] })];
  show();
  expect(screen.queryByRole("button", { name: "Link these" })).not.toBeInTheDocument();
  expect(screen.getByText(/would be refused/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Combine with the MyCase record" }));
  expect(screen.getByText(COMBINE_TEXT)).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Combine" }));
  await waitFor(() => expect(mockCall).toHaveBeenCalledWith({ keepId: "keep", dupId: "dup" }));
  expect(mockNames).toEqual(["combineDuplicateRecord"]);
});

test("non-admins see why it can't be linked, and no Combine", () => {
  mockAdmin = false;
  mockIssues = [issue({ candidates: [cand({ existingClientId: "dup", existingClientName: "LILIETHA EVANS" })] })];
  show();
  expect(screen.queryByRole("button", { name: "Combine with the MyCase record" })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Link these" })).not.toBeInTheDocument();
  expect(screen.getByText(/ask an admin to combine/)).toBeInTheDocument();
});

test("a free case keeps Link these; a held one says the sync is waiting", () => {
  mockIssues = [issue({ candidates: [cand({ heldForClientId: "keep" })] })];
  show();
  expect(screen.getByRole("button", { name: "Link these" })).toBeInTheDocument();
  expect(screen.getByText(/did not create a record for this case/)).toBeInTheDocument();
});
