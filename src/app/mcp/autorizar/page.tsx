'use client';

// Approval page for the voice-assistant connector (docs/mcp-villa.md).
// claude.ai sends Bruno here once, when the connector is added. It lives
// outside /admin so the admin layout's login redirect does not drop the
// OAuth parameters; it has its own small login form instead.

import { Suspense, useEffect, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { supabase } from '@/lib/supabase';
import { adminFetch } from '@/lib/admin-fetch';

function Approve() {
  const params = useSearchParams();
  const [session, setSession] = useState<'loading' | 'out' | 'in'>('loading');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [challenge, setChallenge] = useState<string | null>(null);
  const [code, setCode] = useState('');

  useEffect(() => {
    supabase.auth.getSession().then(({ data }) => setSession(data.session ? 'in' : 'out'));
  }, []);

  const clientName = (() => {
    try {
      const id = params.get('client_id') || '';
      const json = JSON.parse(atob(id.split('.')[0].replace(/-/g, '+').replace(/_/g, '/')));
      return typeof json.client_name === 'string' ? json.client_name : 'Claude';
    } catch {
      return 'Claude';
    }
  })();

  async function login(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError('');
    const { error } = await supabase.auth.signInWithPassword({ email, password });
    setBusy(false);
    if (error) setError(error.message);
    else setSession('in');
  }

  async function loginGoogle() {
    setBusy(true);
    setError('');
    // Volta a esta mesma página, com os parâmetros OAuth do conector intactos.
    const { error } = await supabase.auth.signInWithOAuth({
      provider: 'google',
      options: { redirectTo: window.location.href },
    });
    if (error) {
      setBusy(false);
      setError(error.message);
    }
  }

  async function call(payload: Record<string, unknown>) {
    setBusy(true);
    setError('');
    const res = await adminFetch('/api/mcp/oauth/approve', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ query: params.toString(), ...payload }),
    });
    const j = await res.json().catch(() => ({}));
    if (j.redirect) {
      window.location.href = j.redirect;
      return;
    }
    setBusy(false);
    if (j.challenge) {
      setChallenge(j.challenge);
      setCode('');
      return;
    }
    if (j.expired) setChallenge(null);
    setError(j.error || `Erro ${res.status}`);
  }

  const decide = (deny: boolean) => call({ deny });
  const confirm = (e: React.FormEvent) => {
    e.preventDefault();
    if (!busy) call({ challenge, code });
  };

  return (
    <main className="min-h-screen flex items-center justify-center bg-stone-50 px-4">
      <div className="w-full max-w-sm bg-white rounded-2xl shadow-sm border border-stone-200 p-6 space-y-4">
        <h1 className="text-lg font-semibold text-stone-900">Assistente de voz da Villa Solria</h1>
        {session === 'loading' && <p className="text-sm text-stone-500">A verificar sessão…</p>}
        {session === 'out' && (
          <form onSubmit={login} className="space-y-3">
            <p className="text-sm text-stone-600">Entra com a conta do admin para autorizar.</p>
            <button
              type="button"
              onClick={loginGoogle}
              disabled={busy}
              className="w-full border border-stone-300 rounded-lg py-2 text-sm font-medium disabled:opacity-50"
            >
              Entrar com Google
            </button>
            <p className="text-xs text-center text-stone-400">ou com email</p>
            <input
              type="email"
              autoComplete="username"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="Email"
              className="w-full border border-stone-300 rounded-lg px-3 py-2 text-sm"
            />
            <input
              type="password"
              autoComplete="current-password"
              required
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="Palavra-passe"
              className="w-full border border-stone-300 rounded-lg px-3 py-2 text-sm"
            />
            <button disabled={busy} className="w-full bg-stone-900 text-white rounded-lg py-2 text-sm disabled:opacity-50">
              Entrar
            </button>
          </form>
        )}
        {session === 'in' && challenge && (
          <form onSubmit={confirm} className="space-y-3">
            <p className="text-sm text-stone-700">
              Enviei um código para o Telegram da Villa. Escreve-o aqui — vale 5 minutos e só serve uma vez.
            </p>
            <input
              autoFocus
              required
              autoComplete="one-time-code"
              value={code}
              onChange={(e) => setCode(e.target.value)}
              placeholder="VS-XXXX-XXXX"
              className="w-full border border-stone-300 rounded-lg px-3 py-2 text-sm font-mono tracking-wider uppercase"
            />
            <button disabled={busy} className="w-full bg-stone-900 text-white rounded-lg py-2 text-sm disabled:opacity-50">
              Confirmar
            </button>
          </form>
        )}
        {session === 'in' && !challenge && (
          <>
            <p className="text-sm text-stone-700">
              <strong>{clientName}</strong> quer acesso às reservas, disponibilidade, preços, limpezas, contactos de
              hóspedes e mensagens do WhatsApp da Villa.
            </p>
            <p className="text-xs text-stone-500">
              Para cortar o acesso mais tarde: remover o conector no Claude, ou subir{' '}
              <code>mcp_token_version</code> nas definições. Ao carregar em Autorizar chega um código ao Telegram.
            </p>
            <div className="flex gap-2">
              <button
                onClick={() => decide(true)}
                disabled={busy}
                className="flex-1 border border-stone-300 rounded-lg py-2 text-sm disabled:opacity-50"
              >
                Recusar
              </button>
              <button
                onClick={() => decide(false)}
                disabled={busy}
                className="flex-1 bg-stone-900 text-white rounded-lg py-2 text-sm disabled:opacity-50"
              >
                Autorizar
              </button>
            </div>
          </>
        )}
        {error && <p className="text-sm text-red-600">{error}</p>}
      </div>
    </main>
  );
}

export default function Page() {
  return (
    <Suspense>
      <Approve />
    </Suspense>
  );
}
