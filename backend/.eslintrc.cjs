// Backend lint config. Uses only ESLint's built-in recommended rules (no extra dependencies).
// The backend is CommonJS on Node 22; tests (jest) are linted with the jest globals.
module.exports = {
  root: true,
  env: { node: true, es2022: true },
  parserOptions: { ecmaVersion: 2022, sourceType: 'script' },
  extends: ['eslint:recommended'],
  rules: {
    // Unused arguments are common in Express handlers ((req, res, next)); prefix with _ to opt out.
    'no-unused-vars': ['error', { args: 'after-used', argsIgnorePattern: '^_', caughtErrors: 'none', ignoreRestSiblings: true }],
  },
  overrides: [
    { files: ['tests/**/*.js', '**/*.test.js'], env: { jest: true } },
  ],
};
