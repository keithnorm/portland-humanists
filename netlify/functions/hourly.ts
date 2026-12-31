/** Every hour: check the membership spreadsheet, and resend any committee
    email that failed. The work is in src/pages/api/sheet-sync.ts. */
import type { Config } from '@netlify/functions';

export default async () => {
  const res = await fetch(`${process.env.URL}/api/sheet-sync`, { method: 'POST', headers: { 'Content-Type': 'application/json' } });
  if (!res.ok) console.log(`hourly: ${res.status}`);
};

export const config: Config = { schedule: '@hourly' };
