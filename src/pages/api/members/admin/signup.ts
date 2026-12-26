import type { APIRoute } from 'astro';
import {
  getDirectory, setDirectory, findAllByEmail, signups, diffRecords, logChanges,
  type ChangeLogEntry, type MemberRecord,
} from '../../../../lib/membersStore';
import { pacificDay, sameName } from '../../../../lib/memberFields';
import { memberLogin } from '../../../../lib/memberLogins';
import { SESSION_COOKIE } from '../../../../lib/identity';

export const prerender = false;

// Admin approves a signup (creates the member, or renews them if they're
// already on the list, and emails a login link) or dismisses it.
export const POST: APIRoute = async ({ request, locals, redirect, cookies, url }) => {
  const admin = locals.member!;
  const form = await request.formData();
  const by = { at: new Date().toISOString(), byEmail: admin.email, byName: admin.name };
  const back = (msg: string) => redirect(`/members/admin/signups?msg=${encodeURIComponent(msg)}`, 303);

  const signup = await signups.get(String(form.get('id') ?? '').replace(/[^\w-]/g, ''));
  if (!signup) return back('That signup was not found.');
  if (signup.status !== 'pending') return back('That signup was already handled.');
  const handled = { handledBy: admin.name, handledAt: by.at };

  if (form.get('op') === 'dismiss') {
    await signups.save({ ...signup, status: 'dismissed', ...handled });
    return back(`Dismissed the signup from ${signup.name}. Nothing was sent to them.`);
  }
  if (signup.type === 'newsletter') {
    await signups.save({ ...signup, status: 'approved', ...handled });
    return back(`Marked ${signup.name} as done.`);
  }

  const amount = Math.round(Number(form.get('amount') || 0) * 100) / 100;
  if (!Number.isFinite(amount) || amount < 0) return back('Not approved: please check the amount.');
  const partnerEmail = String(form.get('partnerEmail') ?? '').trim().toLowerCase();
  if (partnerEmail && !/^[^@\s,;]+@[^@\s,;]+\.[^@\s,;]+$/.test(partnerEmail)) return back('Not approved: please check the second person\'s email address.');

  const directory = await getDirectory();
  const day = pacificDay(new Date(signup.at));
  const entries: ChangeLogEntry[] = [];
  const address = { address: signup.address, city: signup.city, state: signup.state, zip: signup.zip };

  const put = (existing: MemberRecord | undefined, details: Partial<MemberRecord> & { name: string; email: string }, paid: number) => {
    const rec: MemberRecord = existing ?? { id: `m-${crypto.randomUUID().slice(0, 8)}`, name: details.name, email: details.email, memberSince: day };
    const before: Partial<MemberRecord> = existing ? structuredClone(existing) : {};
    // For someone already on the list, only fill in blanks. What they typed
    // here isn't proof of who they are, so it never replaces what's on file.
    for (const [k, v] of Object.entries(details)) {
      if (v && !(rec as unknown as Record<string, unknown>)[k]) (rec as unknown as Record<string, unknown>)[k] = v;
    }
    if (!rec.lastRenewed || rec.lastRenewed < day) rec.lastRenewed = day;
    if (paid > 0) rec.contributions = [...(rec.contributions ?? []), { date: day, amount: paid, fund: 'General' }];
    if (signup.wantsLifetime && form.get('lifetime') === 'yes') rec.lifetime = true;
    if (!existing) directory.push(rec);
    entries.push({
      ...by, memberId: rec.id, memberName: rec.name, action: existing ? 'edit' : 'add',
      changes: diffRecords(before, rec, ['name', 'email', 'phone', 'address', 'city', 'state', 'zip', 'memberSince', 'lastRenewed', 'lifetime', 'contributions']),
    });
    return rec;
  };

  const chosen = String(form.get('memberId') ?? '');
  const matches = findAllByEmail(directory, signup.email);
  const existing = matches.find(m => m.id === chosen);
  if (chosen && !existing) return back('Not approved: that member is no longer on the list. Please try again.');
  const people = [put(existing, { name: signup.name, email: signup.email, phone: signup.phone, ...address }, amount)];
  if (signup.partnerName) {
    const email = partnerEmail || signup.email;
    const known = findAllByEmail(directory, email).find(m => m !== people[0] && sameName(m.name, signup.partnerName!));
    people.push(put(known, { name: signup.partnerName, email, phone: signup.partnerPhone, ...address }, 0));
  }

  await setDirectory(directory);
  await signups.save({ ...signup, amount, status: 'approved', memberIds: people.map(p => p.id), ...handled });
  await logChanges(entries);

  const token = cookies.get(SESSION_COOKIE)?.value;
  const sent: string[] = [], working: string[] = [], failed: string[] = [];
  for (const email of new Set(people.map(p => p.email.toLowerCase()))) {
    const who = people.find(p => p.email.toLowerCase() === email)!;
    const result = await memberLogin(url.origin, token, { op: 'invite', email, name: who.name });
    (!result.ok ? failed : result.login === 'active' ? working : sent).push(email);
  }
  return back([
    `Approved. ${people.map(p => p.name).join(' and ')} ${people.length > 1 ? 'are' : 'is'} on the member list.`,
    sent.length && `A login link is on its way to ${sent.join(' and ')}.`,
    working.length && `${working.join(' and ')} already has a working login.`,
    failed.length && `The login link to ${failed.join(' and ')} was NOT sent. Open the member's page and use "Send login invitation".`,
  ].filter(Boolean).join(' '));
};
