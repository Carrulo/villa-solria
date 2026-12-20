'use client';

// «Entrar com Google» para o admin (20/12/2026).
//
// Usa o botão da própria Google (Google Identity Services): a Google devolve um
// token de identidade e o Supabase confirma-o com signInWithIdToken. Assim o
// Supabase só precisa do ID do cliente (público), nunca do segredo.
//
// Os registos públicos estão fechados no Supabase (disable_signup), por isso
// uma conta Google sem utilizador já criado é recusada.

import { useEffect, useRef } from 'react';
import { supabase } from '@/lib/supabase';

// ID do cliente OAuth «Villa Solria - login admin (Supabase)». Não é segredo.
const CLIENT_ID =
  process.env.NEXT_PUBLIC_GOOGLE_CLIENT_ID ||
  '616759790568-q0b5kvkgvotvscma95npk5d15iamj3k7.apps.googleusercontent.com';

const GSI_SRC = 'https://accounts.google.com/gsi/client';

interface GoogleId {
  initialize(opts: {
    client_id: string;
    nonce: string;
    callback: (resp: { credential: string }) => void;
    use_fedcm_for_prompt?: boolean;
  }): void;
  renderButton(el: HTMLElement, opts: Record<string, unknown>): void;
}

declare global {
  interface Window {
    google?: { accounts?: { id?: GoogleId } };
  }
}

async function sha256Hex(text: string): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(buf))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function mensagem(erro: string): string {
  if (/signup|not allowed/i.test(erro)) return 'Esta conta Google não tem acesso ao painel.';
  return erro;
}

export default function GoogleSignIn({
  onSignedIn,
  onError,
  theme = 'filled_black',
}: {
  onSignedIn: () => void;
  onError: (msg: string) => void;
  theme?: 'filled_black' | 'outline' | 'filled_blue';
}) {
  const ref = useRef<HTMLDivElement>(null);
  // As funções do pai mudam a cada render; o botão só é montado uma vez.
  const cb = useRef({ onSignedIn, onError });
  useEffect(() => {
    cb.current = { onSignedIn, onError };
  }, [onSignedIn, onError]);

  useEffect(() => {
    let cancelado = false;
    const nonce = crypto.randomUUID() + crypto.randomUUID();

    const montar = async () => {
      const gid = window.google?.accounts?.id;
      if (cancelado || !gid || !ref.current) return;
      gid.initialize({
        client_id: CLIENT_ID,
        nonce: await sha256Hex(nonce),
        use_fedcm_for_prompt: true,
        callback: async ({ credential }) => {
          const { error } = await supabase.auth.signInWithIdToken({
            provider: 'google',
            token: credential,
            nonce,
          });
          if (error) cb.current.onError(mensagem(error.message));
          else cb.current.onSignedIn();
        },
      });
      gid.renderButton(ref.current, {
        theme,
        size: 'large',
        text: 'signin_with',
        shape: 'pill',
        width: 320,
        locale: 'pt-PT',
      });
    };

    if (window.google?.accounts?.id) {
      montar();
    } else {
      let s = document.querySelector<HTMLScriptElement>(`script[src="${GSI_SRC}"]`);
      if (!s) {
        s = document.createElement('script');
        s.src = GSI_SRC;
        s.async = true;
        document.head.appendChild(s);
      }
      s.addEventListener('load', montar);
      s.addEventListener('error', () => cb.current.onError('Não foi possível carregar o login da Google.'));
    }
    return () => {
      cancelado = true;
    };
  }, [theme]);

  return <div ref={ref} className="flex justify-center min-h-[44px]" />;
}
