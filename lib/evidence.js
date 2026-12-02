import { z } from 'zod';

const searchResult = z.object({
  url: z.url({ protocol: /^https?$/ }).max(1000),
  title: z.string().min(1).max(400),
  description: z.string().max(1600).default(''),
});

export async function findEvidence(topic, signal) {
  const key = process.env.BRAVE_SEARCH_API_KEY;
  if (!topic || !key) return [];
  try {
    const url = new URL('https://api.search.brave.com/res/v1/web/search');
    url.search = new URLSearchParams({ q: topic, count: '6', text_decorations: 'false' });
    const response = await fetch(url, {
      headers: { Accept: 'application/json', 'X-Subscription-Token': key },
      redirect: 'error', cache: 'no-store',
      signal: AbortSignal.any([signal, AbortSignal.timeout(6000)]),
    });
    if (!response.ok) return [];
    const data = await response.json();
    const results = data?.web?.results;
    if (!Array.isArray(results)) return [];
    return results.slice(0, 6).flatMap((item, index) => {
      const parsed = searchResult.safeParse(item);
      return parsed.success ? [{ id: index + 1, ...parsed.data }] : [];
    });
  } catch {
    return [];
  }
}
