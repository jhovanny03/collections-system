import { likelySame, clientLabel } from "./ClientPicker";

const clients = [
  { id: "ecb", firstName: "Sacheka", lastName: "McKenzie", caseTitle: "A(05-24) MCKENZIE, SACHEKA (I-751 ECB)", status: "active" },
  { id: "n400", firstName: "Sacheka", lastName: "McKenzie", caseTitle: "A(10-24) MCKENZIE, SACHEKA (N400)", status: "active" },
  { id: "other", firstName: "Maria", lastName: "Lopez", status: "active" },
  { id: "closed", firstName: "Sacheka", lastName: "McKenzie", status: "closed" },
  { id: "merged", firstName: "Sacheka", lastName: "McKenzie", status: "active", mergedInto: "ecb" },
];

test("finds the same person by name, skipping this record, closed and merged ones", () => {
  const found = likelySame(clients, ["A(10-24) MCKENZIE, SACHEKA (N400)"], ["n400"]).map((c) => c.id);
  expect(found).toEqual(["ecb"]);
});

test("no names, no suggestions; one shared word is not enough for a two-word name", () => {
  expect(likelySame(clients, [])).toEqual([]);
  expect(likelySame(clients, ["Maria Sanchez"])).toEqual([]);
  expect(likelySame(clients, ["Lopez"]).map((c) => c.id)).toEqual(["other"]);
});

test("label", () => {
  expect(clientLabel({ firstName: "Ana" })).toBe("Ana");
  expect(clientLabel({})).toBe("(no name)");
});
