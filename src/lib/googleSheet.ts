/**
 * Reads one tab of a private Google Sheet as a service account (a robot login
 * the sheet is shared with, view-only). Only ever asks for read access.
 */
import { createSign } from 'node:crypto';

const env = (k: string) => (process.env[k] ?? '').trim();
const config = () => ({
  sheetId: env('MEMBERSHIP_SHEET_ID'),
  tab: env('MEMBERSHIP_SHEET_TAB') || 'Current',
  email: env('GOOGLE_SHEETS_CLIENT_EMAIL'),
  key: env('GOOGLE_SHEETS_PRIVATE_KEY').replace(/\\n/g, '\n'),
});

export const sheetAccount = () => config().email;
export const sheetConfigured = () => { const c = config(); return !!(c.sheetId && c.email && c.key); };

const b64 = (v: string | Buffer) => Buffer.from(v).toString('base64url');

async function accessToken(email: string, key: string): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const claim = {
    iss: email, scope: 'https://www.googleapis.com/auth/spreadsheets.readonly',
    aud: 'https://oauth2.googleapis.com/token', iat: now, exp: now + 600,
  };
  const unsigned = `${b64(JSON.stringify({ alg: 'RS256', typ: 'JWT' }))}.${b64(JSON.stringify(claim))}`;
  const signature = createSign('RSA-SHA256').update(unsigned).sign(key);
  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: `${unsigned}.${b64(signature)}` }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`Google didn't accept the website's login (${res.status}).`);
  return (await res.json()).access_token;
}

/** Every row of the tab, as displayed. */
export async function readSheet(): Promise<string[][]> {
  const { sheetId, tab, email, key } = config();
  const token = await accessToken(email, key);
  const range = encodeURIComponent(`'${tab.replace(/'/g, "''")}'`);
  const res = await fetch(`https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(sheetId)}/values/${range}`, {
    headers: { Authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(10_000),
  });
  if (res.status === 403 && /SERVICE_DISABLED|has not been used in project/.test(await res.clone().text())) {
    throw new Error("The Google Sheets API isn't switched on in the website's Google Cloud project.");
  }
  if (res.status === 403 || res.status === 404) throw new Error(`The website can't open the spreadsheet. Check that it's shared with ${email}.`);
  if (res.status === 400) throw new Error(`The spreadsheet has no tab named "${tab}".`);
  if (!res.ok) throw new Error(`Google Sheets isn't responding (${res.status}).`);
  return ((await res.json()).values ?? []) as string[][];
}
