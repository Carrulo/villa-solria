import { getTranslations } from 'next-intl/server';
import FaqList from '@/components/FaqList';
import { money } from '@/lib/format';
import { CLEANING_FEE } from '@/lib/cleaning-fee';
import { pageMetadata } from '@/lib/seo';
import { createServerClient } from '@/lib/supabase-server';

type Props = { params: Promise<{ locale: string }> };

// Cleaning (11) and cancellation (8) come right after check-in: they are what
// people check before paying.
const ORDER = [1, 11, 8, 2, 3, 4, 5, 6, 7, 9, 10];

export async function generateMetadata({ params }: Props) {
  const { locale } = await params;
  const t = await getTranslations({ locale, namespace: 'meta' });
  return pageMetadata(locale, '/faq', t('faqTitle'), t('faqDescription'));
}

export default async function FaqPage({ params }: Props) {
  const { locale } = await params;
  const t = await getTranslations({ locale, namespace: 'faq' });

  // The fee is read from the rates on sale, so the answer cannot drift from
  // what checkout charges.
  const { data } = await createServerClient()
    .from('seasons')
    .select('cleaning_fee')
    .gte('end_date', new Date().toISOString().slice(0, 10))
    .order('start_date')
    .limit(1);
  const cleaningFee = Number(data?.[0]?.cleaning_fee) || CLEANING_FEE;

  const faqs = ORDER.map((n) => ({
    question: t(`q${n}`),
    answer: t(`a${n}`, n === 11 ? { fee: money(cleaningFee, locale) } : undefined),
  }));

  const jsonLd = {
    '@context': 'https://schema.org',
    '@type': 'FAQPage',
    mainEntity: faqs.map((f) => ({
      '@type': 'Question',
      name: f.question,
      acceptedAnswer: { '@type': 'Answer', text: f.answer },
    })),
  };

  return (
    <div className="py-12 lg:py-20">
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd) }} />
      <div className="max-w-3xl mx-auto px-4 sm:px-6 lg:px-8">
        <div className="text-center mb-12">
          <h1 className="text-3xl lg:text-4xl font-bold text-gray-900 mb-4">{t('title')}</h1>
          <p className="text-lg text-gray-600">{t('subtitle')}</p>
        </div>
        <FaqList faqs={faqs} />
      </div>
    </div>
  );
}
