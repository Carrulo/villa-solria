// Reads Booking reservation emails from carrulo@msn.com (Graph, Mail.Read
// only) and records what they say in channel_reservations. Never touches the
// mailbox and never stores email bodies. Run every 10 min by LaunchAgent
// com.villasolria.mail. Reconciling into bookings happens on Vercel
// (/api/cron/channel-reconcile).
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";

const dir = path.dirname(fileURLToPath(import.meta.url));
for (const line of fs.readFileSync(path.join(dir, ".env"), "utf8").split("\n")) {
  const m = line.match(/^([A-Z_]+)=(.*)$/);
  if (m && !process.env[m[1]]) process.env[m[1]] = m[2];
}
const CLIENT_ID = "8a49b946-f3c5-4c6e-9fe9-42f01f9ad380";
const SCOPE = "https://graph.microsoft.com/Mail.Read offline_access";
const TOKEN_FILE = path.join(dir, "ms-token.json");
const STATE_FILE = path.join(dir, "mail-state.json");
const ALERT_FILE = path.join(dir, "mail-alert.json");
const ALERT_EVERY_MS = 6 * 3600 * 1000;
const BACKFILL_FROM = "2026-04-01T00:00:00Z";
const log = (...a) => console.log(new Date().toISOString(), ...a);

async function accessToken() {
  const saved = JSON.parse(fs.readFileSync(TOKEN_FILE, "utf8"));
  const r = await fetch("https://login.microsoftonline.com/consumers/oauth2/v2.0/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "refresh_token", client_id: CLIENT_ID, refresh_token: saved.refresh_token, scope: SCOPE }),
  }).then((x) => x.json());
  if (!r.access_token) throw new Error(`token: ${r.error} ${r.error_description || ""}`.slice(0, 300));
  if (r.refresh_token && r.refresh_token !== saved.refresh_token) {
    fs.writeFileSync(TOKEN_FILE, JSON.stringify({ ...saved, refresh_token: r.refresh_token, at: new Date().toISOString() }), { mode: 0o600 });
  }
  return r.access_token;
}

async function graph(token, url, text = false) {
  const headers = { Authorization: `Bearer ${token}` };
  if (text) headers.Prefer = 'outlook.body-content-type="text"';
  const r = await fetch(url.startsWith("http") ? url : `https://graph.microsoft.com/v1.0${url}`, { headers });
  if (!r.ok) throw new Error(`graph ${r.status}: ${(await r.text()).slice(0, 200)}`);
  return r.json();
}

const MONTHS = { jan: 1, fev: 2, mar: 3, abr: 4, mai: 5, jun: 6, jul: 7, ago: 8, set: 9, out: 10, nov: 11, dez: 12 };
function ptDate(s) {
  const m = (s || "").match(/(\d{1,2}) de ([a-zç]+)\.? de (\d{4})/i);
  if (!m) return null;
  const mon = MONTHS[m[2].toLowerCase().slice(0, 3)];
  if (!mon) return null;
  return `${m[3]}-${String(mon).padStart(2, "0")}-${m[1].padStart(2, "0")}`;
}

// Airbnb writes dates without a year ("28 de set."): take the first
// occurrence on or after the email's own date (a week of slack for
// emails about stays that just started).
function dayMonth(s, refIso, notBefore) {
  const m = (s || "").match(/(\d{1,2}) de ([a-zç]+)\.?(?: de (\d{4}))?/i);
  if (!m) return null;
  const mon = MONTHS[m[2].toLowerCase().slice(0, 3)];
  if (!mon) return null;
  const mk = (y) => `${y}-${String(mon).padStart(2, "0")}-${m[1].padStart(2, "0")}`;
  if (m[3]) return mk(m[3]);
  const floor = notBefore || new Date(Date.parse(refIso) - 7 * 86400000).toISOString().slice(0, 10);
  let y = Number(refIso.slice(0, 4));
  while (mk(y) < floor) y++;
  return mk(y);
}
// "5 adultos, 1 bebê" → 5; "2 adultos, 0 crianças" → 2. Babies sleep in the cot.
function headCount(s) {
  const a = (s || "").match(/(\d+)\s*adult/i);
  const c = (s || "").match(/(\d+)\s*crian/i);
  return a ? Number(a[1]) + (c ? Number(c[1]) : 0) : null;
}
const field = (body, label) => {
  // Label alone at the start of a line: "informações de check-in" mid-sentence must not match.
  const m = body.match(new RegExp("(?:^|\\n)[ \\t]*" + label + "[ \\t]*:?[ \\t]*\\n\\s*([^\\n]+)", "i"));
  return m ? m[1].trim() : null;
};
async function bodyText(token, id) {
  const full = await graph(token, `/me/messages/${id}?$select=body`, true);
  return (full.body?.content || "").replace(/\r/g, "").replace(/\n\s*\n/g, "\n");
}
// "491638521782" / "+49 163 852…": digits only, with country code. Too short = none.
function phoneOf(raw) {
  let d = String(raw || "").replace(/\D/g, "");
  if (d.startsWith("00")) d = d.slice(2);
  return d.length >= 8 ? `+${d}` : null;
}

