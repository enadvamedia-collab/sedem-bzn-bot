/** Text utilities shared by retrieval, validators and scoring. Deterministic and dependency-free. */

/** Serbian / Macedonian / Russian Cyrillic to the folded Latin form (R4 critical fix: Cyrillic messages meet the same signals). */
const CYRILLIC_TO_LATIN: Readonly<Record<string, string>> = {
  а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', ђ: 'd', е: 'e', ж: 'z', з: 'z', и: 'i', ј: 'j', к: 'k', л: 'l', љ: 'lj', м: 'm', н: 'n',
  њ: 'nj', о: 'o', п: 'p', р: 'r', с: 's', т: 't', ћ: 'c', у: 'u', ф: 'f', х: 'h', ц: 'c', ч: 'c', џ: 'dz', ш: 's', ѓ: 'g', ќ: 'k',
  ѕ: 'dz', і: 'i', ы: 'y', э: 'e', ю: 'ju', я: 'ja', щ: 'sc', ъ: '', ь: '', є: 'je'
};

/** Lowercase, strip diacritics (č->c, š->s, ž->z, ć->c, đ->d), Cyrillic to Latin, collapse whitespace. */
export function foldText(input: string): string {
  return input
    .normalize('NFD')
    .replace(/\p{M}+/gu, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .toLowerCase()
    .replace(/[Ѐ-ӿ]/g, (ch) => CYRILLIC_TO_LATIN[ch] ?? ch)
    .replace(/\s+/g, ' ')
    .trim();
}

const SL_STOPWORDS = new Set([
  'in', 'je', 'na', 'za', 'se', 'da', 'ali', 'ki', 'pa', 'so', 'to', 'ta', 'ti', 'te', 'v', 'z', 's', 'o', 'po', 'pri',
  'od', 'do', 'kaj', 'kako', 'ko', 'bi', 'sem', 'si', 'smo', 'ste', 'ne', 'ni', 'tudi', 'ze', 'se', 'mi', 'me', 'vi',
  'vam', 'vas', 'nas', 'jaz', 'ga', 'jo', 'jih', 'lahko', 'the', 'a', 'an', 'is', 'to', 'of', 'and', 'or', 'it', 'do'
]);

export function tokenize(input: string): string[] {
  return foldText(input)
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length >= 2 && !SL_STOPWORDS.has(t));
}

/**
 * Tolerant token match for Slovenian inflection ("cena"/"ceno"/"cene", "paket"/"paketih").
 * Two tokens match when they share a prefix covering all but at most one character of the
 * shorter token (and at least 3 characters). Deliberately simple; evaluated by tests.
 */
export function tokensMatch(a: string, b: string): boolean {
  if (a === b) return true;
  const min = Math.min(a.length, b.length);
  if (min < 3) return false;
  let common = 0;
  while (common < min && a[common] === b[common]) common++;
  const needed = Math.max(3, min - 1);
  return common >= needed;
}

// The bare-domain branch must not match the domain half of an e-mail address (info@example.si):
// e-mails are checked against approved contacts, not approved links.
const URL_RE = /\b(?:https?:\/\/|www\.)[^\s<>"')]+|(?<![@\w.-])[a-z0-9][a-z0-9-]{1,62}\.(?:si|com|net|org|eu|io|app|shop|info)\b(?:\/[^\s<>"')]*)?/gi;

export function findUrls(input: string): string[] {
  return (input.match(URL_RE) ?? []).map((u) => u.replace(/[).,;!?]+$/, ''));
}

const EMAIL_RE = /\b[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}\b/gi;
// Slovenian and international phone shapes: +386 41 123 456, +386 (0)41 123 456, 00386 1 280 80 00,
// 041 123 456, 041-123-456, 041123456, 01/234-56-78.
const PHONE_RE =
  /(?:\+|00)\d{2,3}(?:\s?\(0\))?[\s./-]?\d{1,3}(?:[\s./-]?\d{2,4}){2,3}\b|\b0\d{1,2}[\s./-]?\d{3}[\s./-]?\d{2,3}(?:[\s./-]?\d{1,3})?\b/g;
