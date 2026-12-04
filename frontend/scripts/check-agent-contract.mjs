// Fails when the backend can send an error code or accept a selection field that
// the assistant's constants do not know about. Run: npm run check:agent-contract
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const backend = join(root, '..', 'backend', 'src', 'agent');
const constants = readFileSync(join(root, 'src', 'constants', 'agent.ts'), 'utf8');

const files = (dir) => readdirSync(dir).flatMap((name) => {
  const path = join(dir, name);
  return statSync(path).isDirectory() ? files(path) : path.endsWith('.js') ? [path] : [];
});
const source = files(backend).map((path) => readFileSync(path, 'utf8')).join('\n');
const validator = readFileSync(join(backend, 'validators', 'read-turn.validator.js'), 'utf8');

const unique = (text, pattern) => [...new Set([...text.matchAll(pattern)].map((match) => match[1]))].sort();
const codes = unique(source, /['"`](AGENT_[A-Z_]*[A-Z])['"`]/g);
const fields = unique(validator, /\b(selected_[a-z_]*[a-z])\b/g).filter((field) => field !== 'selected_field');

const missing = [
  ...codes.filter((code) => !new RegExp(`\\b${code}\\b`).test(constants)),
  ...fields.filter((field) => !constants.includes(`'${field}'`)),
];

if (codes.length === 0 || fields.length === 0) {
  console.error('Found no codes or fields in the backend: the check is not looking in the right place.');
  process.exit(1);
}
if (missing.length > 0) {
  console.error(`src/constants/agent.ts is missing:\n  ${missing.join('\n  ')}`);
  process.exit(1);
}
console.log(`Agent contract: ${codes.length} error codes and ${fields.length} selection fields covered.`);
