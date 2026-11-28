// The photo as Gemma gets it: a JPEG with its longer side at most SEND_SIZE (what was tested), base64.
import type { Item } from '../lib/model';
import { loadShapes } from '../lib/picture';
import { SEND_SIZE } from './ollama';

export async function toJpeg(it: Item): Promise<{ url: string; b64: string } | undefined> {
  const r = await loadShapes(it, SEND_SIZE, [{ long: SEND_SIZE }]);
  if (!r) return undefined;
  const bmp = r.bmps[0];
  try {
    const c = new OffscreenCanvas(bmp.width, bmp.height);
    c.getContext('2d')!.drawImage(bmp, 0, 0);
    const blob = await c.convertToBlob({ type: 'image/jpeg', quality: 0.85 });
    const url = await new Promise<string>((res, rej) => { const fr = new FileReader(); fr.onload = () => res(fr.result as string); fr.onerror = () => rej(fr.error); fr.readAsDataURL(blob); });
    return { url, b64: url.slice(url.indexOf(',') + 1) };
  } finally { bmp.close(); }
}
