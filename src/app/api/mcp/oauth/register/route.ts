// Dynamic client registration (RFC 7591) for the voice-assistant connector.
// Stateless: the client_id IS the signed list of redirect URIs, which must
// all be on the allowlist in src/lib/mcp/oauth.ts. Registering grants
// nothing by itself — the owner still has to approve on /mcp/autorizar.
import { NextResponse } from 'next/server';
import { oauthConfigured, redirectAllowed, sign } from '@/lib/mcp/oauth';

const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Content-Type' };

export async function POST(request: Request) {
  if (!oauthConfigured()) {
    return NextResponse.json({ error: 'temporarily_unavailable' }, { status: 503, headers: CORS });
  }
  let body: Record<string, unknown>;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'invalid_client_metadata' }, { status: 400, headers: CORS });
  }
  const uris = Array.isArray(body.redirect_uris) ? body.redirect_uris.filter((u): u is string => typeof u === 'string') : [];
  if (uris.length === 0 || uris.length > 5 || !uris.every(redirectAllowed)) {
    return NextResponse.json(
      { error: 'invalid_redirect_uri', error_description: 'Endereço de retorno não autorizado.' },
      { status: 400, headers: CORS }
    );
  }
  const client_name = typeof body.client_name === 'string' ? body.client_name.slice(0, 80) : undefined;
  const client_id = sign('client', { redirect_uris: uris, client_name, iat: Math.floor(Date.now() / 1000) });
  return NextResponse.json(
    {
      client_id,
      client_id_issued_at: Math.floor(Date.now() / 1000),
      client_name,
      redirect_uris: uris,
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
    },
    { status: 201, headers: CORS }
  );
}

export function OPTIONS() {
  return new Response(null, { status: 204, headers: { ...CORS, 'Access-Control-Allow-Methods': 'POST, OPTIONS' } });
}
