import { ProviderError } from './providers.js';

const maxBodyBytes = 32 * 1024;

export function json(data, status = 200) {
  return Response.json(data, { status, headers: { 'Cache-Control': 'no-store' } });
}

async function readBody(request, signal) {
  if (request.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase() !== 'application/json') {
    throw new ProviderError('Send an application/json request body.', 415);
  }
  if (Number(request.headers.get('content-length')) > maxBodyBytes) {
    throw new ProviderError('The request exceeds 32 KiB.', 413);
  }
  if (!request.body) throw new ProviderError('The request is missing its JSON body.', 400);
  signal.throwIfAborted();
  const reader = request.body.getReader();
  const cancelRead = () => { void reader.cancel().catch(() => {}); };
  signal.addEventListener('abort', cancelRead, { once: true });
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let text = '';
  let total = 0;
  try {
    for (let part = await reader.read(); !part.done; part = await reader.read()) {
      total += part.value.byteLength;
      if (total > maxBodyBytes) throw new ProviderError('The request exceeds 32 KiB.', 413);
      text += decoder.decode(part.value, { stream: true });
    }
    signal.throwIfAborted();
    return JSON.parse(text + decoder.decode());
  } catch (error) {
    cancelRead();
    if (error instanceof ProviderError) throw error;
    throw new ProviderError('The request body contains invalid JSON.', 400);
  } finally {
    signal.removeEventListener('abort', cancelRead);
  }
}

export async function handle(request, schema, run, timeout) {
  const signal = AbortSignal.any([request.signal, AbortSignal.timeout(timeout)]);
  try {
    const parsed = schema.safeParse(await readBody(request, signal));
    if (!parsed.success) {
      const field = parsed.error.issues[0]?.path.join('.');
      throw new ProviderError(field ? `Check the ${field} field and try again.` : 'Check the request fields and try again.', 400);
    }
    return json(await run(parsed.data, signal));
  } catch (error) {
    if (signal.aborted) return json({ error: 'The request timed out or was cancelled. Try again.' }, 504);
    if (error instanceof ProviderError) return json({ error: error.message }, error.status);
    return json({ error: 'The server could not complete the request.' }, 500);
  }
}
