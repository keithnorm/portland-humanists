/**
 * Loads records left by scripts/load-database.mjs. Only the deployed site can
 * write to its database, so the script puts them in Blobs (which needs the site
 * owner's Netlify login) and then calls this.
 *
 * Public, but it takes no input, and does nothing when no load is waiting.
 * The answer has counts only.
 */
import { getStore } from '@netlify/blobs';
import { loadRecords } from '../../src/lib/database';

export default async (request: Request) => {
  if (request.method !== 'POST') return new Response(null, { status: 405 });
  const store = getStore({ name: 'members-load', consistency: 'strong' });
  const load = await store.get('load', { type: 'json' }) as { lists: Record<string, { id: string }[]>; replace: boolean } | null;
  if (!load) return new Response(null, { status: 204 });
  try {
    const result = await loadRecords(load.lists, load.replace);
    await store.delete('load');
    return Response.json(result);
  } catch (err) {
    console.log(`load-members: ${err instanceof Error ? err.message : err}`);
    return new Response(null, { status: 500 });
  }
};
