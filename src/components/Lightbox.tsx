'use client';

import { useEffect } from 'react';
import Image from 'next/image';
import { useTranslations } from 'next-intl';
import { X, ChevronLeft, ChevronRight } from 'lucide-react';

type Props = {
  photo: { src: string; alt: string };
  index: number;
  total: number;
  onClose: () => void;
  onNext: () => void;
  onPrev: () => void;
};

const BUTTON =
  'absolute z-10 flex h-12 w-12 items-center justify-center rounded-full bg-black/60 text-white transition-colors hover:bg-black/80';

/** Full-screen photo, sized for the screen instead of the 2400px original. */
export default function Lightbox({ photo, index, total, onClose, onNext, onPrev }: Props) {
  const t = useTranslations('gallery');

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
      if (e.key === 'ArrowRight') onNext();
      if (e.key === 'ArrowLeft') onPrev();
    };
    window.addEventListener('keydown', onKey);
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      window.removeEventListener('keydown', onKey);
      document.body.style.overflow = overflow;
    };
  }, [onClose, onNext, onPrev]);

  const act = (fn: () => void) => (e: React.MouseEvent) => {
    e.stopPropagation();
    fn();
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={photo.alt}
      className="fixed inset-0 z-[100] bg-black"
      onClick={onClose}
    >
      <div className="absolute inset-x-0 bottom-14 top-4 mx-auto max-w-6xl">
        <Image key={photo.src} src={photo.src} alt={photo.alt} fill sizes="100vw" loading="eager" className="object-contain" />
      </div>
      <button type="button" autoFocus onClick={act(onClose)} aria-label={t('close')} className={`${BUTTON} right-4 top-4`}>
        <X size={22} />
      </button>
      <button type="button" onClick={act(onPrev)} aria-label={t('previous')} className={`${BUTTON} left-3 top-1/2 -translate-y-1/2`}>
        <ChevronLeft size={28} />
      </button>
      <button type="button" onClick={act(onNext)} aria-label={t('next')} className={`${BUTTON} right-3 top-1/2 -translate-y-1/2`}>
        <ChevronRight size={28} />
      </button>
      <p className="absolute inset-x-0 bottom-4 px-4 text-center text-sm font-medium text-white">
        {photo.alt} · {index + 1}/{total}
      </p>
    </div>
  );
}
