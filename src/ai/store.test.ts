import { describe, expect, it } from 'vitest';
import type { Item } from '../lib/model';
import { GROUPS as CLEANUP, GROUP_BY_ID } from '../sort/groups';
import { aiRow, allMapped, answered, cleanupGroupOf, joinAiRows, needsAi, recOf } from './store';

const photo = (o: Partial<Item> = {}) => ({ id: 'a', name: 'a.jpg', kind: 'photo', size: 1, ...o }) as Item;

describe('Gemma 4 answers', () => {
  it('keeps the answer small, and marks a photo it could not read', () => {
    expect(recOf(photo(), { description: 'A car.', sees: ['car'], text: '', people: 0, group: 'car' })).toEqual({ id: 'a', g: 'car', d: 'A car.', s: ['car'] });
    expect(recOf(photo(), undefined)).toEqual({ id: 'a', x: 1 });
    expect(recOf(photo({ local: true, mtime: 5 } as Partial<Item>), undefined)).toEqual({ id: 'a', x: 1, m: 5 });
    expect(answered({ id: 'a', x: 1 })).toBe(false);
    expect(answered({ id: 'a', g: 'food' })).toBe(true);
  });

  it('carries on: a photo with an answer is not asked again, unless its file on this computer changed', () => {
    expect(needsAi(photo(), undefined)).toBe(true);
    expect(needsAi(photo(), { id: 'a', g: 'car' })).toBe(false);
    expect(needsAi(photo(), { id: 'a', x: 1 })).toBe(false); // "Try them again" lets those go again
    expect(needsAi(photo({ local: true, mtime: 2 } as Partial<Item>), { id: 'a', g: 'car', m: 1 })).toBe(true);
    expect(needsAi(photo({ local: true, mtime: 1 } as Partial<Item>), { id: 'a', g: 'car', m: 1 })).toBe(false);
    expect(needsAi(photo({ kind: 'screenshot' }), undefined)).toBe(false);
    expect(needsAi(photo({ kind: 'video' }), undefined)).toBe(false);
  });

  it('puts every Gemma group in a Clean-up group', () => {
    expect(allMapped()).toBe(true);
    expect(CLEANUP[cleanupGroupOf('document')].id).toBe('docs');
    expect(CLEANUP[cleanupGroupOf('wiring')].id).toBe('wires');
    expect(cleanupGroupOf('car')).toBe(GROUP_BY_ID.get('other'));
  });

  it('puts the backup back together: sealed files win over the open file, nothing is lost', () => {
    const recs = joinAiRows(
      [{ n: 1, rows: [{ id: 'a', g: 'car' }, { id: 'b', x: 1 }] }, { n: 2, rows: [{ id: 'c', g: 'food' }] }],
      [{ id: 'c', g: 'food' }, { id: 'd', g: 'people' }],
    );
    expect(recs).toEqual([{ id: 'a', g: 'car', b: 1 }, { id: 'b', x: 1, b: 1 }, { id: 'c', g: 'food', b: 2 }, { id: 'd', g: 'people' }]);
    expect(aiRow({ id: 'a', g: 'car', b: 3 })).toEqual({ id: 'a', g: 'car' });
  });
});
