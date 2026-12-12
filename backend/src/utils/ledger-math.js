// src/utils/ledger-math.js
//
// How a ledger row counts toward totals. ledger_entries holds three kinds of
// money movement and they must never be added together blindly:
//
//   contribution / carry_forward  money a member paid IN (credit)
//   expense                       money the group paid OUT (spend)
//   correction / reversal         signed adjustments (negative base_amount
//                                 reduces what a member is credited with)
//
// Before this helper every total did sumMoney(rows.map(r => r.base_amount)),
// so recording an expense *increased* "collected" and a correction could only
// ever add. Rows without an entry_type are treated as contributions.

const { sumMoney } = require('./money');

const isExpense = (le) => le && le.entry_type === 'expense';

// Amount this row adds to what members have paid in (0 for an expense).
function creditBase(le) {
  return isExpense(le) ? 0 : le.base_amount;
}

// Amount this row adds to what the group has spent (0 for anything else).
function spendBase(le) {
  return isExpense(le) ? le.base_amount : 0;
}

const sumCredits = (rows) => sumMoney((rows || []).map(creditBase));
const sumSpend   = (rows) => sumMoney((rows || []).map(spendBase));

module.exports = { isExpense, creditBase, spendBase, sumCredits, sumSpend };
