/**
 * Storage for members-only data (directory, reading signups, private videos).
 *
 * Uses Netlify Blobs in production. When Blobs isn't configured (plain
 * `astro dev` without `netlify dev`), falls back to JSON files in .data/
 * so the prototype is fully demoable locally.
 *
 * This data must never live in the git repo — the repo is public.
 */
import { getStore } from '@netlify/blobs';
import fs from 'node:fs/promises';
import path from 'node:path';

export interface MemberRecord {
  id: string;
  name: string;
  email: string;
  /** Other addresses they log in with (couples often share one of these too). */
  otherEmails?: string[];
  phone?: string;
  address?: string;
  city?: string;
  state?: string;
  zip?: string;
  memberSince?: string;
  interests?: string;
  /** Lifetime member (set by admins only; always visible to members). */
  lifetime?: boolean;
  /** Last renewal, YYYY-MM-DD (set by admins; visible only to the member and admins). */
  lastRenewed?: string;
  /** Voting member (set by admins only). */
  voting?: boolean;
  /** Contribution history (set by admins; visible only to the member and admins). */
  contributions?: Contribution[];
  /** True when the member has uploaded a photo (stored separately, see photos). */
  hasPhoto?: boolean;
  /** Field names the member has chosen to hide from other members. */
  hidden?: string[];
}

export interface Contribution {
  /** YYYY-MM-DD */
  date: string;
  /** Optional: the Treasurer keeps the amounts of record. */
  amount?: number;
  /** e.g. General, Scholarship */
  fund: string;
}

/** One entry per save that changed something (RFP: changes tracked/logged). */
export interface ChangeLogEntry {
  at: string;
  /** Who made the change. */
  byEmail: string;
  byName: string;
  memberId: string;
  memberName: string;
  action: 'edit' | 'add' | 'remove' | 'video-add' | 'video-edit' | 'video-remove'
    | 'minutes-add' | 'minutes-edit' | 'minutes-remove';
  changes: { field: string; from: string; to: string }[];
}

export interface ReadingSignup {
  eventSlug: string;
  userId: string;
  name: string;
  email: string;
  signedUpAt: string;
}

export interface VideoRecord {
  id: string;
  title: string;
  /** Recording date (YYYY-MM-DD). */
  date?: string;
  uploadDate?: string;
  presenter?: string;
  /** Who added it through the admin screen (blank for migrated videos). */
  addedBy?: string;
  youtubeId?: string;
  vimeoId?: string;
  vimeoHash?: string;
  description?: string;
}

export interface DocumentRecord {
  id: string;
  title: string;
  committee: string;
  date?: string;
  text: string;
}

const STORE_NAME = 'members-data';
const LOCAL_DIR = '.data';

// Sample data so the prototype renders something before real data is loaded.
const SEEDS: Record<string, unknown> = {
  directory: [
    { id: 'm1', name: 'Ada Lovelace', email: 'ada@example.org', phone: '503-555-0101', city: 'Portland', memberSince: '2019', interests: 'Mathematics, weaving', voting: true, contributions: [{ date: '2026-03-01', amount: 60, fund: 'General' }] },
    { id: 'm2', name: 'Carl Sagan', email: 'carl@example.org', phone: '503-555-0102', city: 'Beaverton', memberSince: '2021', interests: 'Astronomy, science outreach' },
    { id: 'm3', name: 'Zora Neale Hurston', email: 'zora@example.org', city: 'Portland', memberSince: '2020', interests: 'Anthropology, literature' },
  ] satisfies MemberRecord[],
  signups: [] satisfies ReadingSignup[],
  'auth-bridge': [],
  changelog: [] satisfies ChangeLogEntry[],
  documents: [] satisfies DocumentRecord[],
  videos: [
    { id: 'v1', title: 'Sample Members-Only Recording', date: '2026-06-14', youtubeId: 'lB6kdha6pp4', description: 'Placeholder — replace with an unlisted video. Real entries are stored in Netlify Blobs, not the public repo.' },
  ] satisfies VideoRecord[],
};

// In dev, always use gitignored .data/*.json files — transparent, easy to
// seed (see scripts/), and independent of the adapter's local Blobs
// emulation. Deployed builds always use Netlify Blobs.
const useLocalFiles = import.meta.env.DEV;

