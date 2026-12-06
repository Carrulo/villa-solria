// Villa Solria — WhatsApp sender.
// Polls public.whatsapp_outbox in Supabase and delivers each row from the
// dedicated WhatsApp number linked to this machine (Baileys = WhatsApp Web
// protocol). Nothing listens on the network: Vercel only queues rows.
//
// Pairing: set WA_PAIR_NUMBER=351XXXXXXXXX in .env and restart; the code
// to type in WhatsApp → Dispositivos ligados → Ligar com número de telefone
// appears in status.json and the log. A QR is also written to qr.png.
//
// Since 2026-11-29 it also logs every message this number sends or
// receives into public.whatsapp_messages (migration 035), so the voice
// assistant (/api/mcp) can read conversations. The role can only INSERT
// there. Groups, broadcasts, status updates and channels are skipped.
//
// Since 2026-12-06 (OS tickets #34/#35): attachments received live are kept
// in anexos/ (anexos.mjs) and opened on request (whatsapp_requests); a queued
// message can carry one file from bruno@kontrolsat.com's Drive (drive.mjs,
// read-only token of its own in .drive-token.json — `node drive-ligar.mjs`).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import pino from 'pino';
import QRCode from 'qrcode';
import makeWASocket, {
  Browsers,
  DisconnectReason,
  downloadMediaMessage,
  fetchLatestBaileysVersion,
  fetchLatestWaWebVersion,
  isJidBroadcast,
  isJidGroup,
  isJidStatusBroadcast,
  isPnUser,
  normalizeMessageContent,
  useMultiFileAuthState,
} from '@whiskeysockets/baileys';
import * as A from './anexos.mjs';
import * as D from './drive.mjs';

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
let authState = null;
let closedSince = null;
let lastCode = null;
let failures = 0; // consecutive closes without an open → backoff


async function connect() {
  const { state, saveCreds } = await useMultiFileAuthState(path.join(dir, 'auth'));
  authState = state;
  // Version from web.whatsapp.com itself. fetchLatestBaileysVersion reads a
  // file on GitHub that started answering 404, so it fell back to the
  // version bundled with rc14 and WhatsApp refused it with 405 (1 Dec 12 h,
  // 6 Dec 8 h+ — ticket #9).
  let { version, isLatest } = await fetchLatestWaWebVersion();
  if (!isLatest) ({ version } = await fetchLatestBaileysVersion());
  sock = makeWASocket({ version, auth: state, logger: pino({ level: 'warn' }), browser: Browsers.macOS("Chrome") });
  sock.ev.on('creds.update', saveCreds);
  // Delivery / read receipts for what we sent (ticket #9).
  sock.ev.on('messages.update', (updates) => {
    for (const { key, update } of updates) {
      if (!key?.fromMe || !key.id || typeof update?.status !== 'number' || update.status < 3) continue;
      const col = update.status >= 4 ? 'read_at' : 'delivered_at';
      db.query(`update whatsapp_outbox set ${col} = coalesce(${col}, now())${col === 'read_at' ? ', delivered_at = coalesce(delivered_at, now())' : ''} where wa_msg_id = $1`, [key.id]).catch((e) =>
        log('receipt error', e.message)
      );
    }
  });
  sock.ev.on('messages.upsert', ({ messages, type }) => {
    // Attachments only from what arrives live (never history replay), OS #34.
    for (const m of messages) incoming(m, type === 'notify').catch((e) => log('log error', e.message));
  });
  sock.ev.on('connection.update', async ({ connection, lastDisconnect, qr }) => {
    if (qr) {
      await QRCode.toFile(path.join(dir, 'qr.png'), qr, { width: 512 });
      const number = (process.env.WA_PAIR_NUMBER || '').replace(/\D/g, '');
      if (number && !pairingRequested && !state.creds.registered) {
        pairingRequested = true;
        const code = await sock.requestPairingCode(number);
        log('pairing code:', code);
        status({ state: 'pairing', code, number });
        // For the assistant's whatsapp_ligar (migration 046).
        db.query(`update whatsapp_status set pair_code = $1, pair_code_at = now() where id = 1`, [code]).catch((e) => log('pair code db', e.message));
      } else if (!number) {
        status({ state: 'qr', file: 'qr.png' });
      }
    }
    if (connection === 'open') {
      connected = true;
      closedSince = null;
      lastCode = null;
      failures = 0;
      log('connected as', sock.user?.id);
      status({ state: 'connected', user: sock.user?.id });
      db.query(`update whatsapp_status set state = 'connected', code = null, since = now(), heartbeat_at = now() where id = 1`).catch((e) => log('status db', e.message));
    }
    if (connection === 'close') {
      connected = false;
      const code = lastDisconnect?.error?.output?.statusCode;
      lastCode = code ?? null;
      failures += 1;
      // 5 s, 10 s, 20 s … up to 5 min: don't hammer WhatsApp for hours from
      // the number we are trying to keep (9 176 attempts on 1 and 6 Dec).
      // While waiting to be paired, keep a fresh code coming instead.
      const wait = state.creds.registered ? Math.min(5_000 * 2 ** Math.min(failures - 1, 6), 300_000) : 5_000;
      log('closed', code, `retry in ${Math.round(wait / 1000)}s`);
      status({ state: 'closed', code, since: closedSince || (closedSince = new Date().toISOString()) });
      // Not linked yet: the next socket asks for a fresh pairing code.
      if (!state.creds.registered) pairingRequested = false;
      if (code === DisconnectReason.loggedOut) {
        // Unlinked from the phone: drop the session so the next start pairs again.
        fs.rmSync(path.join(dir, 'auth'), { recursive: true, force: true });
        status({ state: 'logged_out' });
        pairingRequested = false;
      }
      setTimeout(connect, wait);
    }
  });
}

