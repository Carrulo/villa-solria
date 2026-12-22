import { getTranslations } from 'next-intl/server';
import GalleryGrid from '@/components/GalleryGrid';
import { photoCaption, sortPhotos } from '@/lib/photos';
import { pageMetadata } from '@/lib/seo';
import { getPhotoUrl, type Photo } from '@/lib/supabase';
import { createServerClient } from '@/lib/supabase-server';

type Props = { params: Promise<{ locale: string }> };

export async function generateMetadata({ params }: Props) {
  const { locale } = await params;
  const t = await getTranslations({ locale, namespace: 'meta' });
  return pageMetadata(locale, '/gallery', t('galleryTitle'), t('galleryDescription'));
}

export default async function GalleryPage({ params }: Props) {
  const { locale } = await params;
  const t = await getTranslations({ locale, namespace: 'gallery' });
  const { data } = await createServerClient().from('photos').select('*').eq('is_visible', true);
  const photos = sortPhotos((data || []) as Photo[]).map((p) => ({
    id: p.id,
    src: getPhotoUrl(p),
    alt: photoCaption(p, t as never),
    category: p.category,
  }));

  return (
    <div className="py-12 lg:py-20">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
        <div className="text-center mb-8">
          <h1 className="text-3xl lg:text-4xl font-bold text-gray-900 mb-4">{t('title')}</h1>
          <p className="text-lg text-gray-600">{t('subtitle')}</p>
        </div>
        <GalleryGrid photos={photos} />
      </div>
    </div>
  );
}
