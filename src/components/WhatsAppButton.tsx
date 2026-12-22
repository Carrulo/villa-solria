'use client';

import { useTranslations } from 'next-intl';
import { usePathname } from 'next/navigation';
import { MessageCircle } from 'lucide-react';
import WhatsAppLink from './WhatsAppLink';

export default function WhatsAppButton({ phoneNumber = '351960486962' }: { phoneNumber?: string }) {
  const t = useTranslations('whatsapp');
  // On the pricing page a full-width bar sits at the bottom on mobile; the
  // button rides above it. Everywhere else it lines up with the booking pill.
  const aboveBar = usePathname()?.includes('/pricing') ? 'bottom-dock-bar' : 'bottom-dock';

  return (
    <WhatsAppLink
      phone={phoneNumber}
      className={`fixed right-4 z-40 flex h-12 items-center gap-2 rounded-full bg-[#0b7a3e] px-3.5 sm:px-4 text-sm font-semibold text-white shadow-lg transition-colors hover:bg-[#096433] lg:right-6 ${aboveBar}`}
    >
      <MessageCircle size={20} aria-hidden />
      {t('label')}
    </WhatsAppLink>
  );
}
