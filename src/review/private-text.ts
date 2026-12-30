/** First words of company names that are also ordinary words. */
const COMMON = /^(asian|coal|dr\.|max|oil|power|state|sun|tech)$/i;
/** What people write, where it is not in the official name. */
const EVERYDAY = [
  'Airtel',
  'Dr Reddys',
  'Dr Reddy',
  'HUL',
  'L&T',
  'Maruti',
  'ONGC',
  'SBI',
  'Sun Pharma',
  'Tech M',
  'Zomato',
];

const MONTH =
  '(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)';
const DAY = '\\d{1,2}(?:st|nd|rd|th)?';
const MONEY = /(?:₹|\b(?:rs|inr)\b\.?)\s*\d+(?:,\d+)*(?:\.\d+)?/gi;
const DATE = new RegExp(
  [
    '\\b\\d{4}-\\d{2}-\\d{2}\\b',
    '\\b\\d{1,2}[/.-]\\d{1,2}[/.-]\\d{2,4}\\b',
    `\\b${DAY}\\s+(?:of\\s+)?${MONTH}\\b(?:,?\\s+\\d{4}\\b)?`,
    `\\b${MONTH}\\s+${DAY}\\b(?:,?\\s+\\d{4}\\b)?`,
    `\\b${MONTH}\\s+\\d{4}\\b`,
    '\\b(?:19|20)\\d{2}\\b(?![.,]\\d)',
  ].join('|'),
  'gi',
);
const NUMBER = /(?<![\d.])\d+(?:,\d+)*(?:\.\d+)?(\s?%)?/g;

/**
 * Takes stock names, dates, and prices out of a note before an AI reads it. It would rather hide too much than too
 * little, but it is not perfect: a product or a manager can still give the company away.
 */
export function hidePrivate(
  text: string,
  stocks: { symbol: string; name: string }[],
): string {
  return text
    .replace(namesOf(stocks), '[stock]')
    .replace(MONEY, '[price]')
    .replace(DATE, '[date]')
    .replace(NUMBER, (found, percent?: string) =>
      !percent && looksLikePrice(found) ? '[price]' : found,
    );
}

/** Not "3 losses" or "2.5R". */
function looksLikePrice(text: string): boolean {
  const value = Number(text.replaceAll(',', ''));
  return value >= 100 || (value >= 10 && text.includes('.'));
}

function namesOf(stocks: { symbol: string; name: string }[]): RegExp {
  const names = new Set(EVERYDAY);
  for (const { symbol, name } of stocks) {
    const short = name.replace(/ Ltd\.$/, '');
    const [first, second] = short.split(' ');
    names.add(symbol).add(short);
    if (second && second !== '&') names.add(`${first} ${second}`);
    if (!COMMON.test(first)) names.add(first);
  }
  const words = [...names]
    .sort((a, b) => b.length - a.length)
    .map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  return new RegExp(
    `(?<![\\p{L}\\d])(?:${words.join('|')})(?: Ltd\\.?)?(?![\\p{L}\\d])`,
    'giu',
  );
}
