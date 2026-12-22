import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase-server';
import { loadOccupiedNights } from '@/lib/occupied-nights';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function GET() {
  try {
    const today = new Date().toISOString().slice(0, 10);
    const { dates, openUntil, error } = await loadOccupiedNights(createServerClient(), today);

    if (error) {
      console.error('blocked-dates fetch error:', error);
      return NextResponse.json({ error: 'Failed to fetch blocked dates' }, { status: 500 });
    }

    return NextResponse.json({ dates, openUntil }, {
      headers: {
        'Cache-Control': 'public, s-maxage=300, stale-while-revalidate=600',
      },
    });
  } catch (err) {
    console.error('blocked-dates API error:', err);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}