// Redaction matches international numbers before long digit runs (00386 1 280 80 00 has 13 digits).
const INTL_PHONE_RE = /(?:\+|\b00)[1-9]\d{1,2}(?:\s?\(0\))?[\s./-]?\d{1,3}(?:[\s./-]?\d{2,4}){2,3}\b/g;
// IBAN/TRR, including the shorter last group of Slovenian IBANs (SI56 0201 0001 2345 678).
const IBAN_RE = /\b[A-Z]{2}\d{2}(?:\s?[A-Z0-9]{4}){2,7}(?:\s?[A-Z0-9]{1,3})?\b/gi;
// EMŠO (13 digits), card numbers (13-19), a TRR without SI56 (15), platform user IDs (15-17).
// Digit groups may be separated by a space, dash, dot or slash ("0101.990.500.123").
const LONG_DIGITS_RE = /\b\d(?:[\s./-]?\d){12,18}\b/g;
// Any remaining unbroken run of 9+ digits (older platform IDs, account or contract numbers).
// Applied after phones so a phone keeps its more specific placeholder.
const NUMERIC_ID_RE = /\b\d{9,}\b/g;
// Tax number (davčna številka, 8 digits, also spaced "1234 5678") only next to its label, so prices
// and years are untouched.
const TAX_NUMBER_RE = /(?<![\p{L}\d])(?:davčn\p{L}*(?:\s+(?:št\.?|številk\p{L}*))?|dš|ddv|id\s+za\s+ddv)\s*(?:je\s+)?:?\s*(?:SI\s?)?\d(?:\s?\d){7}(?!\d)/giu;
// Credentials pasted into messages: Meta access tokens and Anthropic API keys.
const SECRET_RE = /\b(?:EAA[A-Za-z0-9]{20,}|sk-ant-[A-Za-z0-9_-]{10,})/g;
// Slovenian street addresses with a house number, optionally followed by postcode and town. A bare
// town ("1000 Ljubljana") is kept: it is context (for example jurisdiction), not an address.
const ADDRESS_RES = [
  // "Trubarjeva ulica 5", "na Slovenski cesti 12a", "Prešernov trg 2": one name word before the
  // street word, so the rest of the sentence stays readable.
  /(?<![\p{L}\d])\p{L}{3,}\s+(?:ulica|ulici|ulico|ul\.|cesta|cesti|cesto|trg|trgu|nabrežje|nabrežju)\s+\d{1,3}[a-z]?(?!\d)(?:,?\s+[1-9]\d{3}\s+\p{L}+)?/giu,
  // "Ulica heroja Šaranoviča 3", "Cesta v Mestni log 55": capitalised street word first.
  /(?<![\p{L}\d])(?:Ulica|Cesta|Trg|Nabrežje)\s+(?:[\p{L}.]+\s+){1,4}\d{1,3}[a-z]?(?!\d)(?:,?\s+[1-9]\d{3}\s+\p{Lu}\p{L}+)?/gu,
  // "Prešernova 5", "Dunajska 12, 1000 Ljubljana": a capitalised street adjective with a house number.
  /(?<![\p{L}\d])\p{Lu}\p{Ll}+(?:ova|eva|ska|ška|čka|ški)\s+\d{1,3}[a-z]?(?!\d)(?:,?\s+[1-9]\d{3}\s+\p{Lu}\p{L}+)?/gu
];

export interface RedactionResult {
  text: string;
  kinds: string[];
}

/** Placeholder kinds produced by redactPersonalData, as "[KIND]" in the text. */
export const REDACTION_KINDS = ['ADDRESS', 'EMAIL', 'IBAN', 'LONG_NUMBER', 'PHONE', 'SECRET', 'TAX_NUMBER'] as const;
/** Matches any redaction placeholder in a text. */
export const REDACTION_PLACEHOLDER_RE = /\[(ADDRESS|EMAIL|IBAN|LONG_NUMBER|PHONE|SECRET|TAX_NUMBER)\]/;

/**
 * Replaces personal/contact/payment identifiers and credentials with typed placeholders before any
 * AI call or log. Placeholders keep the sentence readable ("pišite na [EMAIL]") so the model still
 * sees what kind of detail was there. Personal names cannot be found reliably by pattern and are
 * not replaced; sender names are never put into prompts.
 */
export function redactPersonalData(input: string): RedactionResult {
  const kinds = new Set<string>();
  let out = input;
  const apply = (re: RegExp, kind: string) => {
    out = out.replace(re, () => {
      kinds.add(kind);
      return `[${kind}]`;
    });
  };
  apply(SECRET_RE, 'SECRET');
  apply(EMAIL_RE, 'EMAIL');
  apply(IBAN_RE, 'IBAN');
  apply(TAX_NUMBER_RE, 'TAX_NUMBER');
  apply(INTL_PHONE_RE, 'PHONE');
  apply(LONG_DIGITS_RE, 'LONG_NUMBER');
  apply(PHONE_RE, 'PHONE');
  apply(NUMERIC_ID_RE, 'LONG_NUMBER');
  for (const re of ADDRESS_RES) apply(re, 'ADDRESS');
  return { text: out, kinds: [...kinds].sort() };
}

export function findEmails(input: string): string[] {
  return input.match(EMAIL_RE) ?? [];
}

export function findPhones(input: string): string[] {
  return input.match(PHONE_RE) ?? [];
}

/**
 * Extracts numeric values as canonical strings: "19,90" and "19.90" -> "19.9"; "1.990" stays
 * ambiguous so both readings are returned. Used to require that every figure in a reply exists
 * in approved knowledge.
 */
export function extractNumbers(input: string): string[] {
  const out = new Set<string>();
  for (const match of input.matchAll(/\d+(?:[.,]\d+)*/g)) {
    const raw = match[0];
    for (const v of numberReadings(raw)) out.add(v);
  }
  return [...out];
}

function numberReadings(raw: string): string[] {
  const readings = new Set<string>();
  const parts = raw.split(/[.,]/);
  if (parts.length === 1) {
    readings.add(canonicalNumber(raw));
  } else if (parts.length === 2) {
    // Either a decimal (19,90) or a thousands separator (1.990).
    readings.add(canonicalNumber(`${parts[0]}.${parts[1]}`));
    if (parts[1]!.length === 3) readings.add(canonicalNumber(parts.join('')));
  } else {
    // 1.234.567 or 1.234,50: treat the last group as decimals only if it is not 3 digits.
    const last = parts[parts.length - 1]!;
    if (last.length === 3) readings.add(canonicalNumber(parts.join('')));
    else readings.add(canonicalNumber(`${parts.slice(0, -1).join('')}.${last}`));
  }
  return [...readings];
}

function canonicalNumber(value: string): string {
  const n = Number(value);
  if (!Number.isFinite(n)) return value;
  return String(n);
}

const EMOJI_RE = /[\p{Extended_Pictographic}\u{1F1E6}-\u{1F1FF}]/u;
export function containsEmoji(input: string): boolean {
  return EMOJI_RE.test(input);
}

/** Escapes a value so it cannot close the untrusted-data delimiter in a prompt. */
export function neutralizeDelimiters(input: string): string {
  return input.replace(/<\/?\s*untrusted[^>]*>/gi, (m) => m.replace(/</g, '‹').replace(/>/g, '›'));
}
