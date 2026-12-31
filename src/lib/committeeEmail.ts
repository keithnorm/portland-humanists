/**
 * Emails the Membership Committee through Netlify Forms, which sends each
 * submission of the committeeEmail form to the address set in Netlify.
 * Each message is saved first and removed once it's accepted, so the hourly
 * job can resend anything that failed.
 */
import fs from 'node:fs/promises';
import { committeeOutbox, type CommitteeEmail } from './membersStore';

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
