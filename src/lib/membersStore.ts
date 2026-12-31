/**
 * Storage for members-only data (directory, reading signups, private videos).
 *
 * On Netlify, records are in Netlify Database (see database.ts). PDFs, photos,
 * unsent committee emails and the last copy of the spreadsheet are in Netlify
 * Blobs. `astro dev` uses gitignored files in .data/ for all of it, so it runs
 * with no setup.
 *
 * This data must never live in the git repo — the repo is public.
 */
import { getStore } from '@netlify/blobs';
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  listRecords, getRecord, newestRecords, createRecord, saveRecords, removeRecords, changeRecords, type Kind,
} from './database';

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
  id?: string;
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

// Sample data so `astro dev` has something to show.
const SEEDS: Record<string, unknown> = {
  directory: [
    { id: 'm1', name: 'Ada Lovelace', email: 'ada@example.org', phone: '503-555-0101', city: 'Portland', memberSince: '2019', interests: 'Mathematics, weaving', voting: true, contributions: [{ date: '2026-03-01', amount: 60, fund: 'General' }] },
    { id: 'm2', name: 'Carl Sagan', email: 'carl@example.org', phone: '503-555-0102', city: 'Beaverton', memberSince: '2021', interests: 'Astronomy, science outreach' },
    { id: 'm3', name: 'Zora Neale Hurston', email: 'zora@example.org', city: 'Portland', memberSince: '2020', interests: 'Anthropology, literature' },
  ] satisfies MemberRecord[],
  videos: [
    { id: 'v1', title: 'Sample Members-Only Recording', date: '2026-06-14', youtubeId: 'lB6kdha6pp4', description: 'Placeholder — replace with an unlisted video. Real entries are stored privately, not in the public repo.' },
  ] satisfies VideoRecord[],
};

const useLocalFiles = import.meta.env.DEV;
/** MEMBERS_TEST_DB=1 makes `astro dev` use the database at NETLIFY_DB_URL. */
const useLocalLists = useLocalFiles && !process.env.MEMBERS_TEST_DB;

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

// ---- Lists of records ----

function records<T extends { id: string }>(kind: Kind, localName: string) {
  const local = async () => (await readLocal<T[]>(localName)) ?? structuredClone(SEEDS[localName] ?? []) as T[];
  const saveLocal = async (changed: T[]) => {
    const all = await local();
    for (const r of changed) {
      const i = all.findIndex(x => x.id === r.id);
      if (i === -1) all.push(r);
      else all[i] = r;
    }
    await writeLocal(localName, all);
  };
  return {
    list: (): Promise<T[]> => useLocalLists ? local() : listRecords<T>(kind),
    get: async (id: string): Promise<T | null> =>
      useLocalLists ? (await local()).find(r => r.id === id) ?? null : getRecord<T>(kind, id),
    /** Adds or replaces these records and leaves the rest alone. */
    save: (...changed: T[]): Promise<void> => useLocalLists ? saveLocal(changed) : saveRecords(kind, changed),
    /** Saves only if nothing is there yet. False if someone got there first. */
    async create(record: T): Promise<boolean> {
      if (!useLocalLists) return createRecord(kind, record);
      if ((await local()).some(r => r.id === record.id)) return false;
      await saveLocal([record]);
      return true;
    },
    async remove(...ids: string[]): Promise<void> {
      if (!useLocalLists) return removeRecords(kind, ids);
      await writeLocal(localName, (await local()).filter(r => !ids.includes(r.id)));
    },
    /** Changes several records together, based on what's there right now.
        `change` returns whether there's anything to save. */
    async update(change: (all: T[]) => boolean): Promise<void> {
      if (!useLocalLists) return changeRecords(kind, change);
      const all = await local();
      if (change(all)) await writeLocal(localName, all);
    },
  };
}

