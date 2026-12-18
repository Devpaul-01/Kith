// src/constants/file-types.js
//
// Single source of truth for what each upload kind may contain. Shared by
// storage.service.js (issuing upload URLs) and the request validators (checking the
// file references clients send back), so the two can never drift apart.

const MAX_SIZES = {
  proof:            10 * 1024 * 1024,  // 10 MB
  task_proof:       10 * 1024 * 1024,  // 10 MB
  cover_photo:      10 * 1024 * 1024,  // 10 MB
  outcome_file:     50 * 1024 * 1024,  // 50 MB
  milestone_photo:  10 * 1024 * 1024,  // 10 MB
  avatar:            5 * 1024 * 1024,  //  5 MB
  workspace_avatar:  5 * 1024 * 1024,  //  5 MB
};

const ALLOWED_TYPES = {
  proof:            ['image/jpeg','image/png','image/webp','image/gif','application/pdf'],
  task_proof:       ['image/jpeg','image/png','image/webp','image/gif','application/pdf'],
  cover_photo:      ['image/jpeg','image/png','image/webp','image/gif'],
  outcome_file:     ['image/jpeg','image/png','image/webp','image/gif','application/pdf'],
  milestone_photo:  ['image/jpeg','image/png','image/webp','image/gif'],
  avatar:           ['image/jpeg','image/png','image/webp'],
  workspace_avatar: ['image/jpeg','image/png','image/webp'],
};

module.exports = { MAX_SIZES, ALLOWED_TYPES };
