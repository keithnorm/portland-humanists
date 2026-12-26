import type { APIRoute } from 'astro';
import { getDocuments, setDocuments, diffRecords, logChanges, type DocumentRecord } from '../../../../lib/membersStore';

export const prerender = false;

const MAX_TEXT = 200_000;
/** The log records that the minutes changed, not two full copies of them. */
const excerpt = (d: Partial<DocumentRecord>) =>
  ({ ...d, text: d.text && d.text.length > 80 ? `${d.text.slice(0, 80)}… (${d.text.length} characters)` : d.text });

// Admin add / edit / remove of meeting minutes.
export const POST: APIRoute = async ({ request, locals, redirect }) => {
  const admin = locals.member!;
  const form = await request.formData();
  const id = String(form.get('id') ?? '');
  const documents = await getDocuments();
  const by = { at: new Date().toISOString(), byEmail: admin.email, byName: admin.name };
  const toList = (msg: string) => redirect(`/members/admin/minutes?msg=${encodeURIComponent(msg)}`, 303);

  const existing = id ? documents.find(d => d.id === id) : undefined;
  if (id && !existing) return toList('Those minutes were not found.');

  if (form.get('op') === 'remove') {
    if (!existing) return toList('Those minutes were not found.');
    await setDocuments(documents.filter(d => d !== existing));
    await logChanges([{ ...by, memberId: existing.id, memberName: existing.title, action: 'minutes-remove', changes: [] }]);
    return toList(`Removed "${existing.title}".`);
  }

  const committee = String(form.get('committee') ?? '').trim().slice(0, 100);
  const date = String(form.get('date') ?? '').trim();
  const text = String(form.get('text') ?? '').replace(/\r\n/g, '\n').trim();
  // The form marks these required, so this only catches unusual cases.
  if (!committee || !/^\d{4}-\d{2}-\d{2}$/.test(date) || !text) {
    return toList('Not saved: a committee, a meeting date and the minutes are all needed.');
  }
  if (text.length > MAX_TEXT) return toList('Not saved: those minutes are too long. Try splitting them in two.');

  const record: DocumentRecord = existing ?? { id: `d-${crypto.randomUUID().slice(0, 8)}`, title: '', committee, text };
  const before: Partial<DocumentRecord> = existing ? structuredClone(existing) : {};
  if (!existing) documents.push(record);
  const title = String(form.get('title') ?? '').trim().slice(0, 200);
  Object.assign(record, { committee, date, text, title: title || `${committee} minutes` });

  await setDocuments(documents);
  const changes = diffRecords(excerpt(before), excerpt(record), ['title', 'committee', 'date', 'text'])
    .map(c => (c.field === 'date' ? { ...c, field: 'meetingDate' } : c));
  if (before.text !== undefined && before.text !== text && !changes.some(c => c.field === 'text')) {
    changes.push({ field: 'text', from: '', to: 'Edited' });
  }
  await logChanges([{ ...by, memberId: record.id, memberName: record.title, action: existing ? 'minutes-edit' : 'minutes-add', changes }]);
  return toList(existing ? 'Your changes were saved.' : 'The minutes were added. Members can read them now.');
};
