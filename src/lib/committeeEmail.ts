/**
 * Emails the Membership Committee through Netlify Forms, which sends each
 * submission of the committeeEmail form to the address set in Netlify.
 * Each message is saved first and removed once it's accepted, so the hourly
 * job can resend anything that failed.
 */
import fs from 'node:fs/promises';
import { committeeOutbox, diffRecords, type CommitteeEmail, type MemberRecord } from './membersStore';
import { label } from './memberFields';

async function deliver(origin: string, mail: CommitteeEmail): Promise<boolean> {
  try {
    if (import.meta.env.DEV) {
      await fs.access('.data/mail-down').then(() => { throw new Error('down'); }, () => {});
      await fs.appendFile('.data/sent-mail.txt', `Subject: ${mail.subject}\nReply to: ${mail.email}\n${mail.message}\n\n`);
    } else {
      const res = await fetch(`${origin}/committee-email.html`, {
        method: 'POST',
        body: new URLSearchParams({ 'form-name': 'committeeEmail', subject: mail.subject, name: mail.name, email: mail.email, message: mail.message }),
        signal: AbortSignal.timeout(8000),
      });
      if (!res.ok) throw new Error(String(res.status));
    }
    await committeeOutbox.remove(mail.id);
    return true;
  } catch (err) {
    console.log(`committee email not sent: ${err instanceof Error ? err.message : err}`);
    return false;
  }
}

/** Never throws: a failed email mustn't undo what the member just did. */
export async function emailCommittee(origin: string, mail: CommitteeEmail): Promise<void> {
  try {
    await committeeOutbox.save(mail);
  } catch (err) {
    console.log(`committee email not saved: ${err instanceof Error ? err.message : err}`);
  }
  await deliver(origin, mail);
}

export async function resendCommitteeEmails(origin: string): Promise<number> {
  // Leave very new ones alone: they may be on their way right now.
  const waiting = (await committeeOutbox.list()).filter(m => Date.now() - Date.parse(m.at) > 60_000);
  let sent = 0;
  for (const mail of waiting.slice(0, 20)) if (await deliver(origin, mail)) sent++;
  return sent;
}

/** The committee keeps its own copy of these in a spreadsheet, so tell them
    when one changes here. `by` is whoever changed it, and gets any reply. */
export async function emailContactChange(origin: string, before: MemberRecord, after: MemberRecord, by: { name: string; email: string }): Promise<void> {
  const changes = diffRecords(before, after, ['name', 'email', 'phone', 'address', 'city', 'state', 'zip']);
  if (!changes.length) return;
  const own = by.email.toLowerCase() === before.email?.toLowerCase();
  await emailCommittee(origin, {
    id: `change-${crypto.randomUUID()}`, at: new Date().toISOString(), name: after.name, email: by.email,
    subject: `Contact info changed: ${after.name}`,
    message: [
      own ? `${before.name} updated their contact info on the website:` : `${by.name} updated ${before.name}'s contact info on the website:`, '',
      ...changes.map(c => `${label(c.field)}: ${c.to || '(removed)'} (was ${c.from || 'blank'})`),
      '', 'Please update the membership spreadsheet to match.',
    ].join('\n'),
  });
}
