// constants/locale.ts
//
// The two locale fields on a profile have ONE canonical form, matching the API:
//   country_of_residence → ISO 3166-1 alpha-2 code ("NG")
//   timezone             → IANA identifier ("Africa/Lagos", "UTC")
// Older accounts stored the country as free text ("Nigeria"); it is shown correctly
// here and only rewritten when the person changes the field.

export const MAX_BIO_LENGTH = 500;

const ISO_CODES = (
  'AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BV BW BY BZ ' +
  'CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK FM FO FR ' +
  'GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY HK HM HN HR HT HU ID IE IL IM IN IO IQ IR IS IT JE JM JO JP ' +
  'KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT MU MV MW MX MY MZ ' +
  'NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PW PY QA RE RO RS RU RW ' +
  'SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TF TG TH TJ TK TL TM TN TO TR TT TV TW TZ ' +
  'UA UG UM US UY UZ VA VC VE VG VI VN VU WF WS YE YT ZA ZM ZW'
).split(' ');

// Spellings that Intl does not use but people (and older sign-up forms) do.
const ALIASES: Record<string, string> = {
  usa: 'US', 'united states of america': 'US', america: 'US',
  uk: 'GB', 'great britain': 'GB', england: 'GB', scotland: 'GB', wales: 'GB',
  "cote d'ivoire": 'CI', 'ivory coast': 'CI',
  'czech republic': 'CZ', turkey: 'TR', uae: 'AE', swaziland: 'SZ', 'cape verde': 'CV', burma: 'MM',
  myanmar: 'MM', 'trinidad and tobago': 'TT', 'democratic republic of the congo': 'CD', 'republic of the congo': 'CG',
  'hong kong': 'HK', macau: 'MO', palestine: 'PS',
};

const normalise = (s: string) =>
  s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/&/g, 'and').replace(/’/g, "'").trim().toLowerCase();

const regionNames = new Intl.DisplayNames(['en'], { type: 'region' });
const codeSet = new Set(ISO_CODES);
const nameToCode = new Map<string, string>([
  ...ISO_CODES.map((c) => [normalise(regionNames.of(c) ?? c), c] as [string, string]),
  ...Object.entries(ALIASES),
]);

/** "NG" | "ng" | "Nigeria" → "NG"; anything else → null. */
export function toCountryCode(input?: string | null): string | null {
  if (!input) return null;
  const t = input.trim();
  if (codeSet.has(t.toUpperCase())) return t.toUpperCase();
  return nameToCode.get(normalise(t)) ?? null;
}

export function countryName(stored?: string | null): string {
  if (!stored) return '';
  const code = toCountryCode(stored);
  return code ? (regionNames.of(code) ?? stored) : stored;
}

export interface Option { value: string; label: string }

/** Every country, A–Z. A stored value we cannot map ("Other") stays selectable so it is never blanked. */
export function countryOptions(stored?: string | null): Option[] {
  const list = ISO_CODES.map((c) => ({ value: c, label: regionNames.of(c) ?? c }))
    .sort((a, b) => a.label.localeCompare(b.label));
  if (stored && !toCountryCode(stored)) list.unshift({ value: stored, label: `${stored} (current)` });
  return list;
}

/** What the select should show for a stored value. */
export const countryFormValue = (stored?: string | null) => (stored ? (toCountryCode(stored) ?? stored) : '');

const FALLBACK_ZONES = ['Africa/Lagos', 'Africa/Nairobi', 'Africa/Johannesburg', 'America/New_York', 'America/Los_Angeles',
  'Europe/London', 'Europe/Paris', 'Asia/Dubai', 'Asia/Singapore', 'Australia/Sydney'];

function offsetLabel(zone: string): string {
  try {
    const part = new Intl.DateTimeFormat('en-US', { timeZone: zone, timeZoneName: 'shortOffset' })
      .formatToParts(new Date()).find((p) => p.type === 'timeZoneName');
    return part ? part.value.replace('GMT', 'UTC') : '';
  } catch {
    return '';
  }
}

/** Every IANA zone the browser knows, plus UTC and whatever is stored, so a saved value is never blank. */
export function timezoneOptions(stored?: string | null): Option[] {
  const supported = (Intl as unknown as { supportedValuesOf?: (k: string) => string[] }).supportedValuesOf?.('timeZone') ?? FALLBACK_ZONES;
  const zones = new Set<string>(['UTC', ...supported]);
  if (stored) zones.add(stored);
  return [...zones].sort((a, b) => a.localeCompare(b)).map((z) => {
    const off = offsetLabel(z);
    return { value: z, label: `${z.replace(/_/g, ' ')}${off ? ` (${off})` : ''}` };
  });
}