// --- message log ---------------------------------------------------------

const digits = (jid) => (jid || '').split('@')[0].split(':')[0].replace(/\D/g, '') || null;

/** Phone number (digits) behind a chat, also when WhatsApp hides it behind a LID. */
async function phoneOf(key) {
  if (isPnUser(key.remoteJid)) return digits(key.remoteJid);
  if (isPnUser(key.remoteJidAlt)) return digits(key.remoteJidAlt);
  try {
    const pn = await sock.signalRepository?.lidMapping?.getPNForLID(key.remoteJid);
    if (pn) return digits(pn);
  } catch {}
  return null;
}

function describe(message) {
  const c = normalizeMessageContent(message);
  if (!c) return null;
  if (c.protocolMessage || c.senderKeyDistributionMessage && Object.keys(c).length === 1) return null;
  if (c.conversation) return { kind: 'text', body: c.conversation };
  if (c.extendedTextMessage) return { kind: 'text', body: c.extendedTextMessage.text };
  if (c.imageMessage) return { kind: 'image', body: `[imagem]${c.imageMessage.caption ? ' ' + c.imageMessage.caption : ''}` };
  if (c.videoMessage) return { kind: 'video', body: `[vídeo]${c.videoMessage.caption ? ' ' + c.videoMessage.caption : ''}` };
  if (c.audioMessage) return { kind: 'audio', body: c.audioMessage.ptt ? '[mensagem de voz]' : '[áudio]' };
  if (c.documentMessage) return { kind: 'document', body: `[documento ${c.documentMessage.fileName || ''}]`.replace(' ]', ']') };
  if (c.stickerMessage) return { kind: 'sticker', body: '[autocolante]' };
  if (c.locationMessage) return { kind: 'location', body: '[localização]' };
  if (c.contactMessage) return { kind: 'contact', body: `[contacto ${c.contactMessage.displayName || ''}]`.replace(' ]', ']') };
  if (c.reactionMessage) return c.reactionMessage.text ? { kind: 'reaction', body: `[reagiu ${c.reactionMessage.text}]` } : null;
  return { kind: 'other', body: `[${Object.keys(c)[0] || 'mensagem'}]` };
}

