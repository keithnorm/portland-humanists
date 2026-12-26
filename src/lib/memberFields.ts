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

/** The link an admin would paste for a library video (for the edit form). */
export function videoLink(v: { youtubeId?: string; vimeoId?: string; vimeoHash?: string }): string {
  if (v.youtubeId) return `https://www.youtube.com/watch?v=${v.youtubeId}`;
  if (v.vimeoId) return `https://vimeo.com/${v.vimeoId}${v.vimeoHash ? `/${v.vimeoHash}` : ''}`;
  return '';
}
