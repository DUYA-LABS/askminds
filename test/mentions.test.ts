import { describe, it, expect } from 'vitest';
import { findMentions, findTerm, normalise, orderRecommendations, type Entity } from '../src/analysis/mentions.js';
import type { AiClient, AiRequest } from '../src/ai/index.js';

const brand: Entity = { type: 'brand', id: 1, name: 'Kafeero Motors', aliases: ['Kafeero'], website: 'https://www.kafeero.example' };
const rival: Entity = { type: 'competitor', id: 7, name: 'Rival Rentals', aliases: [], website: 'https://rival.example' };
const apple: Entity = { type: 'competitor', id: 8, name: 'Apple', aliases: [], website: null };

describe('mention detection', () => {
  it('finds whole-word mentions, ignoring case, accents and curly quotes', () => {
    expect(findTerm(normalise('Try KAFEERO motors today'), 'kafeero motors')).toBe(4);
    expect(findTerm(normalise('a pineapple stand'), 'apple')).toBe(-1);
    expect(normalise('Café O’Neil')).toBe("cafe o'neil");
  });

  it('counts only businesses really in the answer; without an AI ordering there is no position', () => {
    const m = findMentions('For Kampala, Rival Rentals is popular. Kafeero is also good.', [], [brand, rival, apple]);
    expect(m).toEqual([
      { type: 'competitor', id: 7, name: 'Rival Rentals', matched: 'rival rentals', position: null },
      { type: 'brand', id: 1, name: 'Kafeero Motors', matched: 'kafeero', position: null },
    ]);
  });

  it('counts a business whose site is cited even if its name is not in the text, without a position', () => {
    const m = findMentions('Here are some options.', [{ url: 'https://shop.rival.example/cars', title: null }], [brand, rival]);
    expect(m).toEqual([{ type: 'competitor', id: 7, name: 'Rival Rentals', matched: 'rival.example', position: null }]);
  });

  it('uses the AI ordering for positions, but only for names it can find in the text', () => {
    const text = '1. City Cars 2. Rival Rentals 3. Kafeero Motors';
    const m = findMentions(text, [], [brand, rival], ['City Cars', 'Rival Rentals', 'Kafeero Motors']);
    expect(m.find((x) => x.type === 'brand')!.position).toBe(3);
  });
});

describe('orderRecommendations', () => {
  it('drops names the AI made up', async () => {
    const ai: AiClient = { models: { text: 't', vision: 't' }, async json<T>(req: AiRequest<T>) { return req.schema.parse({ businesses: ['Rival Rentals', 'Imaginary Cars Ltd'] }); } };
    expect(await orderRecommendations(ai, 'We suggest Rival Rentals.')).toEqual(['Rival Rentals']);
  });
});

describe('review fixes', () => {
  it('a business whose website is a Facebook page is only matched by that exact page', () => {
    const fb: Entity = { type: 'brand', id: 2, name: 'Mama Rosa Kitchen', aliases: [], website: 'https://facebook.com/mamarosakitchen' };
    const other = [{ url: 'https://www.facebook.com/someotherplace', title: null }];
    expect(findMentions('Many cafes post on facebook.com these days.', other, [fb])).toEqual([]);
    expect(findMentions('See their page.', [{ url: 'https://m.facebook.com/mamarosakitchen/posts/1', title: null }], [fb])).toEqual([]);
    expect(findMentions('See their page.', [{ url: 'https://facebook.com/mamarosakitchen/', title: null }], [fb])).toHaveLength(1);
  });

  it('a name inside a longer tracked name counts once, for the longer one', () => {
    const hilton: Entity = { type: 'brand', id: 1, name: 'Hilton', aliases: [], website: null };
    const garden: Entity = { type: 'competitor', id: 2, name: 'Hilton Garden Inn', aliases: [], website: null };
    const only = findMentions('Try the Hilton Garden Inn near the airport.', [], [hilton, garden], ['Hilton Garden Inn']);
    expect(only).toEqual([{ type: 'competitor', id: 2, name: 'Hilton Garden Inn', matched: 'hilton garden inn', position: 1 }]);
    const both = findMentions('Hilton Garden Inn is cheaper; the Hilton downtown is grander.', [], [hilton, garden], ['Hilton Garden Inn', 'Hilton']);
    expect(both.map((m) => [m.name, m.position])).toEqual([['Hilton Garden Inn', 1], ['Hilton', 2]]);
  });
});
