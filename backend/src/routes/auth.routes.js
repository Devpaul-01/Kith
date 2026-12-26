// src/routes/auth.routes.js
const router = require('express').Router();
const ctrl   = require('../controllers/auth.controller');
const { requireAuth, loadDbUser } = require('../middleware/auth');
const {
  authLimiter, refreshLimiter, accountLimiter, forgotPasswordAccountLimiter, resendAccountLimiter,
  changePasswordLimiter, uploadLimiter, pushTestLimiter,
} = require('../middleware/rateLimiter');

// ── Public (no JWT required) ──────────────────────────────────────

router.post('/signup', authLimiter, ctrl.signup);
router.post('/login', authLimiter, accountLimiter, ctrl.login);
router.post('/refresh', refreshLimiter, ctrl.refreshToken);
router.post('/session', refreshLimiter, ctrl.establishSession);
router.post('/forgot-password', authLimiter, forgotPasswordAccountLimiter, ctrl.forgotPassword);
router.post('/resend-verification', authLimiter, resendAccountLimiter, ctrl.resendVerification);
router.get('/google/url', ctrl.getGoogleAuthUrl);
router.post('/google/callback', authLimiter, ctrl.googleCallback);
router.post('/verify-email', authLimiter, ctrl.verifyEmail);

// ── Authenticated ─────────────────────────────────────────────────

router.post('/logout', requireAuth, ctrl.logout);
router.post('/logout-all-devices', requireAuth, ctrl.logoutAllDevices);
router.post('/reset-password', requireAuth, ctrl.resetPassword);
router.post('/change-password', requireAuth, changePasswordLimiter, ctrl.changePassword);
router.post('/register', requireAuth, ctrl.register);
router.get('/me', requireAuth, loadDbUser, ctrl.getMe);
router.patch('/profile', requireAuth, loadDbUser, ctrl.updateProfile);
router.post('/avatar/upload-url', requireAuth, loadDbUser, uploadLimiter, ctrl.getAvatarUploadUrl);
router.patch('/contacts', requireAuth, loadDbUser, ctrl.updateContacts);
router.get('/contacts',                  requireAuth, loadDbUser, ctrl.getUserContacts);
router.post('/contacts',                 requireAuth, loadDbUser, ctrl.upsertContact);
router.patch('/contacts/:contactId',     requireAuth, loadDbUser, ctrl.updateContact);
router.delete('/contacts/:contactId',    requireAuth, loadDbUser, ctrl.deleteContact);
router.post('/push-token', requireAuth, loadDbUser, ctrl.registerPushToken);
router.delete('/push-token', requireAuth, loadDbUser, ctrl.unregisterPushToken);
router.post('/push-test', requireAuth, loadDbUser, pushTestLimiter, ctrl.sendTestPushNotification);
router.patch('/notification-preferences', requireAuth, loadDbUser, ctrl.updateNotificationPrefs);
router.post('/data-export', requireAuth, loadDbUser, ctrl.requestDataExport);

module.exports = router;
