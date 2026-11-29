'use client';

// Villa tickets: what needs fixing or improving (migration 037). Bruno
// dictates them by voice through the assistant or types them here; a
// Claude Code session picks the open ones up later.

import { useCallback, useEffect, useState } from 'react';
import { ClipboardList, Plus } from 'lucide-react';
import { adminFetch } from '@/lib/admin-fetch';
import type { Ticket, TicketKind, TicketPriority, TicketStatus } from '@/lib/tickets';

const KIND_LABEL: Record<TicketKind, string> = { problema: 'Problema', melhoria: 'Melhoria', upgrade: 'Upgrade' };
const PRIORITY_STYLE: Record<TicketPriority, string> = {
  urgente: 'bg-red-500/20 text-red-200',
  alta: 'bg-amber-500/20 text-amber-200',
  normal: 'bg-blue-500/15 text-blue-200',
  baixa: 'bg-white/5 text-gray-400',
};
const STATUS_LABEL: Record<TicketStatus, string> = {
  aberto: 'Aberto',
  em_curso: 'Em curso',
  feito: 'Feito',
  descartado: 'Descartado',
};
const FILTERS: { key: 'abertos' | 'feito' | 'todos'; label: string }[] = [
  { key: 'abertos', label: 'Abertos' },
  { key: 'feito', label: 'Feitos' },
  { key: 'todos', label: 'Todos' },
];