export const members = records<MemberRecord>('member', 'directory');
export const videos = records<VideoRecord>('video', 'videos');
export const documents = records<DocumentRecord>('minutes', 'documents');
export const newsletters = records<NewsletterRecord>('newsletter', 'newsletters');
export const signups = records<SignupRecord>('signup', 'signups');
export const readings = records<ReadingRecord>('reading', 'readings');
export const sheetDecisions = records<{ id: string }>('sheet-decision', 'sheet-decisions');

export const getDirectory = members.list;
export const getVideos = videos.list;
export const getDocuments = documents.list;
export const getNewsletters = newsletters.list;

const renewals = records<RenewalRecord>('renewal', 'renewals');
export const getRenewal = renewals.get;
export const createRenewal = renewals.create;
/** All renewals, newest first. */
export const getRenewals = async () => (await renewals.list()).sort((a, b) => b.at.localeCompare(a.at));

const changelog = records<ChangeLogEntry & { id: string }>('change', 'changelog');
const CHANGELOG_LIMIT = 5000;

/** Newest first. Every change is kept; this returns the latest 5,000. */
export async function getChangeLog(memberId?: string): Promise<ChangeLogEntry[]> {
  if (!useLocalLists) return newestRecords<ChangeLogEntry>('change', CHANGELOG_LIMIT, memberId && 'memberId', memberId);
  return (await changelog.list()).filter(e => !memberId || e.memberId === memberId).reverse().slice(0, CHANGELOG_LIMIT);
}

/** Add entries to the change log, skipping empty diffs. */
export async function logChanges(entries: ChangeLogEntry[]): Promise<void> {
  const real = entries.filter(e => e.changes.length > 0 || e.action.endsWith('remove'));
  await changelog.save(...real.map(e => ({ ...e, id: crypto.randomUUID() })));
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

// ---- Committee emails waiting to be sent ----
// In Blobs, not the database, because this is checked every hour and each check
// would otherwise wake the database, which costs money.

const OUTBOX = 'committee-outbox';
const outboxDir = path.join(LOCAL_DIR, OUTBOX);
export const committeeOutbox = {
  async save(mail: CommitteeEmail): Promise<void> {
    if (!useLocalFiles) return void await getStore(OUTBOX).setJSON(mail.id, mail);
    await fs.mkdir(outboxDir, { recursive: true });
    await fs.writeFile(path.join(outboxDir, `${mail.id}.json`), JSON.stringify(mail, null, 2));
  },
  async remove(id: string): Promise<void> {
    if (!useLocalFiles) return getStore(OUTBOX).delete(id);
    await fs.rm(path.join(outboxDir, `${id}.json`), { force: true });
  },
  async list(): Promise<CommitteeEmail[]> {
    if (useLocalFiles) {
      const files = await fs.readdir(outboxDir).catch(() => [] as string[]);
      return Promise.all(files.map(async f => JSON.parse(await fs.readFile(path.join(outboxDir, f), 'utf8'))));
    }
    const store = getStore({ name: OUTBOX, consistency: 'strong' });
    const { blobs } = await store.list();
    return (await Promise.all(blobs.map(b => store.get(b.key, { type: 'json' })))).filter(Boolean);
  },
};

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

export interface OldSiteLogin { id: string; username: string; email: string; hash: string }
export const oldSiteLogins = records<OldSiteLogin>('old-login', 'auth-bridge');

/** Forget a removed member's old-site password. Otherwise the login bridge
    would create them a new account the next time they used it. */
export async function removeOldSiteLogin(email: string): Promise<void> {
  const theirs = (await oldSiteLogins.list()).filter(a => a.email?.toLowerCase() === email.toLowerCase());
  if (theirs.length) await oldSiteLogins.remove(...theirs.map(a => a.id));
}

/** Keep the old-site login pointing at the member's current email. */
export async function changeOldSiteLoginEmail(from: string, to: string): Promise<void> {
  const account = (await oldSiteLogins.list()).find(a => a.email?.toLowerCase() === from.toLowerCase());
  if (account) await oldSiteLogins.save({ ...account, email: to.toLowerCase() });
}
