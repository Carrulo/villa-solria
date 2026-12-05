// "Casa limpa" from Leonor → Villa (ticket #5, Bruno's yes of 5 Dec 2026).
// Runs on the Mac mini every 5 min (LaunchAgent com.villasolria.leonor).
// Reads ONLY Leonor's conversation in the personal WhatsApp service's local
// database (~/whatsapp-pessoal/dados.db, read-only), decides HERE whether a
// message of hers says the house is clean / handed over, and sends the Villa
// only its time (cleaner_signals, migration 043). The text never leaves.
// Conservative on purpose: anything doubtful counts as "not said" — the
// Villa then asks Bruno instead of sending the guide.
import { DatabaseSync } from 'node:sqlite';
import { homedir } from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const dir = path.dirname(fileURLToPath(import.meta.url));
for (const line of fs.readFileSync(path.join(dir, '.env'), 'utf8').split('\n')) {
  const m = line.match(/^([A-Z_]+)=(.*)$/);
  if (m && !process.env[m[1]]) process.env[m[1]] = m[2];
}

const LEONOR = 'tel:351919891565';
const SINCE_S = 36 * 3600;

const DONE = /\b(limpa|pronta|entregue|terminad[ao]|termin(ei|[aá]mos)|acab(ei|[aá]mos|ad[ao])|despachad[ao]|j[aá] est[aá] (tudo|feito|feita)|tudo (pronto|feito|ok|limpo)|casa (feita|ok))\b/i;
const DOUBT = /\b(n[aã]o|nao|ainda|amanh[aã]|depois|vou|logo|falta|faltam|quase|\?)/i;

export function saysClean(text) {
  const t = (text || '').trim();
  if (!t || t.includes('?')) return false;
  return DONE.test(t) && !DOUBT.test(t);
}

async function main() {
  const local = new DatabaseSync(`${homedir()}/whatsapp-pessoal/dados.db`, { readOnly: true });
  const rows = local
    .prepare("select wa_id, texto, quando from mensagens where pessoa = ? and direcao = 'in' and quando >= ? order by quando")
    .all(LEONOR, Math.floor(Date.now() / 1000) - SINCE_S);
  local.close();
  const hits = rows.filter((r) => saysClean(r.texto));
  if (!hits.length) return;
  const db = new pg.Client({ connectionString: process.env.DATABASE_URL, connectionTimeoutMillis: 15000, ssl: { rejectUnauthorized: false } });
  await db.connect();
  try {
    for (const h of hits) {
      const r = await db.query('insert into cleaner_signals (wa_id, at) values ($1, to_timestamp($2)) on conflict (wa_id) do nothing', [h.wa_id, Number(h.quando)]);
      if (r.rowCount) console.log(new Date().toISOString(), 'sinal casa limpa', new Date(Number(h.quando) * 1000).toISOString());
    }
  } finally {
    await db.end();
  }
}

if (process.argv[2] === 'teste') {
  for (const t of ['Casa limpa', 'Já está tudo pronto', 'Casa entregue 👍', 'Terminei', 'ainda não está limpa', 'Amanhã fica pronta', 'Está limpa?', 'vou limpar agora', 'Bom dia'])
    console.log(saysClean(t) ? 'SIM' : 'não', '—', t);
} else {
  main().catch((e) => {
    console.error(new Date().toISOString(), e.message);
    process.exit(1);
  });
}
