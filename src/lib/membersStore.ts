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
  /** Which row of the Membership Committee's spreadsheet this is (see sheetMembers.ts). */
  sheetKey?: string;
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
    | 'minutes-add' | 'minutes-edit' | 'minutes-remove'
    | 'newsletter-add' | 'newsletter-edit' | 'newsletter-remove' | 'renewal-remove' | 'reading-edit';
  changes: { field: string; from: string; to: string }[];
}

/** One Sunday on the reading sign-up sheet. No record means it's open. */
export interface ReadingRecord {
  /** The Sunday, YYYY-MM-DD. Tied to the date, not to an event that may change. */
  id: string;
  reader?: string;
  /** Blank when an admin typed in someone who isn't on the member list. */
  memberId?: string;
  email?: string;
  /** Set by an admin when that Sunday has no reading, e.g. "Annual meeting". */
  skipped?: string;
  at: string;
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

export interface NewsletterRecord {
  id: string;
  /** Month of issue, YYYY-MM. */
  month: string;
  /** Set only when there's more to say than the month, e.g. "Extra issue". */
  note?: string;
}

export interface RenewalRecord {
  /** The PayPal order number, or free-<uuid> when nothing was paid. */
  id: string;
  at: string;
  /** Who it covers. The first is the member who renewed. */
  memberIds: string[];
  memberName: string;
  email: string;
  type: 'individual' | 'joint' | 'limited';
  /** As reported by the browser. An admin checks it against PayPal. */
  amount: number;
  paypalOrderId?: string;
  /** Joint renewals: the other person, as typed. */
  partnerName?: string;
  /** Asked to become a lifetime member. An admin decides. */
  wantsLifetime?: boolean;
  /** Older ones were confirmed or dismissed on the site. */
  status: 'received' | 'pending' | 'confirmed' | 'dismissed';
  handledBy?: string;
  handledAt?: string;
}

/** Someone who filled in the public Join form, waiting for an admin. */
export interface SignupRecord {
  /** The PayPal order number, or free-<uuid> when nothing was paid. */
  id: string;
  at: string;
  name: string;
  email: string;
  phone?: string;
  address?: string;
  city?: string;
  state?: string;
  zip?: string;
  type: 'individual' | 'joint' | 'limited' | 'newsletter';
  partnerName?: string;
  partnerPhone?: string;
  /** As reported by the browser. An admin checks it against PayPal. */
  amount: number;
  paypalOrderId?: string;
  wantsLifetime?: boolean;
  volunteer?: boolean;
  status: 'pending' | 'approved' | 'dismissed';
  memberIds?: string[];
  handledBy?: string;
  handledAt?: string;
}

/** An email to the Membership Committee that hasn't been accepted yet. */
export interface CommitteeEmail {
  id: string;
  at: string;
  subject: string;
  /** Who it's about. Replies go to this address. */
  name: string;
  email: string;
  message: string;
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
  'auth-bridge': [],
  changelog: [] satisfies ChangeLogEntry[],
  documents: [] satisfies DocumentRecord[],
  newsletters: [] satisfies NewsletterRecord[],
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

/** Changes the member list without losing anyone else's change: if the list
    was saved by someone else meanwhile, starts over from their version.
    `change` returns whether there's anything to save. False if it kept losing. */
export async function updateDirectory(change: (directory: MemberRecord[]) => boolean): Promise<boolean> {
  if (useLocalFiles) {
    const directory = await getDirectory();
    if (change(directory)) await setDirectory(directory);
    return true;
  }
  const store = getStore({ name: STORE_NAME, consistency: 'strong' });
  for (let i = 0; i < 4; i++) {
    const current = await store.getWithMetadata('directory', { type: 'json' });
    const directory = (current?.data ?? structuredClone(SEEDS.directory)) as MemberRecord[];
    if (!change(directory)) return true;
    const options = current?.etag ? { onlyIfMatch: current.etag } : { onlyIfNew: true as const };
    if ((await store.setJSON('directory', directory, options)).modified) return true;
  }
  return false;
}

export const getVideos = () => readKey<VideoRecord[]>('videos');
export const getDocuments = () => readKey<DocumentRecord[]>('documents');
export const setVideos = (v: VideoRecord[]) => writeKey('videos', v);
export const setDocuments = (d: DocumentRecord[]) => writeKey('documents', d);
export const getNewsletters = () => readKey<NewsletterRecord[]>('newsletters');
export const setNewsletters = (n: NewsletterRecord[]) => writeKey('newsletters', n);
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

// ---- Files (binary, kept out of the JSON lists) ----

interface StoredFile { data: ArrayBuffer; contentType: string }

function fileStore(name: string, localName: string, defaultType: string) {
  const dir = path.join(LOCAL_DIR, localName);
  return {
    async save(id: string, data: ArrayBuffer, contentType: string): Promise<void> {
      if (useLocalFiles) {
        await fs.mkdir(dir, { recursive: true });
        await fs.writeFile(path.join(dir, id), Buffer.from(data));
        await fs.writeFile(path.join(dir, `${id}.type`), contentType);
      } else {
        await getStore(name).set(id, data, { metadata: { contentType } });
      }
    },
    async get(id: string): Promise<StoredFile | null> {
      if (useLocalFiles) {
        try {
          const buf = await fs.readFile(path.join(dir, id));
          const contentType = await fs.readFile(path.join(dir, `${id}.type`), 'utf8').catch(() => defaultType);
          return { data: buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer, contentType };
        } catch {
          return null;
        }
      }
      const result = await getStore({ name, consistency: 'strong' }).getWithMetadata(id, { type: 'arrayBuffer' });
      if (!result) return null;
      return { data: result.data, contentType: String(result.metadata?.contentType ?? defaultType) };
    },
    async remove(id: string): Promise<void> {
      if (useLocalFiles) {
        await fs.rm(path.join(dir, id), { force: true });
        await fs.rm(path.join(dir, `${id}.type`), { force: true });
      } else {
        await getStore(name).delete(id);
      }
    },
  };
}

const photos = fileStore('member-photos', 'photos', 'image/jpeg');
export const savePhoto = photos.save;
export const getPhoto = photos.get;
export const deletePhoto = photos.remove;

export const officialFiles = fileStore('member-official-docs', 'official-docs', 'application/pdf');
export const newsletterFiles = fileStore('member-newsletters', 'newsletters', 'application/pdf');

// ---- One entry per key ----
// For things several members may save at the same moment (payments, sign-ups),
// where one shared list could lose somebody's entry.

function recordStore<T extends { id: string }>(name: string, localName: string) {
  const dir = path.join(LOCAL_DIR, localName);
  const file = (id: string) => path.join(dir, `${id}.json`);
  const strong = () => getStore({ name, consistency: 'strong' });
  const get = async (id: string): Promise<T | null> => {
    if (!useLocalFiles) return await strong().get(id, { type: 'json' }) as T | null;
    try {
      return JSON.parse(await fs.readFile(file(id), 'utf8')) as T;
    } catch {
      return null;
    }
  };
  return {
    get,
    async save(record: T): Promise<void> {
      if (!useLocalFiles) return void await getStore(name).setJSON(record.id, record);
      await fs.mkdir(dir, { recursive: true });
      await fs.writeFile(file(record.id), JSON.stringify(record, null, 2));
    },
    /** Saves only if nothing is there yet. False if someone got there first. */
    async create(record: T): Promise<boolean> {
      if (!useLocalFiles) return (await getStore(name).setJSON(record.id, record, { onlyIfNew: true })).modified;
      await fs.mkdir(dir, { recursive: true });
      return fs.writeFile(file(record.id), JSON.stringify(record, null, 2), { flag: 'wx' }).then(() => true, () => false);
    },
    async remove(id: string): Promise<void> {
      if (!useLocalFiles) return getStore(name).delete(id);
      await fs.rm(file(id), { force: true });
    },
    async list(): Promise<T[]> {
      const ids = useLocalFiles
        ? (await fs.readdir(dir).catch(() => [] as string[])).filter(f => f.endsWith('.json')).map(f => f.slice(0, -5))
        : (await strong().list()).blobs.map(b => b.key);
      return (await Promise.all(ids.map(get))).filter((x): x is Awaited<T> & T => !!x);
    },
  };
}

const renewals = recordStore<RenewalRecord>('member-renewals', 'renewals');
export const getRenewal = renewals.get;
export const createRenewal = renewals.create;
/** All renewals, newest first. */
export const getRenewals = async () => (await renewals.list()).sort((a, b) => b.at.localeCompare(a.at));

export const committeeOutbox = recordStore<CommitteeEmail>('committee-outbox', 'committee-outbox');

export const signups = recordStore<SignupRecord>('member-signups', 'join-signups');

export const readings = recordStore<ReadingRecord>('member-readings', 'readings');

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
