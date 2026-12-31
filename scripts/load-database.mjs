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
 * The site does the loading itself (netlify/functions/load-members.ts), because
 * nothing else is allowed to write to its database.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import { getStore } from '@netlify/blobs';

const [siteID, from] = process.argv.slice(2);
const replace = process.argv.includes('--replace');
if (!siteID || !['files', 'blobs'].includes(from)) { console.error('Usage: load-database.mjs <site id> files|blobs [--replace]'); process.exit(1); }

/** Record kind -> name of the list it comes from. */
const LISTS = { member: 'directory', video: 'videos', minutes: 'documents', newsletter: 'newsletters', change: 'changelog', 'old-login': 'auth-bridge' };
/** Record kind -> the Blobs store that had one entry per record. */
const STORES = { renewal: 'member-renewals', signup: 'member-signups', reading: 'member-readings' };

const cfg = JSON.parse(await fs.readFile(`${os.homedir()}/Library/Preferences/netlify/config.json`, 'utf8'));
const store = name => getStore({ name, siteID, token: cfg.users[cfg.userId].auth.token, consistency: 'strong' });

async function source() {
  if (from === 'files') {
    const read = name => fs.readFile(`.data/${name}.json`, 'utf8').then(JSON.parse, () => []);
    return Object.fromEntries(await Promise.all(Object.entries(LISTS).map(async ([kind, name]) => [kind, await read(name)])));
  }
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

const lists = Object.fromEntries(Object.entries(data).filter(([, list]) => list.length));
const site = JSON.parse(execFileSync('netlify', ['api', 'getSite', '--data', JSON.stringify({ site_id: siteID })], { encoding: 'utf8' }));
await store('members-load').setJSON('load', { lists, replace });
try {
  const res = await fetch(`${site.ssl_url}/.netlify/functions/load-members`, { method: 'POST' });
  if (res.status !== 200) throw new Error(`The site answered ${res.status}. Nothing was loaded.`);
  for (const [kind, what] of Object.entries(await res.json())) console.log(`${kind}: ${what}`);
} finally {
  await store('members-load').delete('load'); // never leave a copy lying around
}
