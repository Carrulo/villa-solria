import type { NextConfig } from "next";
import createNextIntlPlugin from 'next-intl/plugin';

const withNextIntl = createNextIntlPlugin('./src/i18n/request.ts');

const NOINDEX = [{ key: 'X-Robots-Tag', value: 'noindex, nofollow' }];

const nextConfig: NextConfig = {
  async headers() {
    // Private or transactional pages. The guide is reached by a tokenised
    // link shared over WhatsApp and must never end up in a search index.
    return [
      { source: '/admin/:path*', headers: NOINDEX },
      { source: '/admin', headers: NOINDEX },
      { source: '/cleaning/:path*', headers: NOINDEX },
      { source: '/guia/:path*', headers: NOINDEX },
      { source: '/:locale(en|es|de)/guia/:path*', headers: NOINDEX },
      { source: '/avaliar/:path*', headers: NOINDEX },
      { source: '/:locale(en|es|de)/avaliar/:path*', headers: NOINDEX },
      { source: '/booking/:path*', headers: NOINDEX },
      { source: '/:locale(en|es|de)/booking/:path*', headers: NOINDEX },
      // OAuth approval for the voice assistant: never inside someone
      // else's frame, or a click on "Autorizar" could be stolen.
      {
        source: '/mcp/:path*',
        headers: [
          ...NOINDEX,
          { key: 'X-Frame-Options', value: 'DENY' },
          { key: 'Content-Security-Policy', value: "frame-ancestors 'none'" },
        ],
      },
    ];
  },
  images: {
    // Allow Vercel's image CDN to fetch + resize + WebP/AVIF + cache
    // photos served from Supabase Storage. Without this they'd have
    // to be marked unoptimized and skip the CDN entirely.
    remotePatterns: [
      {
        protocol: 'https',
        hostname: 'esqkhahcifdtthnvlyos.supabase.co',
        pathname: '/storage/v1/object/public/**',
      },
    ],
    formats: ['image/avif', 'image/webp'],
    // 1 year — Vercel keeps optimized variants until the source URL changes
    minimumCacheTTL: 31536000,
  },
};

export default withNextIntl(nextConfig);
