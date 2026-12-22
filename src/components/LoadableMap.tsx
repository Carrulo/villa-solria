'use client';

import { useState } from 'react';
import Image from 'next/image';
import { useTranslations } from 'next-intl';
import { MapPin } from 'lucide-react';

/** A picture of the map until the visitor asks for the real one. */
export default function LoadableMap() {
  const t = useTranslations('location');
  const [live, setLive] = useState(false);

  if (live) {
    return (
      <iframe
        src="https://maps.google.com/maps?q=37.1317,-7.6100&t=&z=17&ie=UTF8&iwloc=&output=embed"
        allowFullScreen
        referrerPolicy="no-referrer-when-downgrade"
        className="block h-[400px] w-full bg-gray-100"
        title="Villa Solria, Cabanas de Tavira"
      />
    );
  }

  return (
    <div className="relative h-[400px] w-full bg-gray-100">
      <Image
        src="/images/map-cabanas.png"
        alt={t('address')}
        fill
        className="object-cover"
        sizes="(max-width: 1024px) 100vw, 66vw"
      />
      <MapPin
        size={44}
        aria-hidden
        className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-full fill-accent text-white drop-shadow-md"
      />
      <div className="absolute inset-x-0 bottom-0 flex flex-row-reverse flex-wrap items-center justify-between gap-3 bg-white/95 p-3">
        <p className="min-w-0 flex-1 text-xs text-gray-700">
          {t('mapNote')} Map ©{' '}
          <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer" className="underline">
            OpenStreetMap
          </a>
        </p>
        <button
          type="button"
          onClick={() => setLive(true)}
          className="min-h-11 rounded-full bg-accent px-5 text-sm font-semibold text-white transition-colors hover:bg-accent-hover"
        >
          {t('loadMap')}
        </button>
      </div>
    </div>
  );
}
