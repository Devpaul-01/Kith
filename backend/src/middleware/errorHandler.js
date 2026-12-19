// src/middleware/errorHandler.js
const { AppError } = require('../utils/errors');
const { ZodError }  = require('zod');
const logger        = require('../utils/logger');

function errorHandler(err, req, res, _next) {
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
