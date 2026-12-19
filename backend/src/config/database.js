// src/config/database.js
//
// Minimal shim — provides checkConnection() for server startup health-checks.
// All DB operations are now done directly via supabaseAdmin.from() in each
// controller/service. This file no longer contains a query() function.

const { supabaseAdmin } = require('./supabase');
const logger = require('../utils/logger');
const { withTimeout } = require('../utils/withTimeout');

const HEALTH_CHECK_TIMEOUT_MS = 3000;

async function checkConnection() {
  try {
    const { error } = await withTimeout(
      supabaseAdmin.from('users').select('id').limit(1),
      HEALTH_CHECK_TIMEOUT_MS,
      'database connectivity check'
    );
    if (error) throw new Error(error.message);
    return true;
  } catch (err) {
    logger.error('Supabase connectivity check failed', { error: err.message });
    return false;
  }
}

module.exports = { checkConnection };
