'use client';

import { useCallback, useState } from 'react';
import Image from 'next/image';
import { useTranslations } from 'next-intl';
import Lightbox from './Lightbox';

export type GalleryPhoto = { id: string; src: string; alt: string; category: string };

const FILTERS: Record<string, string[] | null> = {
  all: null,
  outdoor: ['outdoor'],
  living: ['living', 'dining', 'kitchen'],
  bedroom: ['bedroom', 'bathroom'],
  view: ['hero', 'view'],
  area: ['area'],
};

export default function GalleryGrid({ photos }: { photos: GalleryPhoto[] }) {
  const t = useTranslations('gallery');
  const [filter, setFilter] = useState('all');
  const [open, setOpen] = useState<number | null>(null);

  const allowed = FILTERS[filter];
  const shown = allowed ? photos.filter((p) => allowed.includes(p.category)) : photos;
  const count = shown.length;

  const close = useCallback(() => setOpen(null), []);
  const next = useCallback(() => setOpen((i) => (i === null ? i : (i + 1) % count)), [count]);
  const prev = useCallback(() => setOpen((i) => (i === null ? i : (i - 1 + count) % count)), [count]);

  return (
    <>
      <div className="mb-8 flex flex-wrap justify-center gap-2">
        {Object.keys(FILTERS).map((key) => (
          <button
            key={key}
            type="button"
            aria-pressed={filter === key}
            onClick={() => setFilter(key)}
            className={`min-h-11 rounded-full px-4 text-sm font-medium transition-colors ${
              filter === key ? 'bg-accent text-white' : 'bg-gray-100 text-gray-700 hover:bg-gray-200'
            }`}
          >
            {t(`filter_${key}`)}
          </button>
        ))}
      </div>

      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 lg:grid-cols-4 lg:gap-4">
        {shown.map((photo, i) => (
          <button
            key={photo.id}
            type="button"
            onClick={() => setOpen(i)}
            className={`group relative aspect-[4/3] cursor-zoom-in overflow-hidden rounded-2xl bg-gray-200 ${
              i === 0 ? 'col-span-2 row-span-2' : ''
            }`}
          >
            {/* The grey tile holds the space until the photo arrives. */}
            <Image
              src={photo.src}
              alt={photo.alt}
              fill
              preload={i === 0}
              className="object-cover transition-transform duration-500 group-hover:scale-105"
              sizes={
                i === 0
                  ? '(max-width: 768px) 100vw, (max-width: 1024px) 66vw, 50vw'
                  : '(max-width: 768px) 50vw, (max-width: 1024px) 33vw, 25vw'
              }
            />
            <span className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/75 to-transparent px-3 pb-2.5 pt-8 text-left text-xs font-medium text-white sm:text-sm">
              {photo.alt}
            </span>
          </button>
        ))}
      </div>

      {open !== null && shown[open] && (
        <Lightbox photo={shown[open]} index={open} total={count} onClose={close} onNext={next} onPrev={prev} />
      )}
    </>
  );
}
