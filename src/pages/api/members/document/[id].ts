import type { APIRoute } from 'astro';
import { officialFiles } from '../../../../lib/membersStore';
import { OFFICIAL_DOCS } from '../../../../lib/officialDocs';

export const prerender = false;

// Official documents, for logged-in members only (the middleware guards /api/members/*).
export const GET: APIRoute = async ({ params }) => {
  const doc = OFFICIAL_DOCS.find(d => d.id === params.id);
  const file = doc && await officialFiles.get(doc.id);
  if (!doc || !file) return new Response('Not found', { status: 404 });
  return new Response(file.data, {
    headers: {
      'Content-Type': 'application/pdf',
      'Content-Disposition': `inline; filename="HGP ${doc.title.replace(/[^\w ()-]/g, '')}.pdf"`,
      'Cache-Control': 'private, max-age=300',
      'X-Content-Type-Options': 'nosniff',
    },
  });
};
