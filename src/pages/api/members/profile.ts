import type { APIRoute } from 'astro';
import {
  getDirectory, setDirectory, findAllByEmail, diffRecords, logChanges, savePhoto, deletePhoto,
  type MemberRecord,
} from '../../../lib/membersStore';
import { HIDEABLE, label } from '../../../lib/memberFields';
import { emailCommittee } from '../../../lib/committeeEmail';

export const prerender = false;

const EDITABLE = ['phone', 'address', 'city', 'state', 'zip', 'interests'] as const;
/** Fields recorded in the change log for a member's own edits. */
const LOGGED: (keyof MemberRecord)[] = ['name', ...EDITABLE, 'hasPhoto', 'hidden'];

const MAX_PHOTO_BYTES = 3 * 1024 * 1024;
const PHOTO_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];

// Members may edit their own directory entry only; the acting member comes
// from the session (locals), and the record is matched by session email.
// Join date, renewal, lifetime, voting and contributions are admin-only.
export const POST: APIRoute = async ({ request, locals, redirect, url }) => {
  const member = locals.member!;
  const form = await request.formData();

  const directory = await getDirectory();
  // Couples can share a login, so the form says whose profile this is. Only
  // records that belong to this login are ever considered.
  const mine = findAllByEmail(directory, member.email);
  const wanted = form.get('id');
  let me = mine.find(m => m.id === wanted) ?? mine[0];
  const back = (msg: string) =>
    redirect(`/members/profile?${mine.length > 1 ? `id=${encodeURIComponent(me!.id)}&` : ''}msg=${encodeURIComponent(msg)}`, 303);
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

  // The committee keeps its own copy of these in a spreadsheet.
  const theirs = diffRecords(before, me, ['name', 'phone', 'address', 'city', 'state', 'zip']);
  if (theirs.length) {
    await emailCommittee(url.origin, {
      id: `change-${crypto.randomUUID()}`, at: new Date().toISOString(), name: me.name, email: member.email,
      subject: `Contact info changed: ${me.name}`,
      message: [
        `${before.name} updated their contact info on the website:`, '',
        ...theirs.map(c => `${label(c.field)}: ${c.to || '(removed)'} (was ${c.from || 'blank'})`),
        '', 'Please update the membership spreadsheet to match.',
      ].join('\n'),
    });
  }
  return back('Profile saved.');
};
