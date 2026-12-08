const { providerConfigSchema } = require('./chat-wire.validator');

// Compound systems can execute provider-hosted tools outside Kith.
const groqConfigSchema = providerConfigSchema({
  rejectModel: (model) => model.toLowerCase().split('/').some((part) => part.startsWith('compound')),
});

module.exports = { groqConfigSchema };
