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

  it('counts only businesses really in the answer, ordered by text position', () => {
    const m = findMentions('For Kampala, Rival Rentals is popular. Kafeero is also good.', [], [brand, rival, apple]);
    expect(m).toEqual([
      { type: 'brand', id: 1, matched: 'kafeero', position: 2 },
      { type: 'competitor', id: 7, matched: 'rival rentals', position: 1 },
    ]);
  });

  it('counts a business whose site is cited even if its name is not in the text, without a position', () => {
    const m = findMentions('Here are some options.', [{ url: 'https://shop.rival.example/cars', title: null }], [brand, rival]);
    expect(m).toEqual([{ type: 'competitor', id: 7, matched: 'rival.example', position: null }]);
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
