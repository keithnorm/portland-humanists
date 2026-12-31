import {
  getDirectory, setDirectory, findAllByEmail, emailsOf, removeOldSiteLogin, deletePhoto, logChanges,
} from './membersStore';
import { memberLogin } from './memberLogins';

/** Takes someone off the member list and turns off their login. */
export async function removeMember(
  id: string, admin: { email: string; name: string }, origin: string, token: string | undefined,
): Promise<{ ok: boolean; name?: string; message: string }> {
  const directory = await getDirectory();
  const idx = directory.findIndex(m => m.id === id);
  if (idx === -1) return { ok: false, message: 'Member not found.' };
  const [gone] = directory.splice(idx, 1) as [typeof directory[number]];
  if (emailsOf(gone).includes(admin.email.toLowerCase())) return { ok: false, name: gone.name, message: "You can't remove yourself." };

  // Login first: if that fails, the member stays listed so the admin can
  // retry, rather than vanishing from the list while still able to log in.
  const notes = new Set<string>();
  for (const address of emailsOf(gone)) {
    const sharedWith = findAllByEmail(directory, address);
    if (sharedWith.length) {
      notes.add(` The login ${address} still works because ${sharedWith[0]!.name} uses it too.`);
      continue;
    }
    await removeOldSiteLogin(address);
    const result = await memberLogin(origin, token, { op: 'remove', email: address });
    if (!result.ok) return { ok: false, name: gone.name, message: `Not removed: ${result.error}` };
  }
  await setDirectory(directory);
  if (gone.hasPhoto) await deletePhoto(gone.id);
  await logChanges([{ at: new Date().toISOString(), byEmail: admin.email, byName: admin.name, memberId: gone.id, memberName: gone.name, action: 'remove', changes: [] }]);
  return { ok: true, name: gone.name, message: `Removed ${gone.name}.${notes.size ? [...notes].join('') : ' They can no longer log in.'}` };
}