async function upsert(db, r, at) {
  await db.query(
    `insert into channel_reservations (source, channel_ref, checkin, checkout, guest_name, num_guests, status, last_subject, updated_at, guest_phone)
     values ($1, $2, $3, $4, $5, $6, coalesce($7, 'confirmed'), $8, $9, $10)
     on conflict (source, channel_ref) do update set
       checkin    = coalesce(excluded.checkin, channel_reservations.checkin),
       checkout   = coalesce(excluded.checkout, channel_reservations.checkout),
       guest_name = coalesce(excluded.guest_name, channel_reservations.guest_name),
       num_guests = coalesce(excluded.num_guests, channel_reservations.num_guests),
       guest_phone = coalesce(excluded.guest_phone, channel_reservations.guest_phone),
       status     = case when $7 is not null and channel_reservations.updated_at <= excluded.updated_at
                         then excluded.status else channel_reservations.status end,
       last_subject = coalesce(excluded.last_subject, channel_reservations.last_subject),
       updated_at = greatest(channel_reservations.updated_at, excluded.updated_at)`,
    [r.source, r.ref, r.checkin, r.checkout || null, r.name || null, r.guests ?? null, r.status || null, r.subject ? r.subject.slice(0, 200) : null, at, r.phone || null]
  );
}

// Booking signs its mail; a spoofed From fails DMARC. Only trust what passes.
async function authentic(token, id, domain) {
  const m = await graph(token, `/me/messages/${id}?$select=internetMessageHeaders`);
  const ar = (m.internetMessageHeaders || [])
    .filter((h) => /^authentication-results$/i.test(h.name))
    .map((h) => h.value.toLowerCase())
    .join(" ");
  return ar.includes("dmarc=pass") && ar.includes(domain);
}

const BOOKING_SUBJECT = /^Booking\.com - (.+?) \((\d{6,12}), [^,]+, (\d{1,2} de [a-zç]+ de \d{4})\)/i;

