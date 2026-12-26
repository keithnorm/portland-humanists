import type { APIRoute } from 'astro';
import { getNewsletters, newsletterFiles } from '../../../../lib/membersStore';
import { newsletterTitle } from '../../../../lib/memberFields';

export const prerender = false;

// Newsletter PDFs, for logged-in members only (the middleware guards /api/members/*).
export const GET: APIRoute = async ({ params }) => {
  const issue = (await getNewsletters()).find(n => n.id === params.id);
  const file = issue && await newsletterFiles.get(issue.id);
  if (!issue || !file) return new Response('Not found', { status: 404 });
  const name = `HGP newsletter ${newsletterTitle(issue)}`.replace(/[^\w ()-]/g, '');
  return new Response(file.data, {
    headers: {
      'Content-Type': 'application/pdf',
      'Content-Disposition': `inline; filename="${name}.pdf"`,
      'Cache-Control': 'private, max-age=300',
      'X-Content-Type-Options': 'nosniff',
    },
  });
};
