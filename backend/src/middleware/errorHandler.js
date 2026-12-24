// src/middleware/errorHandler.js
const { AppError } = require('../utils/errors');
const { ZodError }  = require('zod');
const logger        = require('../utils/logger');

function errorHandler(err, req, res, _next) {
  // Body-parser failures are the client's mistake, not a server error.
  if (err.type === 'entity.parse.failed') {
    return res.status(400).json({ error: { code: 'VALIDATION_FAILED', message: 'The request body is not valid JSON.' } });
  }

  // Zod validation errors
  if (err instanceof ZodError) {
    const firstError = err.errors[0];
    return res.status(400).json({
      error: {
        code:    'VALIDATION_FAILED',
        message: firstError.message,
        field:   firstError.path.join('.'),
        details: err.errors.map((e) => ({
          field:   e.path.join('.'),
          message: e.message,
          code:    e.code,
        })),
      },
    });
  }

  // Known application errors
  if (err instanceof AppError) {
    const body = {
      error: {
        code:    err.code,
        message: err.message,
      },
    };
    if (err.field)   body.error.field   = err.field;
    if (err.details) body.error.details = err.details;

    if (err.retryAfterSeconds) res.set('Retry-After', String(err.retryAfterSeconds));

    if (err.statusCode >= 500) {
      logger.error('Application error', {
        request_id: req.requestId,
        code:       err.code,
        message:    err.message,
        stack:      err.stack,
      });
    }

    return res.status(err.statusCode).json(body);
  }

  // Postgres unique-violation
  if (err.code === '23505') {
    return res.status(409).json({
      error: { code: 'CONFLICT', message: 'A record with this data already exists.' },
    });
  }

  // Postgres foreign-key violation
  if (err.code === '23503') {
    return res.status(422).json({
      error: { code: 'BUSINESS_RULE_VIOLATION', message: 'Referenced resource does not exist.' },
    });
  }

  // Database rules that services normally translate first (migrations/001_schema.sql):
  // KTH01 = a workspace must keep a usable admin; 23514 = a CHECK or same-workspace rule.
  if (err.code === 'KTH01') {
    return res.status(422).json({
      error: { code: 'BUSINESS_RULE_VIOLATION', message: 'A workspace must keep at least one active admin.' },
    });
  }
  if (err.code === '23514') {
    return res.status(422).json({
      error: { code: 'BUSINESS_RULE_VIOLATION', message: 'That change is not allowed for this record.' },
    });
  }

  // EP-21 backstop: input the database itself rejects (numeric overflow, NUL byte,
  // out-of-range date or integer, over-long text). Validators catch these first; this keeps
  // any path that slips past them a 400 instead of a 500. The raw database text is not
  // echoed back (SEC-008).
  const DATA_ERROR_CODES = ['22003', '22001', '22007', '22008', '22021', '22P02', '22P05'];
  const DATA_ERROR_TEXT  = /numeric field overflow|out of range for type|date\/time field value out of range|invalid byte sequence for encoding|unsupported Unicode escape sequence|value too long for type|invalid input syntax for type/i;
  if (DATA_ERROR_CODES.includes(err.code) || (err.code === undefined && DATA_ERROR_TEXT.test(err.message || ''))) {
    return res.status(400).json({
      error: { code: 'VALIDATION_FAILED', message: 'One of the values you entered is not valid or is out of range.' },
    });
  }

  // Unhandled / unexpected errors
  logger.error('Unhandled error', {
    request_id: req.requestId,
    message:    err.message,
    stack:      err.stack,
  });

  // Never echo err.message: for unexpected errors it is often raw database
  // text (table, column and constraint names). It is logged above with the
  // request id, which is what a person reports to us instead (SEC-008).
  return res.status(500).json({
    error: { code: 'INTERNAL_ERROR', message: 'Something went wrong on our side. Please try again.', request_id: req.requestId },
  });
}

module.exports = { errorHandler };
