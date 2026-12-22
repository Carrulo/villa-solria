import { NextResponse } from 'next/server';

/**
 * EUR→GBP reference rate (European Central Bank, through frankfurter.dev),
 * so British guests see roughly what a stay costs. Indicative only: Stripe
 * always charges in euros. No rate, no conversion — never a stale guess.
 */
export async function GET() {
  try {
    const res = await fetch('https://api.frankfurter.dev/v1/latest?base=EUR&symbols=GBP', {
      next: { revalidate: 43200 },
      signal: AbortSignal.timeout(5000),
    });
    const gbp = Number((await res.json())?.rates?.GBP);
    if (!res.ok || !(gbp > 0.4 && gbp < 1.6)) throw new Error('unexpected rate');
    return NextResponse.json(
      { gbp },
      { headers: { 'Cache-Control': 'public, s-maxage=43200, stale-while-revalidate=86400' } }
    );
  } catch {
    return NextResponse.json({ gbp: null });
  }
}
