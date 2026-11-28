/**
 * Where a Booking feed block divides into separate guests.
 *
 * Booking's iCal exports runs of closed nights, so back-to-back guests
 * arrive as one event (Celia 6-8 Dec + Chen 8-9 Dec 2026 → one 6-9 block).
 * The reservation emails say when each guest arrives. Every live arrival
 * strictly inside a block is a turnover; the pieces run from one arrival
 * to the next. Pure, so it can be checked against data already verified
 * by hand in the extranet.
 */

export interface FeedBlock {
  external_ref: string;
  checkin: string; // block start (YYYY-MM-DD)
  checkout: string; // block end, exclusive
}

export interface ChannelReservation {
  channel_ref: string;
  checkin: string;
  checkout: string | null;
  guest_name: string | null;
  num_guests: number | null;
  status: 'confirmed' | 'cancelled';
}

export interface Piece {
  checkin: string;
  checkout: string;
  reservation: ChannelReservation | null; // null: nobody's email names this arrival
  adoptsFeedTask: boolean; // the guest leaving on the block's last day
}

export interface Split {
  block: FeedBlock;
  pieces: Piece[];
}

export function splitBlocks(blocks: FeedBlock[], reservations: ChannelReservation[]): Split[] {
  const live = reservations.filter((r) => r.status === 'confirmed');
  const out: Split[] = [];
  for (const block of blocks) {
    const inside = [...new Set(live.filter((r) => r.checkin > block.checkin && r.checkin < block.checkout).map((r) => r.checkin))].sort();
    if (inside.length === 0) continue;
    const bounds = [block.checkin, ...inside, block.checkout];
    const pieces: Piece[] = [];
    for (let i = 0; i < bounds.length - 1; i++) {
      pieces.push({
        checkin: bounds[i],
        checkout: bounds[i + 1],
        reservation: live.find((r) => r.checkin === bounds[i]) ?? null,
        adoptsFeedTask: i === bounds.length - 2,
      });
    }
    out.push({ block, pieces });
  }
  return out;
}
