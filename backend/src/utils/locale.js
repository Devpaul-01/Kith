// src/utils/locale.js
//
// Canonical forms for the two locale fields on a user:
//   country_of_residence → ISO 3166-1 alpha-2 code ("NG")
//   timezone             → IANA identifier ("Africa/Lagos", "UTC")

const ISO_CODES = (
  'AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BV BW BY BZ ' +
  'CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK FM FO FR ' +
  'GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY HK HM HN HR HT HU ID IE IL IM IN IO IQ IR IS IT JE JM JO JP ' +
  'KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT MU MV MW MX MY MZ ' +
  'NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PW PY QA RE RO RS RU RW ' +
  'SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TF TG TH TJ TK TL TM TN TO TR TT TV TW TZ ' +
  'UA UG UM US UY UZ VA VC VE VG VI VN VU WF WS YE YT ZA ZM ZW'
).split(' ');

// Spellings people type, or that older sign-up forms stored, which Intl does not use.
const ALIASES = {
  usa: 'US', 'united states of america': 'US', america: 'US',
  uk: 'GB', 'great britain': 'GB', england: 'GB', scotland: 'GB', wales: 'GB',
  "cote d'ivoire": 'CI', 'ivory coast': 'CI',
  'trinidad and tobago': 'TT', 'czech republic': 'CZ', turkey: 'TR',
  'democratic republic of the congo': 'CD', 'republic of the congo': 'CG',
  uae: 'AE', swaziland: 'SZ', 'cape verde': 'CV', burma: 'MM', myanmar: 'MM',
  'hong kong': 'HK', macau: 'MO', palestine: 'PS',
};

const normalise = (s) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/&/g, 'and').replace(/’/g, "'").trim().toLowerCase();

const displayNames = new Intl.DisplayNames(['en'], { type: 'region' });
const BY_NAME = new Map(ISO_CODES.map((code) => [normalise(displayNames.of(code)), code]));
for (const [name, code] of Object.entries(ALIASES)) BY_NAME.set(name, code);
const CODE_SET = new Set(ISO_CODES);

/** "ng" | "NG" | "Nigeria" → "NG"; anything unrecognised → null. */
function toCountryCode(input) {
  if (typeof input !== 'string') return null;
  const trimmed = input.trim();
  if (CODE_SET.has(trimmed.toUpperCase())) return trimmed.toUpperCase();
  return BY_NAME.get(normalise(trimmed)) || null;
}

function isValidTimezone(tz) {
  // Newer ICU also accepts raw offsets ("+01:00"), which are not zone identifiers.
  if (typeof tz !== 'string' || !/^[A-Za-z]/.test(tz)) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

module.exports = { ISO_CODES, toCountryCode, isValidTimezone };
