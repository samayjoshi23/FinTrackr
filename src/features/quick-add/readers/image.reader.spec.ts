import { PlacedWord } from '../models';
import { addMissed } from './image.reader';

const word = (s: string): PlacedWord => {
  const [text, x0, x1, y0, y1] = s.split(' ');
  return { text, x0: +x0, x1: +x1, y0: +y0, y1: +y1 };
};
const merged = (first: string[], second: string[]) =>
  addMissed(first.map(word), second.map(word))
    .map((w) => w.text)
    .sort();

describe('two readings of one photo', () => {
  it('keeps the first and adds what it missed', () => {
    expect(merged(['Milk 0 40 0 12'], ['Mi1k 0 40 0 12', '₹500 60 120 0 30'])).toEqual(['Milk', '₹500']);
  });

  // Real readings of a dark payment list.
  it('replaces junk of the first', () => {
    const second = ['Swiggy 195 338 176 220', '30 194 233 236 263', 'December 247 415 235 263', '3450 966 1062 203 237'];
    expect(merged(['som 46 415 163 277', 'ea 966 1062 203 237'], second)).toEqual(['30', '3450', 'December', 'Swiggy']);
    expect(merged(['br 348 415 964 992'], ['December 247 415 964 992'])).toEqual(['December']);
  });

  it('never replaces a number of the first', () => {
    expect(merged(['842.25 902 1062 931 965'], ['3842.25 902 1062 931 965'])).toEqual(['842.25']);
  });
});
