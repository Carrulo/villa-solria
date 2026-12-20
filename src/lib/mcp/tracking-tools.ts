// Medição (Meta Pixel + Conversions API + origem das visitas) para o MCP:
// pixel_estado, pixel_definir_id, trafego_resumo. O token da CAPI nunca sai daqui:
// só se diz se existe.

import { createHash, randomBytes } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { sign, spend, verify } from '@/lib/mcp/oauth';
import { sendTelegramNotification } from '@/lib/telegram';
import { invalidateMetaCapiSettings } from '@/lib/meta-capi';
import { originLabel, type Attribution } from '@/lib/attribution';

const lisbon = (iso: string) =>
  new Date(iso).toLocaleString('pt-PT', { timeZone: 'Europe/Lisbon', dateStyle: 'short', timeStyle: 'short' });

async function settingsMap(supabase: SupabaseClient, keys: string[]) {
  const { data } = await supabase.from('settings').select('key, value').in('key', keys);
  const out: Record<string, string> = {};
  for (const r of data || []) out[r.key] = typeof r.value === 'string' ? r.value : String(r.value ?? '');
  return out;
}

// Eventos que o código do site manda (ver Analytics.tsx, BookingForm, booking/success,
// checkout/session, stripe/webhook, track/view-content).
const EVENTS = [
  ['PageView', 'todas as páginas', 'browser'],
  ['ViewContent', 'página da casa (/villa)', 'browser + servidor'],
  ['InitiateCheckout', 'ao avançar para o pagamento', 'browser + servidor'],
  ['Purchase', 'reserva paga (valor em € e referência VS-…)', 'browser + servidor'],
] as const;

export async function toolPixelEstado(supabase: SupabaseClient): Promise<string> {
  const s = await settingsMap(supabase, ['meta_pixel_id', 'meta_capi_token', 'meta_test_event_code']);
  const pixel = s.meta_pixel_id?.trim();
  const capi = !!s.meta_capi_token?.trim();
  const test = s.meta_test_event_code?.trim();

  const since = new Date(Date.now() - 7 * 864e5).toISOString();
  const [{ data: log }, { data: lastTest }, { data: lastChange }] = await Promise.all([
    supabase.from('meta_capi_log').select('event_name, ok, status, created_at, error').gte('created_at', since).order('created_at', { ascending: false }).limit(500),
    supabase.from('meta_capi_log').select('event_name, ok, created_at').eq('test', true).order('created_at', { ascending: false }).limit(1),
    supabase.from('settings_audit').select('old_value, new_value, changed_by, created_at').eq('key', 'meta_pixel_id').order('created_at', { ascending: false }).limit(1),
  ]);

  const lines: string[] = [];
  lines.push(pixel ? `Meta Pixel ACTIVO no site, ID (dataset) ${pixel}.` : 'Meta Pixel DESLIGADO: não há Pixel ID configurado.');
  lines.push('O código só carrega depois de o visitante aceitar cookies de marketing (banner de consentimento).');
  lines.push(
    capi
      ? `Conversions API: ligada (token guardado no servidor, nunca mostrado)${test ? `, em MODO DE TESTE com o código ${test}` : ', em produção (sem código de teste)'}.`
      : 'Conversions API: DESLIGADA (falta o token no servidor).'
  );
  lines.push('Eventos configurados:');
  for (const [name, where, how] of EVENTS) lines.push(`- ${name}: ${where} (${how})`);

  const rows = log || [];
  if (rows.length) {
    const by = new Map<string, { ok: number; err: number; last: string }>();
    for (const r of rows) {
      const e = by.get(r.event_name) || { ok: 0, err: 0, last: r.created_at };
      if (r.ok) e.ok += 1;
      else e.err += 1;
      by.set(r.event_name, e);
    }
    lines.push('Envios à Conversions API nos últimos 7 dias:');
    for (const [name, e] of by) lines.push(`- ${name}: ${e.ok} aceites${e.err ? `, ${e.err} com erro` : ''} (último ${lisbon(e.last)})`);
    const lastErr = rows.find((r) => !r.ok);
    if (lastErr) lines.push(`Último erro: ${lisbon(lastErr.created_at)} ${lastErr.event_name} (HTTP ${lastErr.status ?? '—'}) ${String(lastErr.error || '').slice(0, 160)}`);
  } else {
    lines.push('Nenhum envio à Conversions API nos últimos 7 dias (os envios só começaram a ser registados a 20/12/2026).');
  }
  lines.push(
    lastTest?.[0]
      ? `Último evento de teste: ${lastTest[0].event_name} a ${lisbon(lastTest[0].created_at)} (${lastTest[0].ok ? 'aceite' : 'com erro'}).`
      : 'Último evento de teste: nenhum registado.'
  );
  if (lastChange?.[0]) {
    const c = lastChange[0];
    lines.push(`Pixel ID mudado pela última vez a ${lisbon(c.created_at)} por ${c.changed_by} (${c.old_value || 'vazio'} → ${c.new_value}).`);
  }
  lines.push('Os eventos do browser (Pixel) não passam pelo servidor; para os ver ao vivo usa o Events Manager → Testar eventos.');
  return lines.join('\n');
}