/** OS #34: keep a received attachment (live, one-to-one, allowed type, ≤ 16 MB). Never throws. */
async function keepAttachment(m) {
  try {
    const jid = m.key?.remoteJid;
    if (!jid || m.key.fromMe || !m.key.id || !m.message) return null;
    if (isJidGroup(jid) || isJidBroadcast(jid) || isJidStatusBroadcast(jid) || jid.endsWith('@newsletter')) return null;
    const c = normalizeMessageContent(m.message);
    const media = c?.imageMessage || c?.documentMessage || c?.documentWithCaptionMessage?.message?.documentMessage || c?.audioMessage;
    if (!media || !A.tipoDe(media.mimetype) || Number(media.fileLength || 0) > A.MAX_ANEXO) return null;
    const bytes = await downloadMediaMessage(m, 'buffer', {}, { logger: pino({ level: 'warn' }), reuploadRequest: sock.updateMediaMessage });
    const r = await A.guardar(db, dir, { jid, waId: m.key.id, phone: await phoneOf(m.key), mime: media.mimetype, nome: media.fileName || null, bytes });
    if (r) log('attachment kept', r.id, r.kind);
    return r;
  } catch (e) {
    log('attachment error', e?.message);
    return null;
  }
}

async function incoming(m, live) {
  const att = live ? await keepAttachment(m) : null;
  await logMessage(m, att);
}

async function logMessage(m, att = null) {
  const jid = m.key?.remoteJid;
  if (!jid || !m.key.id || !m.message) return;
  if (isJidGroup(jid) || isJidBroadcast(jid) || isJidStatusBroadcast(jid) || jid.endsWith('@newsletter')) return;
  const d = describe(m.message);
  if (!d) return;
  // The number the assistant uses with whatsapp_ler_anexo.
  if (att) d.body = d.body.replace(/^(\[[^\]]*\])/, `$1 (anexo n.º ${att.id})`);
  const ts = Number(m.messageTimestamp) || Math.floor(Date.now() / 1000);
  // No conflict target: the role can INSERT but not SELECT, and naming the
  // arbiter columns would need SELECT on them.
  await db.query(
    `insert into whatsapp_messages (jid, wa_id, phone, direction, push_name, kind, body, sent_at)
     values ($1, $2, $3, $4, $5, $6, $7, to_timestamp($8))
     on conflict do nothing`,
    [jid, m.key.id, await phoneOf(m.key), m.key.fromMe ? 'out' : 'in', m.key.fromMe ? null : m.pushName || null, d.kind, d.body, ts]
  );
}

// State + heartbeat for the watchdog and the assistant (migration 044).
async function heartbeat() {
  const state = connected ? 'connected' : authState && !authState.creds.registered ? 'pairing' : 'closed';
  await db.query(
    `update whatsapp_status set state = $1, code = $2, heartbeat_at = now(),
            since = case when state is distinct from $1 or since is null then coalesce($3::timestamptz, now()) else since end
      where id = 1`,
    [state, connected ? null : lastCode, connected ? null : closedSince]
  );
}

// Commands from the assistant (whatsapp_ligar, migration 046). Exiting is
// enough: launchd (KeepAlive) starts the service again in ≤30 s.
async function commands() {
  const { rows } = await db.query(`select command from whatsapp_status where id = 1`);
  const cmd = rows[0]?.command;
  if (!cmd) return;
  await db.query(`update whatsapp_status set command = null where id = 1`);
  if (cmd === 'restart') {
    log('command: restart');
    process.exit(0);
  }
  if (cmd === 'pair') {
    log('command: pair (drop session, ask for a pairing code)');
    await db.query(`update whatsapp_status set pair_code = null, pair_code_at = null where id = 1`);
    fs.rmSync(path.join(dir, 'auth'), { recursive: true, force: true });
    process.exit(0);
  }
}

let draining = false;
async function drain() {
  // A Drive file can take longer than POLL_MS; never let two runs claim the same row.
  if (draining) return;
  draining = true;
  try {
    await drainOnce();
  } finally {
    draining = false;
  }
}

