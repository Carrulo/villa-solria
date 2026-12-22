import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase-server';
import { sortPhotos } from '@/lib/photos';
import type { Photo } from '@/lib/supabase';

export async function GET() {
  try {
    const supabase = createServerClient();

    const { data, error } = await supabase
      .from('photos')
      .select('*')
      .eq('is_visible', true)
      .order('sort_order', { ascending: true });

    if (error) {
      console.error('Photos fetch error:', error);
      return NextResponse.json({ error: 'Failed to fetch photos' }, { status: 500 });
    }

    return NextResponse.json(sortPhotos((data || []) as Photo[]));
  } catch (err) {
    console.error('Photos API error:', err);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}