// ---------------------------------------------------------------------------
// pixel_definir_id — dois passos, como as outras ferramentas que mudam coisas.

const CONFIRM_TTL = 600;

function hashArgs(id: string) {
  return createHash('sha256').update(`pixel_definir_id:${id}`).digest('base64url');
}

export async function toolPixelDefinirId(
  supabase: SupabaseClient,
  args: { pixel_id: string; confirmacao?: string },
  who: string
): Promise<string> {
  const id = args.pixel_id.trim();
  if (!/^\d{12,20}$/.test(id)) return 'Pixel ID inválido: são só algarismos (normalmente 15 ou 16). Nada foi mudado.';
  const cur = (await settingsMap(supabase, ['meta_pixel_id'])).meta_pixel_id?.trim() || '';
  if (cur === id) return `O Pixel ID já é ${id}. Nada mudou.`;

  if (!args.confirmacao) {
    const code = sign('confirm', { t: 'pixel_definir_id', h: hashArgs(id), jti: randomBytes(12).toString('base64url'), exp: Math.floor(Date.now() / 1000) + CONFIRM_TTL });
    return (
      `Mudar o Pixel ID do site de ${cur || '(vazio)'} para ${id}.\n` +
      'Efeito: o Pixel do browser e a Conversions API passam a mandar para este dataset em ~1 minuto. ' +
      'Atenção: o token da Conversions API guardado no servidor tem de ter acesso a este dataset; se não tiver, os eventos do servidor falham e aparecem como erro no pixel_estado.' +
      `\n\nNada foi feito ainda. Lê este resumo ao Bruno e só se ele disser que sim, chama a mesma ferramenta com o mesmo pixel_id e confirmacao="${code}".`
    );
  }

  const c = verify<{ t: string; h: string; jti: string }>('confirm', args.confirmacao);
  if (!c || c.t !== 'pixel_definir_id') return 'O código de confirmação não é válido ou expirou (10 minutos). Faz o pedido outra vez sem confirmacao.';
  if (c.h !== hashArgs(id)) return 'O Pixel ID mudou desde o resumo. Faz o pedido outra vez sem confirmacao.';
  if (!(await spend(supabase, `confirm-pixel_definir_id:${c.jti}`))) return 'Este pedido já foi executado. Não repeti.';

  const { error } = await supabase.from('settings').upsert({ key: 'meta_pixel_id', value: id }, { onConflict: 'key' });
  if (error) return `Não consegui gravar: ${error.message}. Nada mudou.`;
  await supabase.from('settings_audit').insert({ key: 'meta_pixel_id', old_value: cur || null, new_value: id, changed_by: who });
  invalidateMetaCapiSettings();
  await sendTelegramNotification(`🤖 *Assistente (${who})*\nPixel ID da Meta mudado: ${cur || 'vazio'} → ${id}`, { secret: true }).catch(() => {});
  return `Feito. O Pixel ID é agora ${id} (antes ${cur || 'vazio'}). Registado em nome de ${who}. Os visitantes novos já carregam este pixel; a Conversions API apanha-o em até 1 minuto.`;
}

// ---------------------------------------------------------------------------
// trafego_resumo

const isoDay = (d: Date) => d.toISOString().slice(0, 10);

