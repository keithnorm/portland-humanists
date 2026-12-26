/** Shared helpers for member pages (labels, formatting, avatars). */
import type { MemberRecord, Contribution } from './membersStore';

/** Fields a member can hide from other members. */
export const HIDEABLE = ['email', 'phone', 'address', 'city', 'state', 'interests', 'photo'] as const;

export const FIELD_LABELS: Record<string, string> = {
  name: 'Name',
  email: 'Email',
  otherEmails: 'Other login emails',
  phone: 'Phone',
  address: 'Street address',
  city: 'City',
  state: 'State',
  zip: 'ZIP code',
  interests: 'HGP roles / activities',
  memberSince: 'Joined',
  lastRenewed: 'Last renewed',
  login: 'Login',
  committee: 'Committee',
  meetingDate: 'Meeting date',
  file: 'File',
  reader: 'Reader',
  text: 'Minutes',
  lifetime: 'Lifetime member',
  voting: 'Voting member',
  contributions: 'Contributions',
  hasPhoto: 'Photo',
  hidden: 'Hidden fields',
  title: 'Title',
  date: 'Recording date',
  uploadDate: 'Upload date',
  presenter: 'Presenter',
  description: 'Description',
  video: 'Video',
};

export const label = (field: string) => FIELD_LABELS[field] ?? field;

export function initials(name: string): string {
  return name.split(/\s+/).filter(Boolean).slice(0, 2).map(w => w[0]!.toUpperCase()).join('');
}

export function photoUrl(m: Pick<MemberRecord, 'id' | 'hasPhoto'>): string | null {
  return m.hasPhoto ? `/api/members/photo/${encodeURIComponent(m.id)}` : null;
}

export function formatMoney(n: number): string {
  return new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(n);
}

/** e.g. "$60.00", or blank when no amount was recorded. */
export const formatAmount = (n?: number): string => (n === undefined ? '' : formatMoney(n));

export function formatDay(iso?: string): string {
  if (!iso) return '';
  const d = new Date(iso.length === 10 ? `${iso}T12:00:00` : iso);
  return isNaN(d.getTime()) ? iso : new Intl.DateTimeFormat('en-US', { year: 'numeric', month: 'short', day: 'numeric' }).format(d);
}

export function formatWhen(iso: string): string {
  const d = new Date(iso);
  return isNaN(d.getTime()) ? iso : new Intl.DateTimeFormat('en-US', {
    year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit',
    timeZone: 'America/Los_Angeles',
  }).format(d);
}

export function sortedContributions(list?: Contribution[]): Contribution[] {
  return (list ?? []).slice().sort((a, b) => b.date.localeCompare(a.date));
}

export const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

/** e.g. "November 2022", or "November 2022 (Extra issue)". */
export function newsletterTitle(n: { month: string; note?: string }): string {
  const [year, month] = n.month.split('-');
  return `${MONTHS[Number(month) - 1]} ${year}${n.note ? ` (${n.note})` : ''}`;
}

/** Same person's name, ignoring case, punctuation and spacing. */
export const sameName = (a: string, b: string): boolean => {
  const plain = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  return plain(a) === plain(b);
};

export const RENEWAL_TYPES: Record<string, string> = { individual: 'Individual', joint: 'Joint', limited: 'Limited income' };

/** Today's date in Portland, YYYY-MM-DD. */
export const pacificDay = (d = new Date()): string => d.toLocaleDateString('en-CA', { timeZone: 'America/Los_Angeles' });

/** How many Sundays ahead the reading sign-up sheet shows. */
const SUNDAYS_AHEAD = 10;

/** The coming Sundays as YYYY-MM-DD, including today when it's a Sunday. */
export function comingSundays(today = pacificDay()): string[] {
  const d = new Date(`${today}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + ((7 - d.getUTCDay()) % 7));
  return Array.from({ length: SUNDAYS_AHEAD }, (_, i) =>
    new Date(d.getTime() + i * 7 * 86_400_000).toISOString().slice(0, 10));
}

/** The first Sunday of each month has music instead of a reading, so it's
    closed to sign-ups unless an admin enters a reader. */
export const MUSIC_SUNDAY = 'Music on the first Sunday';
export const isMusicSunday = (day: string): boolean => Number(day.slice(8)) <= 7;

/** e.g. "Sunday, January 3" */
export const sundayLabel = (day: string): string =>
  new Date(`${day}T12:00:00Z`).toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', timeZone: 'UTC' });

/** The link an admin would paste for a library video (for the edit form). */
export function videoLink(v: { youtubeId?: string; vimeoId?: string; vimeoHash?: string }): string {
  if (v.youtubeId) return `https://www.youtube.com/watch?v=${v.youtubeId}`;
  if (v.vimeoId) return `https://vimeo.com/${v.vimeoId}${v.vimeoHash ? `/${v.vimeoHash}` : ''}`;
  return '';
}
