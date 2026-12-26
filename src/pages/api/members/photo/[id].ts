import type { APIRoute } from 'astro';
import { getDirectory, getPhoto, findAllByEmail } from '../../../../lib/membersStore';

export const prerender = false;

// Member photos are only served to logged-in members (the middleware guards
// /api/members/*), and not at all if the member has hidden their photo,
// except to themselves and admins.
export const GET: APIRoute = async ({ params, locals }) => {
  const viewer = locals.member!;
  const id = params.id ?? '';
  const directory = await getDirectory();
  const owner = directory.find(m => m.id === id);
  if (!owner?.hasPhoto) return new Response('Not found', { status: 404 });

  const isSelf = findAllByEmail(directory, viewer.email).some(m => m.id === id);
  if (owner.hidden?.includes('photo') && !isSelf && !viewer.isAdmin) {
    return new Response('Not found', { status: 404 });
  }

  const photo = await getPhoto(id);
  if (!photo) return new Response('Not found', { status: 404 });
  return new Response(photo.data, {
    headers: {
      'Content-Type': photo.contentType,
      'Cache-Control': 'private, max-age=300',
      'X-Content-Type-Options': 'nosniff',
    },
  });
};