export async function toolTrafegoResumo(supabase: SupabaseClient, args: { desde?: string; ate?: string }): Promise<string> {
  const ate = args.ate || isoDay(new Date());
  const desde = args.desde || isoDay(new Date(Date.now() - 29 * 864e5));
  if (desde > ate) return 'A data "desde" é depois de "até".';
  const from = `${desde}T00:00:00+00:00`;
  const to = new Date(new Date(`${ate}T00:00:00Z`).getTime() + 864e5).toISOString();

  const visits: Attribution[] = [];
  for (let page = 0; page < 20; page++) {
    const { data, error } = await supabase
      .from('site_visits')
      .select('utm_source, utm_medium, utm_campaign, utm_content, referrer_host, click_id, country')
      .gte('created_at', from)
      .lt('created_at', to)
      .order('id')
      .range(page * 1000, page * 1000 + 999);
    if (error) throw error;
    visits.push(...((data || []) as Attribution[]));
    if (!data || data.length < 1000) break;
  }

  const { data: bookings, error: bErr } = await supabase
    .from('bookings')
    .select('reference, total_price, pet_deposit, status, created_at, attribution')
    .eq('source', 'website')
    .gte('created_at', from)
    .lt('created_at', to);
  if (bErr) throw bErr;
  const paid = (bookings || []).filter((b) => b.status === 'confirmed');
  const checkouts = (bookings || []).filter((b) => ['confirmed', 'pending_payment', 'cancelled'].includes(b.status) && b.attribution);

  const lines: string[] = [`Tráfego e reservas directas de ${desde} a ${ate}.`];
  const { data: first } = await supabase.from('site_visits').select('created_at').order('id').limit(1);
  if (!first?.[0]) lines.push('Ainda não há visitas registadas (o registo começou a 20/12/2026).');
  else if (first[0].created_at > from) lines.push(`Visitas só registadas desde ${lisbon(first[0].created_at)}.`);

  lines.push(`Visitas (entradas no site, sem cookies): ${visits.length}.`);
  const byOrigin = new Map<string, number>();
  const byCampaign = new Map<string, number>();
  for (const v of visits) {
    const o = originLabel(v);
    byOrigin.set(o, (byOrigin.get(o) || 0) + 1);
    if (v.utm_campaign) {
      const k = `${v.utm_source || '?'} · ${v.utm_campaign}${v.utm_content ? ' · ' + v.utm_content : ''}`;
      byCampaign.set(k, (byCampaign.get(k) || 0) + 1);
    }
  }
  const top = (m: Map<string, number>, n: number) => [...m].sort((a, b) => b[1] - a[1]).slice(0, n);
  if (byOrigin.size) {
    lines.push('Por origem:');
    for (const [k, n] of top(byOrigin, 12)) lines.push(`- ${k}: ${n}`);
  }
  if (byCampaign.size) {
    lines.push('Por campanha (utm_campaign):');
    for (const [k, n] of top(byCampaign, 12)) lines.push(`- ${k}: ${n}`);
  }
  const meta = visits.filter((v) => v.click_id === 'fbclid' || /^(facebook|fb|instagram|ig|meta)$/.test(v.utm_source || '')).length;
  lines.push(`Visitas vindas de anúncios/links Meta (fbclid ou utm_source facebook/instagram/meta): ${meta}.`);

  const value = (b: { total_price: unknown; pet_deposit: unknown }) => (Number(b.total_price) || 0) - (Number(b.pet_deposit) || 0);
  const total = paid.reduce((s, b) => s + value(b), 0);
  lines.push(`Reservas directas pagas criadas no período: ${paid.length}, ${total.toLocaleString('pt-PT', { maximumFractionDigits: 0 })} € (sem cauções).`);
  if (paid.length) {
    const byB = new Map<string, { n: number; v: number }>();
    for (const b of paid) {
      const a = b.attribution as Attribution | null;
      const k = a ? `${originLabel(a)}${a.utm_campaign ? ' · ' + a.utm_campaign : ''}` : 'sem dados de origem (antes de 20/12/2026 ou visita sem registo)';
      const e = byB.get(k) || { n: 0, v: 0 };
      e.n += 1;
      e.v += value(b);
      byB.set(k, e);
    }
    lines.push('Reservas pagas por origem:');
    for (const [k, e] of [...byB].sort((a, b) => b[1].v - a[1].v)) lines.push(`- ${k}: ${e.n} (${Math.round(e.v)} €) `);
  }
  if (checkouts.length) lines.push(`Checkouts iniciados com origem registada: ${checkouts.length} (pagos ${checkouts.filter((b) => b.status === 'confirmed').length}).`);
  lines.push('Para cruzar com a Meta: compara as visitas Meta e as reservas com utm_campaign com o gasto e os resultados no Gestor de Anúncios no mesmo período. As reservas do Booking/Airbnb/VRBO não entram aqui.');
  return lines.join('\n');
}
