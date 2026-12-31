import type { APIRoute } from 'astro';
import {
  getDirectory, members, diffRecords, logChanges,
  emailsOf, findAllByEmail, changeOldSiteLoginEmail,
  type MemberRecord, type Contribution,
} from '../../../../lib/membersStore';
import { HIDEABLE } from '../../../../lib/memberFields';
import { removeMember } from '../../../../lib/removeMember';
import { emailContactChange } from '../../../../lib/committeeEmail';
import { memberLogin } from '../../../../lib/memberLogins';
import { SESSION_COOKIE } from '../../../../lib/identity';

export const prerender = false;

const TEXT_FIELDS = ['name', 'email', 'phone', 'address', 'city', 'state', 'zip', 'interests', 'memberSince'] as const;
const LOGGED: (keyof MemberRecord)[] = [...TEXT_FIELDS, 'otherEmails', 'lastRenewed', 'lifetime', 'voting', 'contributions', 'hidden'];

// Admin edit / remove of any member record. People are added by approving a
// signup or from the spreadsheet. Every change is written to the change log.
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
    const result = await removeMember(id, admin, url.origin, token);
    const to = result.ok || !result.name ? '/members/admin?' : `/members/admin/member?id=${encodeURIComponent(id)}&`;
    return redirect(`${to}msg=${encodeURIComponent(result.message)}`, 303);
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

  const rec = directory.find(m => m.id === id);
  if (!rec) return redirect('/members/admin?msg=' + encodeURIComponent('Member not found.'), 303);

  const name = String(form.get('name') ?? '').trim();
  const email = String(form.get('email') ?? '').trim().toLowerCase();
  const back = (msg: string) =>
    redirect(`/members/admin/member?id=${encodeURIComponent(id)}&msg=${encodeURIComponent(msg)}`, 303);
  if (!name) return back('Not saved: a name is required.');
  // A few long-time members have no email. That's fine, but they can't log in.
  if (!email && rec.email) return back('Not saved: please keep an email address for this member.');
  if (email && !/^[^@\s,;]+@[^@\s,;]+\.[^@\s,;]+$/.test(email)) return back('Not saved: please enter one valid email address. Extra addresses go in "Other login emails".');
  const otherEmails = [...new Set(String(form.get('otherEmails') ?? '').toLowerCase().split(/[\s,;]+/)
    .filter(e => e.includes('@') && e !== email))].slice(0, 5);
  // Couples often share an address, so this is allowed, but worth pointing out.
  const shares = !email ? [] : findAllByEmail(directory, email).filter(m => m.id !== id).map(m => m.name);

  // A login is matched to its member by email, so they have to move together.
  // Leave a login alone if someone else shares it, or if this member keeps it.
  const oldEmail = rec.email?.trim().toLowerCase();
  if (oldEmail && oldEmail !== email && !otherEmails.includes(oldEmail)
    && !shares.length && !emailsOf(rec).includes(email)
    && !findAllByEmail(directory, oldEmail).some(m => m.id !== id)) {
    const result = await memberLogin(url.origin, token, { op: 'email', email: oldEmail, newEmail: email });
    if (!result.ok) return back(`Not saved: ${result.error}`);
    await changeOldSiteLoginEmail(oldEmail, email);
  }

  const before = structuredClone(rec);

  // Once someone is matched to the committee's spreadsheet, these come from it.
  const fromSheet = Boolean(rec.sheetKey);
  for (const key of TEXT_FIELDS) {
    if (key === 'memberSince' && fromSheet) continue;
    const value = String(form.get(key) ?? '').trim().slice(0, 200);
    if (value) (rec as unknown as Record<string, string>)[key] = key === 'email' ? value.toLowerCase() : value;
    else if (key !== 'name' && key !== 'email') delete rec[key];
  }
  if (otherEmails.length) rec.otherEmails = otherEmails;
  else delete rec.otherEmails;
  if (!fromSheet) {
    const renewed = String(form.get('lastRenewed') ?? '').trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(renewed)) rec.lastRenewed = renewed;
    else delete rec.lastRenewed;
    for (const flag of ['lifetime', 'voting'] as const) {
      if (form.get(flag) !== null) rec[flag] = true;
      else delete rec[flag];
    }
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

  await members.save(rec);
  await logChanges([{
    at: now, ...by, memberId: rec.id, memberName: rec.name,
    action: 'edit',
    changes: diffRecords(before, rec, LOGGED),
  }]);

  await emailContactChange(url.origin, before, rec, admin);

  let msg = 'Saved.';
  if (shares.length) msg += ` They share a login with ${shares.join(' and ')}.`;
  return redirect(`/members/admin/member?id=${encodeURIComponent(rec.id)}&msg=${encodeURIComponent(msg)}`, 303);
};
