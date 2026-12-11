// src/utils/csv.js
//
// CSV helpers for exports. Client and case names come from MyCase, so a cell
// that starts with = + - @ tab or CR would be run as a formula by Excel. Text
// like that gets a leading single quote. Real numbers (and strings that are a
// plain number, like "-12.50") stay as they are so negative amounts still work.

const FORMULA_START = /^[=+\-@\t\r]/;
const PLAIN_NUMBER = /^[+-]?(\d+\.?\d*|\.\d+)$/;

export function csvCell(v) {
  if (v === null || v === undefined) return "";
  if (typeof v === "number") return Number.isFinite(v) ? String(v) : "";
  let s = String(v);
  if (FORMULA_START.test(s) && !PLAIN_NUMBER.test(s.trim())) s = "'" + s;
  return `"${s.replace(/"/g, '""')}"`;
}

export function csvRows(rows) {
  return rows.map((r) => r.map(csvCell).join(",")).join("\r\n");
}