async function drainOnce() {
  await heartbeat().catch((e) => log('heartbeat error', e.message));
  await commands().catch((e) => log('command error', e.message));
  if (!connected) return;
  // A guest message that waited more than 10 min (the connection was down)
  // may be out of date: hold it; the watchdog tells Bruno, who sends it
  // himself or has the assistant release or cancel it. Alerts and lists to
  // Bruno/Leonor still go (ticket #9).
  await db.query(
    `update whatsapp_outbox set status = 'held', error = 'ficou em fila mais de 10 min (WhatsApp em baixo)'
      where status = 'pending' and copy_owner_label is not null and created_at < now() - interval '10 minutes'`
  );
  // A message queued while the number was unlinked is stale by now; do not
  // deliver yesterday's alert or last week's list the moment it reconnects.
  await db.query(
    `update whatsapp_outbox set status = 'failed', error = 'expirou antes de haver ligação'
      where status = 'pending' and created_at < now() - interval '12 hours'`
  );
  const { rows } = await db.query(
    `update whatsapp_outbox set attempts = attempts + 1
       where id in (select id from whatsapp_outbox where status = 'pending' order by created_at limit 10 for update skip locked)
     returning id, to_phone, body, attempts, drive_id, drive_name, drive_size, drive_md5`
  );
  for (const row of rows) {
    const jid = `${row.to_phone.replace(/\D/g, '')}@s.whatsapp.net`;
    try {
      let content = { text: row.body };
      if (row.drive_id) {
        // OS #35: bytes straight from the Drive; size and md5 must be the ones
        // Bruno saw in step 1, else the row fails (no retry).
        const f = await D.descarregar(row.drive_id, { tamanho: row.drive_size, md5: row.drive_md5 }).catch((e) => {
          throw Object.assign(new Error(`Drive: ${e.message}`), { final: true });
        });
        const caption = row.body ? { caption: row.body } : {};
        content = f.mime.startsWith('image/')
          ? { image: f.bytes, mimetype: f.mime, ...caption }
          : { document: f.bytes, mimetype: f.mime, fileName: f.nome, ...caption };
      }
      const sent = await sock.sendMessage(jid, content).catch((e) => {
        // A file may have gone out even if this threw: never send it twice.
        if (row.drive_id) e.final = true;
        throw e;
      });
      await db.query(`update whatsapp_outbox set status = 'sent', sent_at = now(), error = null, wa_msg_id = $2 where id = $1`, [
        row.id,
        sent?.key?.id || null,
      ]);
      log('sent', row.id, jid);
    } catch (err) {
      const failed = row.attempts >= MAX_ATTEMPTS || err?.final;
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

// OS #34/#35: answers for the assistant (open an attachment, find a Drive
// file), in their own loop so a slow PDF never delays sending or the heartbeat.
let answering = false;
async function answer() {
  if (answering) return;
  answering = true;
  try {
    const { rows } = await db.query(
      `select id, kind, arg from whatsapp_requests where status = 'pending' and created_at > now() - interval '2 minutes' order by id limit 3`
    );
    for (const r of rows) {
      let status = 'done';
      let result;
      try {
        if (r.kind === 'open_attachment') result = { content: await A.abrir(dir, JSON.parse(r.arg)) };
        else if (r.kind === 'drive_lookup') {
          const m = await D.resolver(r.arg);
          result = { id: m.id, name: m.name, mime: m.mimeType, size: Number(m.size), md5: m.md5Checksum, modified: m.modifiedTime };
        } else throw new Error('pedido desconhecido');
      } catch (e) {
        status = 'error';
        result = { error: e instanceof D.DriveErro ? e.message : `Não consegui (${String(e?.message || e).slice(0, 200)}).` };
      }
      await db.query(`update whatsapp_requests set status = $2, result = $3, done_at = now() where id = $1`, [r.id, status, result]);
      log('answered', r.id, r.kind, status);
    }
  } finally {
    answering = false;
  }
}

await connect();
setInterval(() => drain().catch((e) => log('drain error', e.message)), POLL_MS);
setInterval(() => answer().catch((e) => log('answer error', e.message)), 2_000);
setInterval(() => { try { A.limpar(dir, 90); } catch (e) { log('cleanup error', e.message); } }, 6 * 3600_000);