export default function AdminTicketsPage() {
  const [tickets, setTickets] = useState<Ticket[]>([]);
  const [filter, setFilter] = useState<'abertos' | 'feito' | 'todos'>('abertos');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [form, setForm] = useState({ title: '', description: '', kind: 'melhoria' as TicketKind, priority: 'normal' as TicketPriority });

  // Bumped to re-fetch after a change.
  const [version, setVersion] = useState(0);
  const load = useCallback(() => setVersion((v) => v + 1), []);

  useEffect(() => {
    let alive = true;
    adminFetch(`/api/tickets?status=${filter}`)
      .then(async (res) => {
        const j = await res.json().catch(() => ({}));
        if (!alive) return;
        if (!res.ok) setError(j.error || 'Erro a carregar');
        else setTickets(j.tickets || []);
        setLoading(false);
      })
      .catch(() => alive && setError('Erro a carregar'));
    return () => {
      alive = false;
    };
  }, [filter, version]);

  async function create(e: React.FormEvent) {
    e.preventDefault();
    const res = await adminFetch('/api/tickets', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(form),
    });
    const j = await res.json().catch(() => ({}));
    if (!res.ok) return setError(j.error || 'Erro');
    setForm({ title: '', description: '', kind: 'melhoria', priority: 'normal' });
    setAdding(false);
    void load();
  }

  async function patch(id: number, body: Record<string, unknown>) {
    const res = await adminFetch('/api/tickets', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id, ...body }),
    });
    if (!res.ok) setError('Não consegui actualizar');
    void load();
  }

  return (
    <div className="p-4 sm:p-6 space-y-6">
      <header className="flex items-center justify-between flex-wrap gap-3">
        <h1 className="text-2xl font-semibold text-white flex items-center gap-2">
          <ClipboardList className="text-amber-300" size={22} /> Tickets da Villa
        </h1>
        <button
          onClick={() => setAdding((v) => !v)}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-amber-500/20 text-amber-200 hover:bg-amber-500/30"
        >
          <Plus size={14} /> Novo
        </button>
      </header>
      <p className="text-xs text-gray-400 -mt-3">
        Problemas, melhorias e upgrades — também se criam a falar com o assistente (&quot;abre um ticket…&quot;).
      </p>

      {adding && (
        <form onSubmit={create} className="bg-[#16213e] rounded-2xl border border-white/5 p-4 space-y-3">
          <input
            required
            value={form.title}
            onChange={(e) => setForm({ ...form, title: e.target.value })}
            placeholder="O que é preciso (título curto)"
            className="w-full bg-black/20 border border-white/10 rounded-lg px-3 py-2 text-sm text-white"
          />
          <textarea
            value={form.description}
            onChange={(e) => setForm({ ...form, description: e.target.value })}
            placeholder="Detalhe (opcional)"
            rows={3}
            className="w-full bg-black/20 border border-white/10 rounded-lg px-3 py-2 text-sm text-white"
          />
          <div className="flex gap-2 flex-wrap">
            <select
              value={form.kind}
              onChange={(e) => setForm({ ...form, kind: e.target.value as TicketKind })}
              className="bg-black/20 border border-white/10 rounded-lg px-2 py-1.5 text-sm text-white"
            >
              {Object.entries(KIND_LABEL).map(([k, l]) => (
                <option key={k} value={k}>{l}</option>
              ))}
            </select>
            <select
              value={form.priority}
              onChange={(e) => setForm({ ...form, priority: e.target.value as TicketPriority })}
              className="bg-black/20 border border-white/10 rounded-lg px-2 py-1.5 text-sm text-white"
            >
              {(['urgente', 'alta', 'normal', 'baixa'] as TicketPriority[]).map((p) => (
                <option key={p} value={p}>{p}</option>
              ))}
            </select>
            <button className="ml-auto px-4 py-1.5 rounded-lg text-sm bg-amber-500 text-black font-medium">Criar</button>
          </div>
        </form>
      )}

      <div className="flex items-center gap-2">
        {FILTERS.map((f) => (
          <button
            key={f.key}
            onClick={() => {
              if (f.key === filter) return;
              setLoading(true);
              setFilter(f.key);
            }}
            className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-colors ${
              filter === f.key ? 'bg-amber-500/20 text-amber-200' : 'bg-white/5 text-gray-400 hover:text-gray-200'
            }`}
          >
            {f.label}
          </button>
        ))}
      </div>

      {error && <div className="px-4 py-2 rounded-lg bg-red-500/20 text-red-200 text-sm">{error}</div>}

      {loading ? (
        <div className="text-gray-400 text-sm">A carregar…</div>
      ) : tickets.length === 0 ? (
        <div className="bg-[#16213e] rounded-2xl border border-white/5 p-8 text-center text-gray-500 text-sm">
          Nada por aqui.
        </div>
      ) : (
        <div className="space-y-3">
          {tickets.map((t) => (
            <div key={t.id} className="bg-[#16213e] rounded-2xl border border-white/5 p-4 sm:p-5 space-y-2">
              <div className="flex items-start justify-between gap-3 flex-wrap">
                <div className="min-w-0">
                  <p className="text-sm font-semibold text-white">
                    <span className="text-gray-500 font-mono mr-2">#{t.id}</span>
                    {t.title}
                  </p>
                  <p className="text-[11px] text-gray-500 mt-0.5">
                    {KIND_LABEL[t.kind]} · {t.origin === 'voz' ? 'por voz' : t.origin} ·{' '}
                    {new Date(t.created_at).toLocaleDateString('pt-PT')}
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <span className={`px-2 py-0.5 rounded text-[11px] ${PRIORITY_STYLE[t.priority]}`}>{t.priority}</span>
                  <select
                    value={t.status}
                    onChange={(e) => patch(t.id, { status: e.target.value })}
                    className="bg-black/20 border border-white/10 rounded-lg px-2 py-1 text-xs text-white"
                  >
                    {Object.entries(STATUS_LABEL).map(([k, l]) => (
                      <option key={k} value={k}>{l}</option>
                    ))}
                  </select>
                </div>
              </div>
              {t.description && <p className="text-sm text-gray-300 whitespace-pre-line">{t.description}</p>}
              {t.notes && <p className="text-xs text-gray-400 whitespace-pre-line border-t border-white/5 pt-2">{t.notes}</p>}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
