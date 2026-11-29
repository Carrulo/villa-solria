// RFC 8414 metadata for the voice-assistant connector's OAuth server.
import { authorizationServerMetadata } from '@/lib/mcp/oauth';

const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET, OPTIONS', 'Access-Control-Allow-Headers': '*' };

export function GET() {
  return Response.json(authorizationServerMetadata(), { headers: { ...CORS, 'Cache-Control': 'max-age=3600' } });
}

export function OPTIONS() {
  return new Response(null, { status: 204, headers: CORS });
}
