import type { APIRoute } from 'astro';
import { getSheetState, sheetReady, syncSheet } from '../../lib/sheetSync';
import { resendCommitteeEmails } from '../../lib/committeeEmail';

export const prerender = false;

const MIN_GAP_MS = 50 * 60 * 1000;

// Called every hour by netlify/functions/hourly.ts. Public, but it takes no
// input, reveals nothing, and does nothing if it ran in the last 50 minutes.
export const POST: APIRoute = async ({ url }) => {
  await resendCommitteeEmails(url.origin);
  if (await sheetReady()) {
    const last = Date.parse((await getSheetState()).checkedAt ?? '') || 0;
    if (Date.now() - last >= MIN_GAP_MS) {
      const result = await syncSheet();
      if (!result.ok) console.log(`sheet sync: ${result.message}`);
    }
  }
  return new Response(null, { status: 204 });
};
