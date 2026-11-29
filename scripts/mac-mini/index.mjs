// Villa Solria — WhatsApp sender.
// Polls public.whatsapp_outbox in Supabase and delivers each row from the
// dedicated WhatsApp number linked to this machine (Baileys = WhatsApp Web
// protocol). Nothing listens on the network: Vercel only queues rows.
//
// Pairing: set WA_PAIR_NUMBER=351XXXXXXXXX in .env and restart; the code
// to type in WhatsApp → Dispositivos ligados → Ligar com número de telefone
// appears in status.json and the log. A QR is also written to qr.png.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import pino from 'pino';
import QRCode from 'qrcode';
import makeWASocket, {
  Browsers,
  DisconnectReason,
  fetchLatestBaileysVersion,
  useMultiFileAuthState,
} from '@whiskeysockets/baileys';

const dir = path.dirname(fileURLToPath(import.meta.url));
for (const line of fs.readFileSync(path.join(dir, '.env'), 'utf8').split('\n')) {
  const m = line.match(/^([A-Z_]+)=(.*)$/);
  if (m && !process.env[m[1]]) process.env[m[1]] = m[2];
}

const POLL_MS = 10_000;
const MAX_ATTEMPTS = 5;
const log = (...a) => console.log(new Date().toISOString(), ...a);
const status = (s) =>
  fs.writeFileSync(path.join(dir, 'status.json'), JSON.stringify({ ...s, at: new Date().toISOString() }, null, 2));

const db = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 2, ssl: { rejectUnauthorized: false } });

let sock = null;
let connected = false;
let pairingRequested = false;

async function connect() {
  const { state, saveCreds } = await useMultiFileAuthState(path.join(dir, 'auth'));
  const { version } = await fetchLatestBaileysVersion();
  sock = makeWASocket({ version, auth: state, logger: pino({ level: 'warn' }), browser: Browsers.macOS("Chrome") });
  sock.ev.on('creds.update', saveCreds);
  sock.ev.on('connection.update', async ({ connection, lastDisconnect, qr }) => {
    if (qr) {
      await QRCode.toFile(path.join(dir, 'qr.png'), qr, { width: 512 });
      const number = (process.env.WA_PAIR_NUMBER || '').replace(/\D/g, '');
      if (number && !pairingRequested && !state.creds.registered) {
        pairingRequested = true;
        const code = await sock.requestPairingCode(number);
        log('pairing code:', code);
        status({ state: 'pairing', code, number });
      } else if (!number) {
        status({ state: 'qr', file: 'qr.png' });
      }
    }
    if (connection === 'open') {
      connected = true;
      log('connected as', sock.user?.id);
      status({ state: 'connected', user: sock.user?.id });
    }
    if (connection === 'close') {
      connected = false;
      const code = lastDisconnect?.error?.output?.statusCode;
      log('closed', code);
      if (code === DisconnectReason.loggedOut) {
        // Unlinked from the phone: drop the session so the next start pairs again.
        fs.rmSync(path.join(dir, 'auth'), { recursive: true, force: true });
        status({ state: 'logged_out' });
        pairingRequested = false;
      }
      setTimeout(connect, 5_000);
    }
  });
}

async function drain() {
  if (!connected) return;
  // A message queued while the number was unlinked is stale by now; do not
  // deliver yesterday's alert or last week's list the moment it reconnects.
  await db.query(
    `update whatsapp_outbox set status = 'failed', error = 'expirou antes de haver ligação'
      where status = 'pending' and created_at < now() - interval '12 hours'`
  );
  const { rows } = await db.query(
    `update whatsapp_outbox set attempts = attempts + 1
       where id in (select id from whatsapp_outbox where status = 'pending' order by created_at limit 10 for update skip locked)
     returning id, to_phone, body, attempts`
  );
  for (const row of rows) {
    const jid = `${row.to_phone.replace(/\D/g, '')}@s.whatsapp.net`;
    try {
      await sock.sendMessage(jid, { text: row.body });
      await db.query(`update whatsapp_outbox set status = 'sent', sent_at = now(), error = null where id = $1`, [row.id]);
      log('sent', row.id, jid);
    } catch (err) {
      const failed = row.attempts >= MAX_ATTEMPTS;
      await db.query(`update whatsapp_outbox set status = $2, error = $3 where id = $1`, [
        row.id,
        failed ? 'failed' : 'pending',
        String(err?.message || err).slice(0, 500),
      ]);
      log('send error', row.id, err?.message);
    }
    await new Promise((r) => setTimeout(r, 1_500));
  }
}

await connect();
setInterval(() => drain().catch((e) => log('drain error', e.message)), POLL_MS);
