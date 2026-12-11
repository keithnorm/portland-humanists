import type { APIRoute } from 'astro';
import {
  getDirectory, setDirectory, diffRecords, logChanges, deletePhoto,
  type MemberRecord, type Contribution,
} from '../../../../lib/membersStore';
import { HIDEABLE } from '../../../../lib/memberFields';

export const prerender = false;

const TEXT_FIELDS = ['name', 'email', 'phone', 'address', 'city', 'state', 'interests', 'memberSince'] as const;
const LOGGED: (keyof MemberRecord)[] = [...TEXT_FIELDS, 'lifetime', 'voting', 'contributions', 'hidden'];

// Admin add / edit / remove of any member record (RFP #1: "Admin is allowed
// to add/delete/view/edit users"). Every change is written to the change log.
export const POST: APIRoute = async ({ request, locals, redirect }) => {
  const admin = locals.member!;
  const form = await request.formData();
  const id = String(form.get('id') ?? '');
  const op = String(form.get('op') ?? 'save');

  const directory = await getDirectory();
  const now = new Date().toISOString();
  const by = { byEmail: admin.email, byName: admin.name };

  if (op === 'remove') {
    const idx = directory.findIndex(m => m.id === id);
    if (idx === -1) return redirect('/members/admin?msg=' + encodeURIComponent('Member not found.'), 303);
    const [gone] = directory.splice(idx, 1);
    await setDirectory(directory);
    if (gone.hasPhoto) await deletePhoto(gone.id);
    await logChanges([{ at: now, ...by, memberId: gone.id, memberName: gone.name, action: 'remove', changes: [] }]);
    return redirect('/members/admin?msg=' + encodeURIComponent(`Removed ${gone.name}.`), 303);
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
    const amount = Number(String(amounts[i] ?? '').replace(/[$,\s]/g, ''));
    if (/^\d{4}-\d{2}-\d{2}$/.test(date) && Number.isFinite(amount) && amount > 0) {
      contributions.push({ date, amount, fund: (funds[i] ?? '').trim().slice(0, 60) || 'General' });
    }
  });
  if (contributions.length) rec.contributions = contributions;
  else delete rec.contributions;

  await setDirectory(directory);
  await logChanges([{
    at: now, ...by, memberId: rec.id, memberName: rec.name,
    action: isNew ? 'add' : 'edit',
    changes: diffRecords(before, rec, LOGGED),
  }]);
  return redirect(`/members/admin/member?id=${encodeURIComponent(rec.id)}&msg=${encodeURIComponent(isNew ? `Added ${rec.name}.` : 'Saved.')}`, 303);
};
