import type { APIRoute } from 'astro';
import {
  getDirectory, setDirectory, diffRecords, logChanges, deletePhoto,
  removeOldSiteLogin, emailsOf, findAllByEmail, changeOldSiteLoginEmail,
  type MemberRecord, type Contribution,
} from '../../../../lib/membersStore';
import { HIDEABLE } from '../../../../lib/memberFields';
import { memberLogin } from '../../../../lib/memberLogins';
import { SESSION_COOKIE } from '../../../../lib/identity';

export const prerender = false;

const TEXT_FIELDS = ['name', 'email', 'phone', 'address', 'city', 'state', 'zip', 'interests', 'memberSince'] as const;
const LOGGED: (keyof MemberRecord)[] = [...TEXT_FIELDS, 'otherEmails', 'lastRenewed', 'lifetime', 'voting', 'contributions', 'hidden'];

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
    if (emailsOf(gone).includes(admin.email.toLowerCase())) return toMember("You can't remove yourself.");

    // Login first: if that fails, the member stays listed so the admin can
    // retry, rather than vanishing from the list while still able to log in.
    const notes = new Set<string>();
    for (const address of emailsOf(gone)) {
      const sharedWith = findAllByEmail(directory, address);
      if (sharedWith.length) {
        notes.add(` The login ${address} still works because ${sharedWith[0].name} uses it too.`);
        continue;
      }
      await removeOldSiteLogin(address);
      const result = await memberLogin(url.origin, token, { op: 'remove', email: address });
      if (!result.ok) return toMember(`Not removed: ${result.error}`);
    }
    const note = notes.size ? [...notes].join('') : ' They can no longer log in.';
    await setDirectory(directory);
    if (gone.hasPhoto) await deletePhoto(gone.id);
    await logChanges([{ at: now, ...by, memberId: gone.id, memberName: gone.name, action: 'remove', changes: [] }]);
    return redirect('/members/admin?msg=' + encodeURIComponent(`Removed ${gone.name}.${note}`), 303);
  }

  if (op === 'invite') {
    const target = directory.find(m => m.id === id);
    if (!target?.email) return redirect('/members/admin?msg=' + encodeURIComponent('Add an email address for this member first.'), 303);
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
  if (!name) return back('Not saved: a name is required.');
  // A few long-time members have no email. That's fine, but they can't log in.
  if (!email && rec?.email) return back('Not saved: please keep an email address for this member.');
  if (email && !/^[^@\s,;]+@[^@\s,;]+\.[^@\s,;]+$/.test(email)) return back('Not saved: please enter one valid email address. Extra addresses go in "Other login emails".');
  const otherEmails = [...new Set(String(form.get('otherEmails') ?? '').toLowerCase().split(/[\s,;]+/)
    .filter(e => e.includes('@') && e !== email))].slice(0, 5);
  // Couples often share an address, so this is allowed, but worth pointing out.
  const shares = !email ? [] : findAllByEmail(directory, email).filter(m => m.id !== id).map(m => m.name);

  // A login is matched to its member by email, so they have to move together.
  // Leave a login alone if someone else shares it, or if this member keeps it.
  const oldEmail = rec?.email?.trim().toLowerCase();
  if (oldEmail && oldEmail !== email && !otherEmails.includes(oldEmail)
    && !shares.length && !emailsOf(rec!).includes(email)
    && !findAllByEmail(directory, oldEmail).some(m => m.id !== id)) {
    const result = await memberLogin(url.origin, token, { op: 'email', email: oldEmail, newEmail: email });
    if (!result.ok) return back(`Not saved: ${result.error}`);
    await changeOldSiteLoginEmail(oldEmail, email);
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
  if (otherEmails.length) rec.otherEmails = otherEmails;
  else delete rec.otherEmails;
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
  if (shares.length) msg += ` They share a login with ${shares.join(' and ')}.`;
  if (isNew && !email) msg += ' Without an email address they can\'t log in.';
  else if (isNew && form.get('invite') !== null) {
    const result = await memberLogin(url.origin, token, { op: 'invite', email: rec.email, name: rec.name });
    msg += !result.ok ? ` The login invitation wasn't sent (${result.error}) Use "Send login invitation" below to retry.`
      : result.login === 'active' ? ' They already have a working login.'
      : ` A login invitation is on its way to ${rec.email}.`;
  }
  return redirect(`/members/admin/member?id=${encodeURIComponent(rec.id)}&msg=${encodeURIComponent(msg)}`, 303);
};
