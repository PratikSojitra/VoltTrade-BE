import { readFileSync } from 'fs';
import { join } from 'path';
import { hidePrivate } from './private-text';

const stocks = readFileSync(join(__dirname, '../../seed/nifty50.csv'), 'utf8')
  .trim()
  .split(/\r?\n/)
  .slice(1)
  .map((line) => line.split(','))
  .map((c) => ({ name: c[0], symbol: c.at(-3)! }));
const hide = (text: string) => hidePrivate(text, stocks);

describe('notes for an AI review', () => {
  it('hides every stock by symbol, by full name, and in small letters', () => {
    for (const { name, symbol } of stocks)
      for (const word of [symbol, name, name.replace(/ Ltd\.$/, '')])
        for (const text of [word, word.toLowerCase()])
          expect(hide(`I liked ${text}, so I bought.`)).toBe(
            'I liked [stock], so I bought.',
          );
  });
  it.each([
    'Reliance',
    'infosys',
    'Asian Paints',
    'Sun Pharma',
    'SBI',
    'L&T',
    'HUL',
    'Airtel',
    'Zomato',
    'Dr Reddy',
    'Indigo',
    'Tata Motors',
    'ONGC',
  ])('knows the everyday name %s', (name) => {
    expect(hide(`${name}'s results were good`)).toBe(
      "[stock]'s results were good",
    );
  });
  it.each([
    ['Bought on 2026-12-24 at the open', 'Bought on [date] at the open'],
    ['Results on 12/01/2027.', 'Results on [date].'],
    [
      'Results on 12 Jan, again Jan 12th 2027',
      'Results on [date], again [date]',
    ],
    ['Strong since March 2026', 'Strong since [date]'],
    ['Like the fall of 2020', 'Like the fall of [date]'],
    ['Stop at 1450, target ₹1,520.50', 'Stop at [price], target [price]'],
    ['Sold at Rs. 98 or rs 99.5', 'Sold at [price] or [price]'],
  ])('changes "%s"', (text, expected) => {
    expect(hide(text)).toBe(expected);
  });
  it('leaves ordinary words and small numbers alone', () => {
    const text =
      'Felt nervous after 3 losses. The power of patience: I may wait 5 days for a 2R target, max 1% risk. State of mind was fine, sun was out.';
    expect(hide(text)).toBe(text);
  });
});
