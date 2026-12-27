// src/validators/auth.validator.js
const { z } = require('zod');
const { toCountryCode, isValidTimezone } = require('../utils/locale');

const SUPPORTED_CURRENCIES = [
  'USD', 'EUR', 'GBP', 'NGN', 'GHS', 'KES', 'ZAR', 'CAD', 'AUD', 'INR',
  'AED', 'AOA', 'ARS', 'BBD', 'BDT', 'BHD', 'BRL', 'BWP', 'CDF', 'CHF',
  'CLP', 'CNY', 'COP', 'CZK', 'DKK', 'DOP', 'DZD', 'EGP', 'ETB', 'GMD',
  'GTQ', 'HKD', 'HNL', 'HTG', 'HUF', 'IDR', 'ILS', 'IQD', 'JMD', 'JOD',
  'JPY', 'KRW', 'KWD', 'KZT', 'LBP', 'LKR', 'LRD', 'MAD', 'MMK', 'MWK',
  'MXN', 'MYR', 'MZN', 'NAD', 'NIO', 'NOK', 'NPR', 'NZD', 'OMR', 'PEN',
  'PHP', 'PKR', 'PLN', 'QAR', 'RON', 'RUB', 'RWF', 'SAR', 'SEK', 'SGD',
  'SLE', 'THB', 'TND', 'TRY', 'TTD', 'TZS', 'UAH', 'UGX', 'UZS', 'VND',
  'XAF', 'XOF', 'ZMW', 'ZWG',
];

// Sign-up and register accept any country text (older clients, "Other"), but store
// the ISO code whenever the text is recognised.
const signupCountry = z.string().trim().min(2).max(100).transform((c) => toCountryCode(c) ?? c);

// ── Signup (email + password — creates Supabase auth user) ────────
const signupSchema = z.object({
  email: z.string().email('Invalid email address'),
  password: z
    .string()
    .min(8, 'Password must be at least 8 characters')
    .max(72, 'Password too long')
    .regex(/[A-Z]/, 'Password must contain at least one uppercase letter')
    .regex(/[0-9]/, 'Password must contain at least one number'),
  full_name: z.string().trim().min(2, 'Name must be at least 2 characters').max(100),
  country_of_residence: signupCountry,
});

// ── Login (email + password) ─────────────────────────────────────
const loginSchema = z.object({
  email: z.string().email('Invalid email address'),
  password: z.string().min(1, 'Password is required'),
});

// ── Register profile (called after ANY auth method with a JWT) ────
// full_name is optional here because Google OAuth users auto-populate
// it from their Google profile. Email/password users have it from signup.
const registerSchema = z.object({
  full_name: z.string().trim().min(2).max(100).optional(),
  country_of_residence: signupCountry.optional(),
});

// ── Forgot password ───────────────────────────────────────────────
const forgotPasswordSchema = z.object({
  email: z.string().email('Invalid email address'),
});

// ── Resend signup verification email ──────────────────────────────
const resendVerificationSchema = z.object({
  email: z.string().email('Invalid email address'),
});

// ── Reset password (requires auth — recovery JWT) ─────────────────
const resetPasswordSchema = z.object({
  password: z
    .string()
    .min(8, 'Password must be at least 8 characters')
    .max(72, 'Password too long')
    .regex(/[A-Z]/, 'Password must contain at least one uppercase letter')
    .regex(/[0-9]/, 'Password must contain at least one number'),
});

// ── Change password (logged-in user, requires current password) ──
const changePasswordSchema = z.object({
  current_password: z.string().min(1, 'Current password is required'),
  new_password: z
    .string()
    .min(8, 'Password must be at least 8 characters')
    .max(72, 'Password too long')
    .regex(/[A-Z]/, 'Password must contain at least one uppercase letter')
    .regex(/[0-9]/, 'Password must contain at least one number'),
});

// ── Profile update ────────────────────────────────────────────────

// Only a path from POST /auth/avatar/upload-url. Ownership (the user id segment)
// is checked in auth.service, which knows who is calling.
const AVATAR_PATH_RE = /^users\/[A-Za-z0-9-]+\/avatars\/[A-Za-z0-9][A-Za-z0-9._-]*$/;

