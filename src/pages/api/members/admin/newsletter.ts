import type { APIRoute } from 'astro';
import { getNewsletters, setNewsletters, newsletterFiles, logChanges, type NewsletterRecord } from '../../../../lib/membersStore';
import { newsletterTitle } from '../../../../lib/memberFields';

export const prerender = false;

// Netlify won't accept a request much bigger than this.
const MAX_BYTES = 4 * 1024 * 1024;

// Admin add / replace / remove of newsletter PDFs.
export const POST: APIRoute = async ({ request, locals, redirect }) => {
  const admin = locals.member!;
  const form = await request.formData();
  const by = { at: new Date().toISOString(), byEmail: admin.email, byName: admin.name };
  const back = (msg: string) => redirect(`/members/admin/newsletters?msg=${encodeURIComponent(msg)}`, 303);
  const issues = await getNewsletters();

  if (form.get('op') === 'remove') {
    const issue = issues.find(n => n.id === form.get('id'));
    if (!issue) return back('That newsletter was not found.');
    await setNewsletters(issues.filter(n => n !== issue));
    await newsletterFiles.remove(issue.id);
    await logChanges([{ ...by, memberId: issue.id, memberName: newsletterTitle(issue), action: 'newsletter-remove', changes: [] }]);
    return back(`Removed the ${newsletterTitle(issue)} newsletter.`);
  }

  const month = `${form.get('year')}-${form.get('month')}`;
  const note = String(form.get('note') ?? '').trim().slice(0, 60) || undefined;
  const file = form.get('file');
  if (!/^20\d{2}-(0[1-9]|1[0-2])$/.test(month)) return back('Not saved: please choose the month and year.');
  if (!(file instanceof File) || !file.size) return back('Not saved: please choose the newsletter file.');
  if (file.size > MAX_BYTES) return back('Not saved: that file is over 4 MB. Try saving it as a smaller PDF.');
  const data = await file.arrayBuffer();
  if (new TextDecoder('latin1').decode(data.slice(0, 1024)).indexOf('%PDF-') === -1) {
    return back('Not saved: that file isn\'t a PDF. In Word, choose Save As and pick PDF.');
  }

  // Same month and label: this is a corrected copy, so replace it.
  const existing = issues.find(n => n.month === month && (n.note ?? '') === (note ?? ''));
  const issue: NewsletterRecord = existing ?? { id: `n-${crypto.randomUUID().slice(0, 8)}`, month, ...(note && { note }) };
  await newsletterFiles.save(issue.id, data, 'application/pdf');
  if (!existing) await setNewsletters([...issues, issue]);
  await logChanges([{
    ...by, memberId: issue.id, memberName: newsletterTitle(issue), action: existing ? 'newsletter-edit' : 'newsletter-add',
    changes: [{ field: 'file', from: existing ? 'Earlier copy' : '', to: file.name.slice(0, 120) }],
  }]);
  return back(existing ? `Replaced the ${newsletterTitle(issue)} newsletter.` : `Added the ${newsletterTitle(issue)} newsletter. Members can read it now.`);
};
