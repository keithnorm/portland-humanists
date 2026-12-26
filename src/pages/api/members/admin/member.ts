import type { APIRoute } from 'astro';
import {
  getDirectory, setDirectory, diffRecords, logChanges, deletePhoto,
  removeOldSiteLogin, changeOldSiteLoginEmail,
  type MemberRecord, type Contribution,
} from '../../../../lib/membersStore';
import { HIDEABLE } from '../../../../lib/memberFields';
import { memberLogin } from '../../../../lib/memberLogins';
import { SESSION_COOKIE } from '../../../../lib/identity';

export const prerender = false;

const TEXT_FIELDS = ['name', 'email', 'phone', 'address', 'city', 'state', 'interests', 'memberSince'] as const;
const LOGGED: (keyof MemberRecord)[] = [...TEXT_FIELDS, 'lastRenewed', 'lifetime', 'voting', 'contributions', 'hidden'];

// Admin add / edit / remove of any member record (RFP #1: "Admin is allowed
// to add/delete/view/edit users"). Every change is written to the change log.
export const POST: APIRoute = async ({ request, locals, redirect, cookies, url }) => {
  const admin = locals.member!;
  const form = await request.formData();
  const id = String(form.get('id') ?? '');
  const op = String(form.get('op') ?? 'save');
  const token = cookies.get(SESSION_COOKIE)?.value;

  const directory = await getDirectory();
  const now = new Date().toISOString();
  const by = { byEmail: admin.email, byName: admin.name };

  if (op === 'remove') {
    const idx = directory.findIndex(m => m.id === id);
    if (idx === -1) return redirect('/members/admin?msg=' + encodeURIComponent('Member not found.'), 303);
    const [gone] = directory.splice(idx, 1);
    const toMember = (msg: string) =>
      redirect(`/members/admin/member?id=${encodeURIComponent(gone.id)}&msg=${encodeURIComponent(msg)}`, 303);
    if (gone.email?.toLowerCase() === admin.email.toLowerCase()) return toMember("You can't remove yourself.");

    // Login first: if that fails, the member stays listed so the admin can
    // retry, rather than vanishing from the list while still able to log in.
    let note = '';
    if (gone.email) {
      const hadOldLogin = await removeOldSiteLogin(gone.email);
      const result = await memberLogin(url.origin, token, { op: 'remove', email: gone.email });
      if (!result.ok) return toMember(`Not removed: ${result.error}`);
      note = result.removed || hadOldLogin || result.login === 'unknown'
        ? ' They can no longer log in.'
        : ` No login was found for ${gone.email}, so check whether they log in with a different address.`;
    }
    await setDirectory(directory);
    if (gone.hasPhoto) await deletePhoto(gone.id);
    await logChanges([{ at: now, ...by, memberId: gone.id, memberName: gone.name, action: 'remove', changes: [] }]);
    return redirect('/members/admin?msg=' + encodeURIComponent(`Removed ${gone.name}.${note}`), 303);
  }

  if (op === 'invite') {
    const target = directory.find(m => m.id === id);
    if (!target?.email) return redirect('/members/admin?msg=' + encodeURIComponent('Member not found.'), 303);
    const result = await memberLogin(url.origin, token, { op: 'invite', email: target.email, name: target.name });
    const msg = !result.ok ? `Invitation not sent: ${result.error}`
      : result.login === 'active' ? 'They already have a working login.'
      : `Login invitation sent to ${target.email}.`;
    if (result.ok && result.login !== 'active') {
      await logChanges([{ at: now, ...by, memberId: target.id, memberName: target.name, action: 'edit', changes: [{ field: 'login', from: '', to: 'Invitation sent' }] }]);
    }
    return redirect(`/members/admin/member?id=${encodeURIComponent(target.id)}&msg=${encodeURIComponent(msg)}`, 303);
  }

  const isNew = !id;
  let rec: MemberRecord | undefined = isNew ? undefined : directory.find(m => m.id === id);
  if (!isNew && !rec) return redirect('/members/admin?msg=' + encodeURIComponent('Member not found.'), 303);

  const name = String(form.get('name') ?? '').trim();
  const email = String(form.get('email') ?? '').trim().toLowerCase();
  const back = (msg: string) =>
    redirect(`/members/admin/member${isNew ? '' : `?id=${encodeURIComponent(id)}`}${isNew ? '?' : '&'}msg=${encodeURIComponent(msg)}`, 303);
  if (!name || !email) return back('Name and email are required.');
  if (directory.some(m => m.email?.toLowerCase() === email && m.id !== id)) {
    return back('Another member already uses that email.');
  }

  // A login is matched to its member by email, so they have to move together.
  if (rec?.email && rec.email.toLowerCase() !== email) {
    const result = await memberLogin(url.origin, token, { op: 'email', email: rec.email, newEmail: email });
    if (!result.ok) return back(`Not saved: ${result.error}`);
    await changeOldSiteLoginEmail(rec.email, email);
  }

  if (!rec) {
    rec = { id: `m-${crypto.randomUUID().slice(0, 8)}`, name, email };
    directory.push(rec);
  }
  const before: Partial<MemberRecord> = isNew ? {} : structuredClone(rec);

  for (const key of TEXT_FIELDS) {
    const value = String(form.get(key) ?? '').trim().slice(0, 200);
    if (value) (rec as unknown as Record<string, string>)[key] = key === 'email' ? value.toLowerCase() : value;
    else if (key !== 'name' && key !== 'email') delete rec[key];
  }
  const renewed = String(form.get('lastRenewed') ?? '').trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(renewed)) rec.lastRenewed = renewed;
  else delete rec.lastRenewed;
  for (const flag of ['lifetime', 'voting'] as const) {
    if (form.get(flag) !== null) rec[flag] = true;
    else delete rec[flag];
  }
  rec.hidden = HIDEABLE.filter(key => form.get(`hide_${key}`) !== null);
  if (!rec.hidden.length) delete rec.hidden;

  // Contribution rows: c_date[], c_amount[], c_fund[] (blank rows ignored).
  const dates = form.getAll('c_date').map(String);
  const amounts = form.getAll('c_amount').map(String);
  const funds = form.getAll('c_fund').map(String);
  const contributions: Contribution[] = [];
  dates.forEach((date, i) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return;
    const amount = Number(String(amounts[i] ?? '').replace(/[$,\s]/g, ''));
    contributions.push({
      date,
      ...(Number.isFinite(amount) && amount > 0 ? { amount } : {}),
      fund: (funds[i] ?? '').trim().slice(0, 60) || 'General',
    });
  });
  if (contributions.length) rec.contributions = contributions;
  else delete rec.contributions;

  await setDirectory(directory);
  await logChanges([{
    at: now, ...by, memberId: rec.id, memberName: rec.name,
    action: isNew ? 'add' : 'edit',
    changes: diffRecords(before, rec, LOGGED),
  }]);

  let msg = isNew ? `Added ${rec.name}.` : 'Saved.';
  if (isNew && form.get('invite') !== null) {
    const result = await memberLogin(url.origin, token, { op: 'invite', email: rec.email, name: rec.name });
    msg += !result.ok ? ` The login invitation wasn't sent (${result.error}) Use "Send login invitation" below to retry.`
      : result.login === 'active' ? ' They already have a working login.'
      : ` A login invitation is on its way to ${rec.email}.`;
  }
  return redirect(`/members/admin/member?id=${encodeURIComponent(rec.id)}&msg=${encodeURIComponent(msg)}`, 303);
};
