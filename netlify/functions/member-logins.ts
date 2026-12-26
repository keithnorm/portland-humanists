/**
 * Manages members' logins (Netlify Identity accounts) for the admin screens:
 * check status, invite, change email, remove.
 *
 * Called server-side by src/lib/memberLogins.ts with the acting admin's own
 * session token. This endpoint is publicly reachable, so it re-checks that
 * the caller is an admin rather than trusting the page that called it.
 *
 * v1 function signature on purpose: clientContext.identity (admin token) is
 * only provided to v1-style handlers.
 */
import type { Handler } from '@netlify/functions';

interface IdentityUser {
  id: string;
  email: string;
  confirmed_at?: string | null;
  app_metadata?: { roles?: string[] };
}

const reply = (statusCode: number, body: unknown) => ({
  statusCode,
  headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  body: JSON.stringify(body),
});

const PER_PAGE = 100;

export const handler: Handler = async (event, context) => {
  if (event.httpMethod !== 'POST') return reply(405, { error: 'method not allowed' });

  const identity = (context.clientContext as any)?.identity as { url: string; token: string } | undefined;
  if (!identity?.url || !identity.token) return reply(500, { error: 'Identity is not enabled for this site' });

  // Who is calling? Ask Identity, so a deleted or forged session fails.
  const auth = event.headers.authorization ?? event.headers.Authorization ?? '';
  if (!/^Bearer\s+\S+$/i.test(auth)) return reply(401, { error: 'unauthorized' });
  const callerRes = await fetch(`${identity.url}/user`, { headers: { Authorization: auth } });
  if (!callerRes.ok) return reply(401, { error: 'unauthorized' });
  const caller = (await callerRes.json()) as IdentityUser;
  const adminEmails = (process.env.MEMBERS_ADMIN_EMAILS ?? '')
    .split(',').map(e => e.trim().toLowerCase()).filter(Boolean);
  const isAdmin = caller.app_metadata?.roles?.includes('admin') || adminEmails.includes(caller.email.toLowerCase());
  if (!isAdmin) return reply(403, { error: 'forbidden' });

  let op = '', email = '', newEmail = '', name = '';
  try {
    ({ op = '', email = '', newEmail = '', name = '' } = JSON.parse(event.body || '{}'));
  } catch { /* fall through to validation */ }
  email = String(email).trim().toLowerCase();
  newEmail = String(newEmail).trim().toLowerCase();
  if (!email) return reply(400, { error: 'missing email' });

  const adminFetch = (path: string, method = 'GET', body?: unknown) =>
    fetch(`${identity.url}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${identity.token}` },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });

  // Identity has no reliable lookup by email, so page through the accounts.
  async function findUser(address: string): Promise<IdentityUser | null> {
    for (let page = 1; page <= 50; page++) {
      const res = await adminFetch(`/admin/users?page=${page}&per_page=${PER_PAGE}`);
      if (!res.ok) throw new Error(`user list failed: ${res.status}`);
      const users = ((await res.json()).users ?? []) as IdentityUser[];
      const match = users.find(u => u.email?.toLowerCase() === address);
      if (match) return match;
      if (users.length === 0) return null;
    }
    throw new Error('too many accounts to search');
  }

  try {
    const user = await findUser(email);

    if (op === 'status') {
      return reply(200, { login: !user ? 'none' : user.confirmed_at ? 'active' : 'invited' });
    }

    if (op === 'invite') {
      if (user?.confirmed_at) return reply(200, { login: 'active' });
      const res = await adminFetch('/invite', 'POST', { email, data: { full_name: String(name).slice(0, 120) } });
      if (!res.ok) throw new Error(`invite failed: ${res.status}`);
      return reply(200, { login: 'invited' });
    }

    if (op === 'email') {
      if (!newEmail) return reply(400, { error: 'missing new email' });
      if (!user) return reply(200, { login: 'none' });
      if (await findUser(newEmail)) return reply(409, { error: 'Another login already uses that email.' });
      const res = await adminFetch(`/admin/users/${user.id}`, 'PUT', { email: newEmail });
      if (!res.ok) throw new Error(`email change failed: ${res.status}`);
      return reply(200, { login: user.confirmed_at ? 'active' : 'invited' });
    }

    if (op === 'remove') {
      if (!user) return reply(200, { login: 'none', removed: false });
      if (user.id === caller.id) return reply(409, { error: "You can't remove your own login." });
      const res = await adminFetch(`/admin/users/${user.id}`, 'DELETE');
      if (!res.ok) throw new Error(`remove failed: ${res.status}`);
      return reply(200, { login: 'none', removed: true });
    }

    return reply(400, { error: 'unknown operation' });
  } catch (err) {
    console.log(`member-logins: ${op}: ${err instanceof Error ? err.message : err}`);
    return reply(502, { error: "The login service didn't respond as expected. Please try again." });
  }
};