async function main() {
  const db = new pg.Client({ connectionString: process.env.DATABASE_URL, connectionTimeoutMillis: 15000 });
  await db.connect();
  const alerts = [];
  const counts = { seen: 0, booking: 0, guest: 0, skipped: 0 };
  try {
    const token = await accessToken();
    const state = fs.existsSync(STATE_FILE) ? JSON.parse(fs.readFileSync(STATE_FILE, "utf8")) : { since: BACKFILL_FROM };
    let url = `/me/messages?$filter=receivedDateTime ge ${state.since}&$orderby=receivedDateTime asc&$top=100&$select=id,subject,from,receivedDateTime`;
    let last = state.since;
    while (url) {
      const page = await graph(token, url);
      for (const msg of page.value || []) {
        counts.seen++;
        last = msg.receivedDateTime;
        const from = (msg.from?.emailAddress?.address || "").toLowerCase();
        const subject = msg.subject || "";

        if (from === "noreply@booking.com" && subject.startsWith("Booking.com - ")) {
          const m = subject.match(BOOKING_SUBJECT);
          if (!m) continue; // sign-in alerts, invoices, password mails
          const kind = /cancelad/i.test(m[1]) ? "cancelled" : /nova reserva/i.test(m[1]) ? "confirmed" : null;
          if (!kind) { alerts.push(`Email do Booking que não sei ler: "${subject}"`); continue; }
          if (!(await authentic(token, msg.id, "booking.com"))) { counts.skipped++; alerts.push(`Email "Booking" sem DMARC válido, ignorado: "${subject}"`); continue; }
          const checkin = ptDate(m[3]);
          if (!checkin) { alerts.push(`Data ilegível: "${subject}"`); continue; }
          await db.query(
            `insert into channel_reservations (source, channel_ref, checkin, status, last_subject, updated_at)
             values ('booking', $1, $2, $3, $4, $5)
             on conflict (source, channel_ref) do update
               set checkin = excluded.checkin, status = excluded.status,
                   last_subject = excluded.last_subject, updated_at = excluded.updated_at
             where channel_reservations.updated_at <= excluded.updated_at`,
            [m[2], checkin, kind, subject.slice(0, 200), msg.receivedDateTime]
          );
          counts.booking++;
          continue;
        }

        if (from === "automated@airbnb.com") {
          const conf = subject.match(/^Reserva confirmada - (.+?) chega em /i);
          const canc = subject.match(/^Cancelado: reserva (HM[A-Z0-9]{6,12}) de (.+?)\s*[\u2010-\u2015-]\s*(\d.+)$/i);
          if (!conf && !canc) {
            if (/HM[A-Z0-9]{8}/.test(subject) && !/^Recusado:/i.test(subject)) alerts.push(`Email do Airbnb que não sei ler: "${subject}"`);
            continue;
          }
          if (!(await authentic(token, msg.id, "airbnb.com"))) { counts.skipped++; alerts.push(`Email "Airbnb" sem DMARC válido, ignorado: "${subject}"`); continue; }
          if (canc) {
            const checkin = dayMonth(canc[2], msg.receivedDateTime);
            if (!checkin) { alerts.push(`Data ilegível: "${subject}"`); continue; }
            await upsert(db, { source: "airbnb", ref: canc[1], checkin, status: "cancelled", subject }, msg.receivedDateTime);
          } else {
            const body = await bodyText(token, msg.id);
            const ref = (body.match(/C[óo]digo de confirma[çc][ãa]o\s*\n?\s*(HM[A-Z0-9]{6,12})/i) || [])[1];
            const checkin = dayMonth(field(body, "Check-in"), msg.receivedDateTime);
            const checkout = checkin ? dayMonth(field(body, "Checkout"), msg.receivedDateTime, checkin) : null;
            if (!ref || !checkin) { alerts.push(`Reserva Airbnb sem código ou data: "${subject}"`); continue; }
            await upsert(db, { source: "airbnb", ref, checkin, checkout, name: conf[1].trim(), guests: headCount(field(body, "Hóspedes")), status: "confirmed", subject }, msg.receivedDateTime);
          }
          counts.airbnb = (counts.airbnb || 0) + 1;
          continue;
        }

        if (from === "sender@messages.homeaway.com" || from.endsWith("@vrbo.com") && /reserva|cancel/i.test(subject)) {
          const conf = subject.match(/^Reserva (?:Imediata |confirmada )?de (.+?): (\d{1,2})\/(\d{1,2})(?:\/(\d{4}))? - (\d{1,2})\/(\d{1,2})\/(\d{4})/i);
          const cancelled = /cancel/i.test(subject);
          if (!conf && !cancelled) continue; // guest chat, reviews, newsletters
          if (!(await authentic(token, msg.id, "homeaway.com")) && !(await authentic(token, msg.id, "vrbo.com"))) { counts.skipped++; alerts.push(`Email "VRBO" sem DMARC válido, ignorado: "${subject}"`); continue; }
          const body = await bodyText(token, msg.id);
          const ref = (body.match(/N[úu]mero de Reserva\s*\n?\s*(HA-[A-Z0-9]+)/i) || body.match(/\b(HA-[A-Z0-9]{5,})\b/) || [])[1];
          if (!ref) { alerts.push(`Email do VRBO sem número de reserva: "${subject}"`); continue; }
          if (conf) {
            const [, name, d1, m1, y1, d2, m2, y2] = conf;
            const yIn = y1 || (Number(m1) > Number(m2) ? Number(y2) - 1 : y2);
            const iso = (y, m, d) => `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
            await upsert(db, { source: "vrbo", ref, checkin: iso(yIn, m1, d1), checkout: iso(y2, m2, d2), name: name.trim(), guests: headCount(field(body, "Hóspedes")), phone: phoneOf(field(body, "Telefone do viajante")), status: cancelled ? "cancelled" : "confirmed", subject }, msg.receivedDateTime);
          } else {
            // No cancellation seen yet to learn the format from: record it if
            // we already know the reservation, otherwise ask the owner.
            const known = await db.query(`select 1 from channel_reservations where source = 'vrbo' and channel_ref = $1`, [ref]);
            if (known.rowCount) await db.query(`update channel_reservations set status = 'cancelled', last_subject = $2, updated_at = $3 where source = 'vrbo' and channel_ref = $1`, [ref, subject.slice(0, 200), msg.receivedDateTime]);
            alerts.push(`VRBO: cancelamento ${ref} — "${subject}" (formato novo, confirma no VRBO)`);
          }
          counts.vrbo = (counts.vrbo || 0) + 1;
          continue;
        }

        const g = from.match(/^(\d{6,12})-[^@]*@guest\.booking\.com$/);
        if (g) {
          if (!(await authentic(token, msg.id, "booking.com"))) { counts.skipped++; continue; }
          const full = await graph(token, `/me/messages/${msg.id}?$select=body`, true);
          const body = (full.body?.content || "").replace(/\r/g, "");
          const field = (label) => {
            const m = body.match(new RegExp(label + "\\s*:?\\s*\\n?\\s*([^\\n]+)", "i"));
            return m ? m[1].trim() : null;
          };
          const name = field("Nome do hóspede:");
          const checkin = ptDate(field("Check-in:"));
          const checkout = ptDate(field("Check-out:"));
          const guests = parseInt(field("Total de hóspedes:") || "", 10);
          if (!checkin) continue;
          await db.query(
            `insert into channel_reservations (source, channel_ref, checkin, checkout, guest_name, num_guests, updated_at)
             values ('booking', $1, $2, $3, $4, $5, now())
             on conflict (source, channel_ref) do update
               set checkout = coalesce(excluded.checkout, channel_reservations.checkout),
                   guest_name = coalesce(excluded.guest_name, channel_reservations.guest_name),
                   num_guests = coalesce(excluded.num_guests, channel_reservations.num_guests)`,
            [g[1], checkin, checkout, name, Number.isFinite(guests) ? guests : null]
          );
          counts.guest++;
        }
      }
      url = page["@odata.nextLink"] || null;
    }
    fs.writeFileSync(STATE_FILE, JSON.stringify({ since: last }));
  } catch (e) {
    alerts.push(`Leitor de emails falhou: ${String(e.message || e).slice(0, 200)}`);
  }
  const ok = !alerts.some((a) => a.startsWith("Leitor de emails falhou"));
  await db.query(
    `insert into service_heartbeats (name, beat_at, detail) values ('mail-reader', now(), $1)
     on conflict (name) do update set ${ok ? "beat_at = now()," : ""} detail = excluded.detail`,
    [JSON.stringify({ ...counts, alerts })]
  );
  // A failure repeats on every run until someone fixes it: warn once, then every 6 h.
  let toSend = alerts;
  if (ok) {
    fs.rmSync(ALERT_FILE, { force: true });
  } else {
    let lastAt = 0;
    try { lastAt = JSON.parse(fs.readFileSync(ALERT_FILE, "utf8")).at || 0; } catch {}
    if (Date.now() - lastAt < ALERT_EVERY_MS) toSend = alerts.filter((a) => !a.startsWith("Leitor de emails falhou"));
    else fs.writeFileSync(ALERT_FILE, JSON.stringify({ at: Date.now() }));
  }
  if (toSend.length && process.env.OWNER_WHATSAPP) {
    await db.query(`insert into whatsapp_outbox (to_phone, body) values ($1, $2)`,
      [process.env.OWNER_WHATSAPP, "⚠️ Villa Solria — emails das plataformas\n\n" + toSend.join("\n")]);
  }
  log(JSON.stringify(counts), alerts.length ? alerts : "");
  await db.end();
}
main().catch((e) => { console.error(e); process.exit(1); });