const updateProfileSchema = z.object({
  full_name: z.string().trim().min(2, 'Name must be at least 2 characters').max(100, 'Name must be 100 characters or fewer').optional(),
  // An empty string (or only whitespace) clears the bio.
  bio: z.string().trim().max(500, 'Bio must be 500 characters or fewer').optional(),
  country_of_residence: z.string().trim().max(100)
    .refine((c) => toCountryCode(c) !== null, 'Select a valid country')
    .transform((c) => toCountryCode(c))
    .optional(),
  timezone: z.string().max(100).refine(isValidTimezone, 'Select a valid timezone').optional(),
  avatar_url: z.string().max(300)
    .refine((p) => AVATAR_PATH_RE.test(p) && !p.includes('..'), 'Invalid photo path. Please upload the photo again.')
    .optional(),
  push_enabled: z.boolean().optional(),
  email_digest_enabled: z.boolean().optional(),
  preferred_language: z.string().max(10).optional(),
});

// ── Contact methods ───────────────────────────────────────────────
const CONTACT_TYPES = [
  'email_secondary','whatsapp','phone','telegram',
  'signal','instagram','facebook','twitter','linkedin','custom',
];

// Postgres cannot store NUL; reject it here with a clear message.
const text = (max, tooLong) => z.string().trim().max(max, tooLong)
  .refine((s) => !s.includes('\u0000'), 'Contains an invalid character');

const contactFields = {
  type: z.enum(CONTACT_TYPES, { errorMap: () => ({ message: 'Unsupported contact type' }) }),
  value: text(200, 'Contact value must be 200 characters or fewer').pipe(z.string().min(1, 'Contact value is required')),
  label: text(80, 'Label must be 80 characters or fewer').nullable().optional(),
  country_code: text(10, 'Country code must be 10 characters or fewer').nullable().optional(),
};

const createContactSchema = z.object({
  ...contactFields,
  is_primary: z.boolean().optional().default(false),
});

// PATCH /contacts/:id — any subset. No default for is_primary: omitting it keeps it.
const updateContactSchema = z.object({
  type: contactFields.type.optional(),
  value: contactFields.value.optional(),
  label: contactFields.label,
  country_code: contactFields.country_code,
  is_primary: z.boolean().optional(),
}).refine((c) => Object.values(c).some((v) => v !== undefined), 'Nothing to update');

const contactIdSchema = z.string().uuid('Invalid contact id');

const contactSchema = z.object({
  contacts: z.array(createContactSchema).min(1).max(100),
}).superRefine(({ contacts }, ctx) => {
  const seen = new Set();
  const primaries = new Set();
  contacts.forEach((c, i) => {
    const key = `${c.type}\n${c.value}`;
    if (seen.has(key)) {
      ctx.addIssue({ code: 'custom', path: ['contacts', i, 'value'], message: 'The same contact is listed twice' });
    }
    seen.add(key);
    if (c.is_primary) {
      if (primaries.has(c.type)) {
        ctx.addIssue({ code: 'custom', path: ['contacts', i, 'is_primary'], message: 'Only one primary contact is allowed per type' });
      }
      primaries.add(c.type);
    }
  });
});

// ── Push token ────────────────────────────────────────────────────
const pushTokenSchema = z.object({
  token: z.string().min(10),
  platform: z.enum(['web', 'ios', 'android']),
});

const unregisterPushTokenSchema = z.object({
  token: z.string().min(10),
});

// ── Notification preferences ──────────────────────────────────────
const notificationPrefsSchema = z.object({
  push_enabled: z.boolean().optional(),
  email_digest_enabled: z.boolean().optional(),
});

// ── Token refresh ─────────────────────────────────────────────────
const refreshTokenSchema = z.object({
  refresh_token: z.string().min(1, 'refresh_token is required'),
});

module.exports = {
  signupSchema,
  loginSchema,
  registerSchema,
  forgotPasswordSchema,
  resendVerificationSchema,
  resetPasswordSchema,
  changePasswordSchema,
  updateProfileSchema,
  contactSchema,
  createContactSchema,
  updateContactSchema,
  contactIdSchema,
  pushTokenSchema,
  unregisterPushTokenSchema,
  notificationPrefsSchema,
  refreshTokenSchema,
  SUPPORTED_CURRENCIES,
};
