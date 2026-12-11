import { csvCell, csvRows } from "./csv";

test("empty values", () => {
  expect(csvCell(null)).toBe("");
  expect(csvCell(undefined)).toBe("");
});

test("quotes and doubles quotes", () => {
  expect(csvCell('a "b" c')).toBe('"a ""b"" c"');
});

test("formula starters get a single quote prefix", () => {
  expect(csvCell("=SUM(A1)")).toBe(`"'=SUM(A1)"`);
  expect(csvCell("+1+1")).toBe(`"'+1+1"`);
  expect(csvCell("-cmd")).toBe(`"'-cmd"`);
  expect(csvCell("@x")).toBe(`"'@x"`);
  expect(csvCell("\tx")).toBe(`"'\tx"`);
  expect(csvCell("\rx")).toBe(`"'\rx"`);
});

test("numbers stay numeric", () => {
  expect(csvCell(-12.5)).toBe("-12.5");
  expect(csvCell(0)).toBe("0");
  expect(csvCell("-12.50")).toBe('"-12.50"');
  expect(csvCell("+5")).toBe('"+5"');
});

test("rows joined with CRLF", () => {
  expect(csvRows([["a", 1], ["=b", -2]])).toBe(`"a",1\r\n"'=b",-2`);
});
