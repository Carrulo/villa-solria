'use client';

import type { ReactNode } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { dateLabel } from '@/lib/format';
import { useBooking } from './BookingProvider';

/**
 * Opens WhatsApp with a message in the guest's language, carrying the dates
 * and guests they already picked. Always api.whatsapp.com: wa.me decodes the
 * text twice on desktop and mangles anything beyond plain letters.
 */
export default function WhatsAppLink({
  phone,
  className,
  children,
}: {
  phone: string;
  className?: string;
  children: ReactNode;
}) {
  const t = useTranslations('whatsapp');
  const locale = useLocale();
  const { range, guests } = useBooking();
  const text =
    range.checkIn && range.checkOut
      ? t('messageDates', {
          checkIn: dateLabel(range.checkIn, locale),
          checkOut: dateLabel(range.checkOut, locale),
          guests,
        })
      : t('message');

  return (
    <a
      href={`https://api.whatsapp.com/send?phone=${phone.replace(/\D/g, '')}&text=${encodeURIComponent(text)}`}
      target="_blank"
      rel="noopener noreferrer"
      className={className}
    >
      {children}
    </a>
  );
}
