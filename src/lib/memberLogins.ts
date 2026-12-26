/**
 * Server-side client for netlify/functions/member-logins.ts, which holds the
 * Identity admin rights that page code doesn't get.
 */
export type LoginState = 'none' | 'invited' | 'active' | 'unknown';
export type LoginResult = { ok: true; login: LoginState; removed?: boolean } | { ok: false; error: string };

type Request =
  | { op: 'status' | 'remove'; email: string }
  | { op: 'invite'; email: string; name: string }
  | { op: 'email'; email: string; newEmail: string };

export async function memberLogin(origin: string, sessionToken: string | undefined, req: Request): Promise<LoginResult> {
  // `astro dev` has no Identity service; let the rest of the flow work.
  if (import.meta.env.DEV) return { ok: true, login: 'unknown' };
  try {
    const res = await fetch(`${origin}/.netlify/functions/member-logins`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${sessionToken ?? ''}` },
      body: JSON.stringify(req),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) return { ok: false, error: body.error ?? 'The login service is unavailable.' };
    return { ok: true, login: body.login, removed: body.removed };
  } catch {
    return { ok: false, error: 'The login service is unavailable.' };
  }
}
