import type { Photo } from './supabase';

// Public order of the gallery, whatever sort_order says between categories.
// The deck and garden come before the rooms: they are why people book here.
const CATEGORY_ORDER = [
  'hero', 'outdoor', 'view', 'living', 'dining', 'kitchen', 'bedroom', 'bathroom', 'area', 'general',
];

function rank(category: string): number {
  const i = CATEGORY_ORDER.indexOf(category);
  return i === -1 ? CATEGORY_ORDER.length : i;
}

export function sortPhotos<T extends Pick<Photo, 'category' | 'is_hero' | 'sort_order' | 'room_label'>>(
  photos: T[]
): T[] {
  return photos.slice().sort((a, b) => {
    if (!!a.is_hero !== !!b.is_hero) return a.is_hero ? -1 : 1;
    if (a.category !== b.category) return rank(a.category) - rank(b.category);
    if (a.category === 'bedroom') {
      const byRoom = (a.room_label || 'zzz').localeCompare(b.room_label || 'zzz');
      if (byRoom) return byRoom;
    }
    return a.sort_order - b.sort_order;
  });
}

/** One photo per room, taking turns between categories, for the home page. */
export function pickPreview(photos: Photo[], count: number): Photo[] {
  const turns = ['outdoor', 'living', 'bedroom', 'kitchen', 'dining', 'bathroom', 'view'];
  const pools = turns.map((c) => photos.filter((p) => p.category === c && !p.is_hero));
  const seen = new Set<string>();
  const picked: Photo[] = [];
  while (picked.length < count && pools.some((p) => p.length > 0)) {
    for (const pool of pools) {
      let next = pool.shift();
      while (next && seen.has(next.caption_key || next.id)) next = pool.shift();
      if (!next) continue;
      seen.add(next.caption_key || next.id);
      picked.push(next);
      if (picked.length === count) break;
    }
  }
  return picked;
}

const CATEGORY_CAPTION: Record<string, string> = {
  hero: 'aerial', view: 'aerial', outdoor: 'garden', living: 'livingKitchen', dining: 'dining',
  kitchen: 'kitchen', bedroom: 'doubleBedroom', bathroom: 'bathroom', area: 'beach',
};

type Translator = ((key: string) => string) & { has: (key: string) => boolean };

/** Caption in the visitor's language. `t` is the "gallery" namespace. */
export function photoCaption(photo: Photo, t: Translator): string {
  for (const key of [photo.caption_key, CATEGORY_CAPTION[photo.category]]) {
    if (key && t.has(`captions.${key}`)) return t(`captions.${key}`);
  }
  return 'Villa Solria';
}
