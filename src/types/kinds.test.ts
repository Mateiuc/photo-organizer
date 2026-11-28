import { describe, expect, it } from 'vitest';
import type { Item } from '../lib/model';
import { isWork, typeOf, VIDEO_ONLY } from './kinds';

describe('photo types', () => {
  it('uses Gemma 4 when you set no group', () => {
    expect(typeOf('car', undefined)).toBe('car');
    expect(typeOf('food', undefined)).toBe('food');
    expect(typeOf(undefined, undefined)).toBeUndefined();
  });
  it('your own group wins', () => {
    expect(typeOf('car', 'food')).toBe('food');
    expect(typeOf('food', 'wires')).toBe('wiring');
    expect(typeOf('wiring', 'docs')).toBeUndefined();
  });
  it('a fix to Everything else keeps a car a car', () => {
    expect(typeOf('car', 'other')).toBe('car');
    expect(typeOf('food', 'other')).toBe('other');
  });
  it('knows the work types', () => {
    expect(['car', 'wiring', 'lights', 'house_work'].every((g) => isWork(g as any))).toBe(true);
    expect(isWork('food')).toBe(false);
  });
});

describe('video filters', () => {
  const v = (name: string, durationMs?: number, size = 1e6): Item => ({ id: name, name, kind: 'video', mime: 'video/mp4', size, durationMs, takenFrom: 'camera', tags: [] });
  const by = (id: string) => VIDEO_ONLY.find((x) => x.id === id)!.test;
  const path = () => '';
  it('finds WhatsApp videos by name or folder', () => {
    expect(by('whatsapp')(v('VID-20200313-WA0001.mp4'), path)).toBe(true);
    expect(by('whatsapp')({ ...v('a.mp4'), folderId: 'f' }, () => 'Phone/WhatsApp Video')).toBe(true);
    expect(by('whatsapp')(v('a.mp4'), path)).toBe(false);
  });
  it('sorts by length and size', () => {
    expect(by('short')(v('a', 10_000), path)).toBe(true);
    expect(by('medium')(v('a', 60_000), path)).toBe(true);
    expect(by('long')(v('a', 600_000), path)).toBe(true);
    expect(by('long')(v('a'), path)).toBe(false);
    expect(by('big')(v('a', 1000, 2e8), path)).toBe(true);
  });
});
