/**
 * Reads the cleaner's WhatsApp reply to a list of cleanings. Pure (no I/O)
 * so it can be tested on its own. Kept deliberately conservative: the
 * Villa number is linked over WhatsApp Web (Baileys), where interactive
 * buttons are not reliable, so she answers in text — "1" to confirm, or the
 * day she cannot do. Anything that is not clearly one of those marks
 * nothing and goes to Bruno to read.
 */

export type ReplyIntent =
  | { kind: 'confirm' }
  | { kind: 'decline'; dates: string[]; confirmRest: boolean }
  | { kind: 'unclear' };

const fold = (s: string) =>
  s
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '');

/** A whole reply that only says yes: "1", "sim", "ok", "confirmo", 👍 … */
const CONFIRM_ONLY =
  /^(?:1|um|sim|ok|okay|okey|confirmo|confirmado|confirmada|confirmadas|confirmados|esta bem|ta bem|combinado|certo|perfeito|pode ser|tudo certo|sim confirmo|ok confirmo|sim obrigad[oa])$/;
const YES_EMOJI = /^(?:\p{Extended_Pictographic}|️|‍|\p{Emoji_Modifier}|\s)+$/u;
const POSITIVE_EMOJI = /[👍✅👌🙏💪☑✔]/u;

const NEGATIVE = /\b(?:nao|n|nem|impossivel|nao da|nao consigo|nao posso|nao vou|sem possibilidade)\b/;
const CONFIRM_REST = /\b(?:confirmo|ok|sim)\b|(?:as|os) outr[ao]s|resto/;

/**
 * @param text       her message
 * @param candidates the cleaning dates (YYYY-MM-DD) she was asked about
 */
export function parseCleanerReply(text: string, candidates: string[]): ReplyIntent {
  const raw = (text || '').trim();
  if (!raw) return { kind: 'unclear' };

  const t = fold(raw)
    .replace(/[!.,;:?]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim();

  // "combinado, obrigada" — politeness at the end does not change the answer
  const core = t.replace(/[,\s]*(?:obrigad[oa]|obg|bjs|beijinhos|bom dia|boa tarde|boa noite)$/, '').trim();
  if (CONFIRM_ONLY.test(core)) return { kind: 'confirm' };
  if (YES_EMOJI.test(raw) && POSITIVE_EMOJI.test(raw)) return { kind: 'confirm' };

  if (NEGATIVE.test(t)) {
    const dates = matchDates(t, candidates);
    if (dates.length === 0) return { kind: 'unclear' };
    return { kind: 'decline', dates, confirmRest: CONFIRM_REST.test(t) };
  }
  return { kind: 'unclear' };
}

const MONTH_WORDS: Record<string, number> = {
  jan: 1, fev: 2, mar: 3, abr: 4, mai: 5, jun: 6, jul: 7, ago: 8, set: 9, out: 10, nov: 11, dez: 12,
};

/** Day numbers in the text ("24", "24/12", "dia 24 de dezembro") → candidate dates. */
function matchDates(t: string, candidates: string[]): string[] {
  const hits = new Set<string>();
  const re = /\b(\d{1,2})(?:\s*[/.-]\s*(\d{1,2})|\s+de\s+([a-z]{3})[a-z]*)?\b/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(t))) {
    const day = Number(m[1]);
    const month = m[2] ? Number(m[2]) : m[3] ? MONTH_WORDS[m[3]] : undefined;
    if (!day || day > 31) continue;
    for (const c of candidates) {
      const [, cm, cd] = c.split('-').map(Number);
      if (cd === day && (month === undefined || month === cm)) hits.add(c);
    }
  }
  return [...hits].sort();
}
