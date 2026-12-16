// src/middleware/uuidParams.js
//
// Registers router.param guards so a path ID that is not a UUID is answered with a
// plain 404 instead of reaching Postgres as an invalid uuid literal (22P02), which the
// error handler would report as a 500. Same behaviour containerScope.js already gives
// :containerId; this extends it to the remaining ID params.

const { NotFoundError } = require('../utils/errors');

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function uuidParams(router, names) {
  for (const name of names) {
    router.param(name, (req, res, next, id) => (UUID_RE.test(id) ? next() : next(new NotFoundError('Not found'))));
  }
}

module.exports = { uuidParams };
