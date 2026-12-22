'use client';

import { useEffect, useRef, useState, useCallback } from 'react';
import Image from 'next/image';
import Lightbox from './Lightbox';

type Photo = { src: string; alt: string };

type Props = {
  photos: Photo[];
  /**
   * Layout variant:
   *  - "feature" = 4-col grid, first photo spans 2x2 (home preview)
   *  - "area"    = 3-col grid, first photo spans 2x2 (surroundings)
   *  - "even"    = uniform 4-col grid (gallery, simple lists)
   */
  variant?: 'feature' | 'area' | 'even';
};

/**
 * Client-side photo grid with:
 *  - Fade + slide-up reveal as cards enter the viewport (IntersectionObserver)
 *  - Subtle hover zoom
 *  - Full-screen lightbox on click with arrow-key + click navigation
 *
 * Replaces the previous static <Image /> grids on the home page so
 * users can actually click to view photos full-size.
 */
export default function ScrollGallery({ photos, variant = 'feature' }: Props) {
  const [active, setActive] = useState<number | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);

  // Reveal animation — toggle .visible on each card as it enters viewport.
  useEffect(() => {
    const root = containerRef.current;
    if (!root) return;
    const cards = Array.from(root.querySelectorAll<HTMLElement>('[data-reveal]'));
    if (!('IntersectionObserver' in window)) {
      cards.forEach((c) => c.classList.add('visible'));
      return;
    }
    const io = new IntersectionObserver(
      (entries) => {
        entries.forEach((e) => {
          if (e.isIntersecting) {
            e.target.classList.add('visible');
            io.unobserve(e.target);
          }
        });
      },
      { threshold: 0.15, rootMargin: '0px 0px -10% 0px' },
    );
    cards.forEach((c) => io.observe(c));
    return () => io.disconnect();
  }, [photos]);

  const close = useCallback(() => setActive(null), []);
  const next = useCallback(
    () => setActive((i) => (i === null ? null : (i + 1) % photos.length)),
    [photos.length],
  );
  const prev = useCallback(
    () =>
      setActive((i) =>
        i === null ? null : (i - 1 + photos.length) % photos.length,
      ),
    [photos.length],
  );

  return (
    <>
      <div
        ref={containerRef}
        className={
          variant === 'area'
            ? 'grid grid-cols-2 lg:grid-cols-3 gap-3 lg:gap-4'
            : 'grid grid-cols-2 lg:grid-cols-4 gap-3 lg:gap-4'
        }
      >
        {photos.map((p, i) => {
          const featured =
            (variant === 'feature' || variant === 'area') && i === 0;
          return (
            <button
              key={p.src + i}
              type="button"
              data-reveal
              onClick={() => setActive(i)}
              style={{ transitionDelay: `${Math.min(i * 60, 360)}ms` }}
              className={`group relative overflow-hidden rounded-2xl bg-gray-200 cursor-zoom-in opacity-0 translate-y-6 [&.visible]:opacity-100 [&.visible]:translate-y-0 transition-[opacity,transform] duration-700 ease-out ${
                featured
                  ? variant === 'area'
                    ? 'col-span-2 lg:row-span-2 aspect-[4/3] lg:aspect-auto'
                    : 'lg:col-span-2 lg:row-span-2 aspect-[4/3] lg:aspect-auto'
                  : 'aspect-[4/3]'
              }`}
            >
              <Image
                src={p.src}
                alt={p.alt}
                fill
                className="object-cover transition-transform duration-700 group-hover:scale-110"
                sizes={
                  featured
                    ? '(max-width: 1024px) 100vw, 50vw'
                    : '(max-width: 1024px) 50vw, 25vw'
                }
              />
              <span className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/75 to-transparent px-3 pb-2.5 pt-8 text-left text-xs font-medium text-white sm:text-sm">
                {p.alt}
              </span>
            </button>
          );
        })}
      </div>

      {active !== null && (
        <Lightbox photo={photos[active]} index={active} total={photos.length} onClose={close} onNext={next} onPrev={prev} />
      )}
    </>
  );
}
