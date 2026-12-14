import { z } from 'zod';
import { handle, json } from '../../../../lib/http.js';
import { checkHealth, connectionSchema } from '../../../../lib/providers.js';

export const maxDuration = 30;

const input = z.strictObject({ connection: connectionSchema });

export function GET() {
  return json({ ok: true, version: 'v1' });
}

export function POST(request) {
  return handle(request, input, async ({ connection }, signal) => ({
    ok: true,
    ...await checkHealth(connection, signal),
  }), 25_000);
}
