// Photos by type: which type page (Work, Food) a photo belongs on, and the "Show only" choices inside each one.
// Pure functions, so they can be tested. The type comes from Gemma 4's answer (ai/store.ts); a group you set yourself
// in Junk (Clean up) wins over Gemma's.
import type { Group } from '../ai/ollama';
import type { Item } from '../lib/model';
import { whatsAppName } from '../lib/model';

export type WorkKind = 'car' | 'wiring' | 'lights' | 'house_work';
export const WORK: { id: WorkKind; name: string }[] = [
  { id: 'car', name: 'Cars' }, { id: 'wiring', name: 'Wiring' }, { id: 'lights', name: 'Lights / LEDs' }, { id: 'house_work', name: 'House works' },
];

/** Clean-up group ids (sort/groups.ts) that say which type a photo is, when you put it there yourself. */
const FROM_FIX: Record<string, Group> = { wires: 'wiring', lights: 'lights', house: 'house_work', food: 'food', people: 'people' };

/**
 * The type of one photo: your own group from Junk first, then Gemma 4's group. A fix to "Everything else" doesn't say
 * which type, so Gemma's Car (which Clean up keeps in "Everything else") stays a car.
 */
export function typeOf(gemma: Group | undefined, fix: string | undefined): Group | undefined {
  if (fix != null) {
    if (FROM_FIX[fix]) return FROM_FIX[fix];
    if (fix === 'other' && gemma === 'car') return 'car';
    return fix === 'other' ? 'other' : undefined; // a junk group
  }
  return gemma;
}

export const isWork = (g: Group | undefined): g is WorkKind => g === 'car' || g === 'wiring' || g === 'lights' || g === 'house_work';

// ---------- videos ----------
export type VideoOnly = 'whatsapp' | 'short' | 'medium' | 'long' | 'big';
export const VIDEO_ONLY: { id: VideoOnly; name: string; test: (it: Item, pathOf: (id?: string) => string) => boolean }[] = [
  { id: 'whatsapp', name: 'WhatsApp', test: (it, pathOf) => whatsAppName(it.name) || /whatsapp/i.test(pathOf(it.folderId)) },
  { id: 'short', name: 'Under 30 s', test: (it) => it.durationMs != null && it.durationMs < 30_000 },
  { id: 'medium', name: '30 s to 3 min', test: (it) => it.durationMs != null && it.durationMs >= 30_000 && it.durationMs <= 180_000 },
  { id: 'long', name: 'Over 3 min', test: (it) => it.durationMs != null && it.durationMs > 180_000 },
  { id: 'big', name: 'Over 100 MB', test: (it) => it.size > 100e6 },
];
