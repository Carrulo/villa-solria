// ViewContent do lado do servidor (Conversions API), com o mesmo event_id que o
// browser mandou ao Pixel. Só é chamado pelo browser quando o Pixel carregou,
// ou seja, com consentimento de marketing.
import { NextRequest, NextResponse } from 'next/server';
import { sendMetaEvent, extractClientContext } from '@/lib/meta-capi';

export const runtime = 'nodejs';

export async function POST(request: NextRequest) {
  const body = await request.json().catch(() => null);
  const eventId = typeof body?.eventId === 'string' && /^vc_[A-Za-z0-9_-]{8,40}$/.test(body.eventId) ? body.eventId : null;
  if (!eventId) return new NextResponse(null, { status: 400 });
  const ctx = extractClientContext(request);
  const url = typeof body?.url === 'string' && body.url.startsWith('https://villasolria.com') ? body.url.slice(0, 300) : undefined;
  await sendMetaEvent(
    'ViewContent',
    { clientIp: ctx.clientIp, userAgent: ctx.userAgent, fbp: ctx.fbp, fbc: ctx.fbc },
    { contentName: 'Villa Solria', contentCategory: 'vacation_rental', contentIds: ['villa-solria'], currency: 'EUR' },
    { eventId, eventSourceUrl: url }
  );
  return new NextResponse(null, { status: 204 });
}
