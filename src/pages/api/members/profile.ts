import type { APIRoute } from 'astro';
import {
  getDirectory, setDirectory, findByEmail, diffRecords, logChanges, savePhoto, deletePhoto,
  type MemberRecord,
} from '../../../lib/membersStore';
import { HIDEABLE } from '../../../lib/memberFields';

export const prerender = false;

const EDITABLE = ['phone', 'address', 'city', 'state', 'interests'] as const;
/** Fields recorded in the change log for a member's own edits. */
const LOGGED: (keyof MemberRecord)[] = ['name', ...EDITABLE, 'lifetime', 'hasPhoto', 'hidden'];

const MAX_PHOTO_BYTES = 3 * 1024 * 1024;
const PHOTO_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];

// Members may edit their own directory entry only; the acting member comes
// from the session (locals), and the record is matched by session email.
// Join date, voting status and contributions are admin-only (RFP #1).
export const POST: APIRoute = async ({ request, locals, redirect }) => {
  const member = locals.member!;
  const form = await request.formData();
  const back = (msg: string) => redirect(`/members/profile?msg=${encodeURIComponent(msg)}`, 303);

  const directory = await getDirectory();
  let me = findByEmail(directory, member.email);
  if (!me) {
    me = { id: `u-${member.id}`, name: member.name, email: member.email };
    directory.push(me);
  }
  const before = structuredClone(me);

  const newName = form.get('name');
  if (typeof newName === 'string' && newName.trim()) me.name = newName.trim().slice(0, 120);

  for (const key of EDITABLE) {
    const value = form.get(key);
    if (typeof value === 'string') {
      const trimmed = value.trim().slice(0, 200);
      if (trimmed) me[key] = trimmed;
      else delete me[key];
    }
  }
  if (form.get('lifetime') !== null) me.lifetime = true;
  else delete me.lifetime;

  me.hidden = HIDEABLE.filter(key => form.get(`hide_${key}`) !== null);
  if (me.hidden.length === 0) delete me.hidden;

  const photo = form.get('photo');
  if (form.get('remove_photo') !== null) {
    await deletePhoto(me.id);
    delete me.hasPhoto;
  } else if (photo instanceof File && photo.size > 0) {
    if (!PHOTO_TYPES.includes(photo.type)) return back('Photo must be a JPEG, PNG, WebP or GIF image.');
    if (photo.size > MAX_PHOTO_BYTES) return back('Photo is too large (3 MB max).');
    await savePhoto(me.id, await photo.arrayBuffer(), photo.type);
    me.hasPhoto = true;
  }

  await setDirectory(directory);
  await logChanges([{
    at: new Date().toISOString(),
    byEmail: member.email,
    byName: member.name,
    memberId: me.id,
    memberName: me.name,
    action: 'edit',
    changes: diffRecords(before, me, LOGGED),
  }]);
  return back('Profile saved.');
};
