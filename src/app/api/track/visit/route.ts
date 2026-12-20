// Regista uma entrada no site (a primeira página carregada), sem cookies:
// origem/UTM, página de entrada e país. Lido pelo trafego_resumo do MCP.
import { NextRequest, NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase-server';
import { cleanAttribution } from '@/lib/attribution';

export const runtime = 'nodejs';

const BOT = /bot|crawl|spider|slurp|preview|headless|lighthouse|facebookexternalhit|whatsapp|telegram/i;

export async function POST(request: NextRequest) {
  const ua = request.headers.get('user-agent') || '';
  if (!ua || BOT.test(ua)) return new NextResponse(null, { status: 204 });
  const body = await request.json().catch(() => null);
  const a = cleanAttribution(body);
  if (!a?.landing_path || a.landing_path.startsWith('/admin') || a.landing_path.startsWith('/cleaning') || a.landing_path.includes('/guia/')) {
    return new NextResponse(null, { status: 204 });
  }
  const country = (request.headers.get('x-vercel-ip-country') || '').slice(0, 2).toUpperCase() || null;
  const { error } = await createServerClient().from('site_visits').insert({ ...a, country });
  if (error) console.error('[track/visit]', error.message);
  return new NextResponse(null, { status: 204 });
}