async function readLocal<T>(key: string): Promise<T | null> {
  try {
    const raw = await fs.readFile(path.join(LOCAL_DIR, `${key}.json`), 'utf8');
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

async function writeLocal(key: string, value: unknown): Promise<void> {
  await fs.mkdir(LOCAL_DIR, { recursive: true });
  await fs.writeFile(path.join(LOCAL_DIR, `${key}.json`), JSON.stringify(value, null, 2));
}

export async function readKey<T>(key: string): Promise<T> {
  if (useLocalFiles) {
    const value = await readLocal<T>(key);
    if (value !== null) return value;
  } else {
    // Strong consistency: the page re-renders immediately after a signup
    // write, and eventually-consistent reads (the default) return stale data.
    const store = getStore({ name: STORE_NAME, consistency: 'strong' });
    const value = await store.get(key, { type: 'json' });
    if (value !== null && value !== undefined) return value as T;
  }
  return structuredClone(SEEDS[key]) as T;
}

export async function writeKey(key: string, value: unknown): Promise<void> {
  if (useLocalFiles) {
    await writeLocal(key, value);
  } else {
    const store = getStore(STORE_NAME);
    await store.setJSON(key, value);
  }
}

export const getDirectory = () => readKey<MemberRecord[]>('directory');
export const setDirectory = (d: MemberRecord[]) => writeKey('directory', d);
export const getSignups = () => readKey<ReadingSignup[]>('signups');
export const setSignups = (s: ReadingSignup[]) => writeKey('signups', s);
export const getVideos = () => readKey<VideoRecord[]>('videos');
export const getDocuments = () => readKey<DocumentRecord[]>('documents');
export const setVideos = (v: VideoRecord[]) => writeKey('videos', v);
export const setDocuments = (d: DocumentRecord[]) => writeKey('documents', d);
export const getChangeLog = () => readKey<ChangeLogEntry[]>('changelog');

const CHANGELOG_LIMIT = 5000;

/** Append entries to the change log (newest first), skipping empty diffs. */
export async function logChanges(entries: ChangeLogEntry[]): Promise<void> {
  const real = entries.filter(e => e.changes.length > 0 || e.action.endsWith('remove'));
  if (!real.length) return;
  const log = await getChangeLog();
  await writeKey('changelog', [...real.reverse(), ...log].slice(0, CHANGELOG_LIMIT));
}

const show = (v: unknown): string => {
  if (v === undefined || v === null || v === '') return '';
  if (typeof v === 'boolean') return v ? 'Yes' : 'No';
  if (Array.isArray(v)) {
    return v.map(x => (typeof x === 'object' && x ? Object.values(x).join(' / ') : String(x))).join('; ');
  }
  return String(v);
};

/** Field-by-field diff of two records, for the change log. */
export function diffRecords<T extends object>(before: Partial<T>, after: Partial<T>, fields: (keyof T)[]) {
  const changes: { field: string; from: string; to: string }[] = [];
  for (const f of fields) {
    const from = show(before[f]);
    const to = show(after[f]);
    if (from !== to) changes.push({ field: String(f), from, to });
  }
  return changes;
}

// ---- Member photos (binary, kept out of the JSON directory) ----

const PHOTO_STORE = 'member-photos';
const PHOTO_DIR = path.join(LOCAL_DIR, 'photos');

export async function savePhoto(memberId: string, data: ArrayBuffer, contentType: string): Promise<void> {
  if (useLocalFiles) {
    await fs.mkdir(PHOTO_DIR, { recursive: true });
    await fs.writeFile(path.join(PHOTO_DIR, memberId), Buffer.from(data));
    await fs.writeFile(path.join(PHOTO_DIR, `${memberId}.type`), contentType);
  } else {
    await getStore(PHOTO_STORE).set(memberId, data, { metadata: { contentType } });
  }
}

export async function getPhoto(memberId: string): Promise<{ data: ArrayBuffer; contentType: string } | null> {
  if (useLocalFiles) {
    try {
      const buf = await fs.readFile(path.join(PHOTO_DIR, memberId));
      const contentType = await fs.readFile(path.join(PHOTO_DIR, `${memberId}.type`), 'utf8').catch(() => 'image/jpeg');
      return { data: buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer, contentType };
    } catch {
      return null;
    }
  }
  const result = await getStore({ name: PHOTO_STORE, consistency: 'strong' }).getWithMetadata(memberId, { type: 'arrayBuffer' });
  if (!result) return null;
  return { data: result.data, contentType: String(result.metadata?.contentType ?? 'image/jpeg') };
}

export async function deletePhoto(memberId: string): Promise<void> {
  if (useLocalFiles) {
    await fs.rm(path.join(PHOTO_DIR, memberId), { force: true });
    await fs.rm(path.join(PHOTO_DIR, `${memberId}.type`), { force: true });
  } else {
    await getStore(PHOTO_STORE).delete(memberId);
  }
}

/** Every address that identifies a member, lowercased, main one first. */
export function emailsOf(m: Pick<MemberRecord, 'email' | 'otherEmails'>): string[] {
  return [...new Set([m.email, ...(m.otherEmails ?? [])].filter(Boolean).map(e => e!.trim().toLowerCase()))];
}

/** All records a login belongs to. Couples often share one email address, so
    this can be more than one person. Main-address matches come first. */
export function findAllByEmail(directory: MemberRecord[], email: string): MemberRecord[] {
  const e = email.trim().toLowerCase();
  return directory.filter(m => emailsOf(m).includes(e))
    .sort((a, b) => Number(emailsOf(b)[0] === e) - Number(emailsOf(a)[0] === e));
}
export const findByEmail = (directory: MemberRecord[], email: string) => findAllByEmail(directory, email)[0];

// ---- Old-site logins (see netlify/functions/auth-bridge.ts) ----

interface BridgeAccount { username: string; email: string; hash: string }

/** Forget a removed member's old-site password. Otherwise the login bridge
    would create them a new account the next time they used it. */
export async function removeOldSiteLogin(email: string): Promise<boolean> {
  const accounts = await readKey<BridgeAccount[]>('auth-bridge');
  const rest = accounts.filter(a => a.email?.toLowerCase() !== email.toLowerCase());
  if (rest.length === accounts.length) return false;
  await writeKey('auth-bridge', rest);
  return true;
}

/** Keep the old-site login pointing at the member's current email. */
export async function changeOldSiteLoginEmail(from: string, to: string): Promise<void> {
  const accounts = await readKey<BridgeAccount[]>('auth-bridge');
  const account = accounts.find(a => a.email?.toLowerCase() === from.toLowerCase());
  if (!account) return;
  account.email = to.toLowerCase();
  await writeKey('auth-bridge', accounts);
}
