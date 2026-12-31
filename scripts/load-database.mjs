#!/usr/bin/env node
/**
 * Loads members-only records into a site's Netlify Database. Prints only
 * counts, never member details.
 *
 *   node scripts/load-database.mjs <site id> files   # from .data/*.json
 *   node scripts/load-database.mjs <site id> blobs   # from the site's old Netlify Blobs copy
 *
 * Adds or replaces records with the same id and never deletes any. Refuses to
 * touch a kind that already has records unless you add --replace.
 * Needs `netlify login`, and a deploy first: that's what creates the table.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import { getStore } from '@netlify/blobs';
import { getDatabase } from '@netlify/database';

const [siteID, from] = process.argv.slice(2);
const replace = process.argv.includes('--replace');
if (!siteID || !['files', 'blobs'].includes(from)) { console.error('Usage: load-database.mjs <site id> files|blobs [--replace]'); process.exit(1); }

/** Record kind -> name of the list it comes from. */
const LISTS = { member: 'directory', video: 'videos', minutes: 'documents', newsletter: 'newsletters', change: 'changelog', 'old-login': 'auth-bridge' };
/** Record kind -> the Blobs store that had one entry per record. */
const STORES = { renewal: 'member-renewals', signup: 'member-signups', reading: 'member-readings' };

async function source() {
  if (from === 'files') {
    const read = name => fs.readFile(`.data/${name}.json`, 'utf8').then(JSON.parse, () => []);
    return Object.fromEntries(await Promise.all(Object.entries(LISTS).map(async ([kind, name]) => [kind, await read(name)])));
  }
  const cfg = JSON.parse(await fs.readFile(`${os.homedir()}/Library/Preferences/netlify/config.json`, 'utf8'));
  const store = name => getStore({ name, siteID, token: cfg.users[cfg.userId].auth.token, consistency: 'strong' });
  const lists = Object.entries(LISTS).map(async ([kind, name]) => [kind, (await store('members-data').get(name, { type: 'json' })) ?? []]);
  const stores = Object.entries(STORES).map(async ([kind, name]) => {
    const { blobs } = await store(name).list();
    return [kind, await Promise.all(blobs.map(b => store(name).get(b.key, { type: 'json' })))];
  });
  return Object.fromEntries(await Promise.all([...lists, ...stores]));
}

const data = await source();
// The old change log was newest first and had no ids; records go in oldest first.
data.change = data.change.toReversed().map(e => ({ ...e, id: e.id ?? crypto.randomUUID() }));
data['old-login'] = data['old-login'].map(a => ({ ...a, id: a.id ?? a.username.toLowerCase() }));
for (const [kind, list] of Object.entries(data)) {
  if (list.some(r => !r?.id) || new Set(list.map(r => r.id)).size !== list.length) throw new Error(`${kind}: missing or repeated ids`);
}

const connectionString = process.env.NETLIFY_DB_URL
  ?? JSON.parse(execFileSync('netlify', ['api', 'getSiteDatabase', '--data', JSON.stringify({ site_id: siteID })], { encoding: 'utf8' })).connection_string;
const { pool } = getDatabase({ connectionString });
const client = await pool.connect();
try {
  await client.query('BEGIN');
  for (const [kind, list] of Object.entries(data)) {
    if (!list.length) continue;
    const { rows: [{ n }] } = await client.query('SELECT count(*)::int AS n FROM records WHERE kind = $1', [kind]);
    if (n && !replace) { console.log(`${kind}: skipped, ${n} already there`); continue; }
    // One statement per kind, in order, so `position` keeps the list's order.
    await client.query(
      `INSERT INTO records (kind, id, data) SELECT $1, r.id, r.data::json FROM unnest($2::text[], $3::text[]) WITH ORDINALITY AS r(id, data, n) ORDER BY r.n
       ON CONFLICT (kind, id) DO UPDATE SET data = excluded.data, updated_at = now()`,
      [kind, list.map(r => r.id), list.map(r => JSON.stringify(r))]);
    const { rows } = await client.query('SELECT data::text AS data FROM records WHERE kind = $1 ORDER BY position', [kind]);
    const saved = new Set(rows.map(r => r.data));
    if (!list.every(r => saved.has(JSON.stringify(r)))) throw new Error(`${kind}: what was saved doesn't match`);
    console.log(`${kind}: ${list.length} loaded, ${rows.length} in the database`);
  }
  await client.query('COMMIT');
} catch (err) {
  await client.query('ROLLBACK').catch(() => {});
  throw err;
} finally {
  client.release();
  await pool.end();
}
