// RFC 9728 metadata for /api/mcp: which authorization server issues its
// tokens. Served at both /.well-known/oauth-protected-resource and
// /.well-known/oauth-protected-resource/api/mcp (clients try either).
import { metadataCorsOptionsRequestHandler, protectedResourceHandler } from 'mcp-handler';
import { ISSUER, RESOURCE, SCOPE } from '@/lib/mcp/oauth';

const base = protectedResourceHandler({ authServerUrls: [ISSUER], resourceUrl: RESOURCE });

export async function GET(request: Request) {
  const res = base(request);
  const json = await res.json();
  return Response.json(
    { ...json, scopes_supported: [SCOPE], resource_name: 'Villa Solria' },
    { headers: Object.fromEntries(res.headers) }
  );
}

export const OPTIONS = metadataCorsOptionsRequestHandler();
