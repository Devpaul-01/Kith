// src/utils/csv-safe.js
//
// Spreadsheet apps (Excel, Sheets, LibreOffice) evaluate a cell that starts
// with = + - @ (or a tab / carriage return) as a formula. Notes, names and
// titles in Kith are typed by members, so an exported CSV could run
// =HYPERLINK(...) or similar on the admin who opens it. Text cells that would
// be read as a formula are prefixed with a single quote, which spreadsheets
// show as plain text. Numbers are left alone (a negative amount is not text).

const FORMULA_START = /^[=+\-@\t\r]/;

function csvSafe(value) {
  if (typeof value !== 'string') return value;
  return FORMULA_START.test(value) ? `'${value}` : value;
}

module.exports = { csvSafe };
