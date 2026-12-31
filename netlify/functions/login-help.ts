/**
 * "Email me a link to set my password", for anyone on the member list.
 *
 * Identity's own password reset only works for people who already have an
 * account here. A member who has forgotten their OLD-site password has none
 * yet, so they'd wait for an email that never comes. This sends whichever
 * email fits: a reset for existing accounts, an invitation for everyone else.
 *
 * Public endpoint: it always gives the same answer, so it can't be used to
 * find out who is a member, and it only ever emails people on the list.
 *
 * Current-style function on purpose: Lambda-style ones can't reach the database.
 */
import { getIdentityConfig } from '@netlify/identity';
import { createHash } from 'node:crypto';
import { getStore } from '@netlify/blobs';
import { listRecords } from '../../src/lib/database';

const json = (status: number, body: unknown) => Response.json(body, { status });
const COOLDOWN_MS = 2 * 60 * 1000;

export default async (request: Request) => {
  if (request.method !== 'POST') return json(405, { error: 'method not allowed' });

  const identity = getIdentityConfig();
  if (!identity?.url || !identity.token) return json(500, { error: 'Identity is not enabled for this site' });

  let login = '';
  try {
    login = String((await request.json()).login ?? '').trim().toLowerCase();
  } catch { /* fall through to validation */ }
  if (!login) return json(400, { error: 'Please enter your email address.' });

  try {
    const accounts = await listRecords<{ username: string; email: string }>('old-login');
    const directory = await listRecords<{ name: string; email?: string; otherEmails?: string[] }>('member');
    const old = accounts.find(a => a.email?.toLowerCase() === login || a.username?.toLowerCase() === login);
    const email = login.includes('@') ? login : old?.email?.toLowerCase();
    if (!email) return json(200, { ok: true });

    // One email per address every couple of minutes, however often it's asked.
    const throttle = getStore('login-help');
    const key = createHash('sha256').update(email).digest('hex');
    const last = Number(await throttle.get(key)) || 0;
    if (Date.now() - last < COOLDOWN_MS) return json(200, { ok: true });
    await throttle.set(key, String(Date.now()));

    const post = (path: string, body: unknown, admin = false) =>
      fetch(`${identity.url}${path}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(admin ? { Authorization: `Bearer ${identity.token}` } : {}) },
        body: JSON.stringify(body),
      });

    // Members without a working account get an invitation. Identity refuses to
    // invite someone who already has one, and those people get a reset instead.
    const member = directory.find(m => [m.email, ...(m.otherEmails ?? [])].some(e => e?.toLowerCase() === email));
    if (member || old) {
      const invite = await post('/invite', { email, data: { full_name: member?.name ?? old!.username } }, true);
      if (invite.ok) return json(200, { ok: true });
      if (invite.status !== 422 && invite.status !== 400) console.log(`login-help: invite failed: ${invite.status}`);
    }
    const recover = await post('/recover', { email });
    if (!recover.ok && recover.status !== 404) console.log(`login-help: recover failed: ${recover.status}`);
    return json(200, { ok: true });
  } catch (err) {
    console.log(`login-help: ${err instanceof Error ? err.message : err}`);
    return json(502, { error: 'Something went wrong. Please try again in a few minutes.' });
  }
};
