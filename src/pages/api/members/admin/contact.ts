import type { APIRoute } from 'astro';
import { getDirectory, setDirectory, diffRecords, logChanges } from '../../../../lib/membersStore';

export const prerender = false;

// Sets what a member does at HGP, which is what lists them on Who to Contact.
// Blank takes them off the list. Nothing else on their record changes.
export const POST: APIRoute = async ({ request, locals, redirect }) => {
  const admin = locals.member!;
  const form = await request.formData();
  const back = (msg: string) => redirect(`/members/admin/contacts?msg=${encodeURIComponent(msg)}`, 303);

  const directory = await getDirectory();
  const member = directory.find(m => m.id === form.get('id'));
  if (!member) return back('Not saved: please choose a member.');
  const role = form.get('op') === 'remove' ? '' : String(form.get('role') ?? '').trim().slice(0, 300);
  if (!role && form.get('op') !== 'remove') return back('Not saved: please say what they do.');

  const before = structuredClone(member);
  if (role) member.interests = role;
  else delete member.interests;
  await setDirectory(directory);
  await logChanges([{
    at: new Date().toISOString(), byEmail: admin.email, byName: admin.name,
    memberId: member.id, memberName: member.name, action: 'edit', changes: diffRecords(before, member, ['interests']),
  }]);
  if (!role) return back(`${member.name} was taken off the contact list. They're still a member.`);
  return back(member.hidden?.includes('interests')
    ? `Saved, but ${member.name} has chosen to hide this, so other members won't see it.`
    : `Saved. ${member.name} is on the contact list.`);
};
