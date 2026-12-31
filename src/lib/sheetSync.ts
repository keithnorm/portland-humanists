/** Checks the Membership Committee's spreadsheet and updates the member list. */
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import {
  readKey, writeKey, members, sheetDecisions, diffRecords, logChanges,
  type ChangeLogEntry, type MemberRecord,
} from './membersStore';
import { readSheet, sheetConfigured } from './googleSheet';
import { parseSheet, compare, applySheet, SHEET_FIELDS, type SheetPerson } from './sheetMembers';

export interface SheetState {
  checkedAt?: string;
  /** Why the last check changed nothing. */
  error?: string;
  /** The last check found far fewer people. An admin can say that's right. */
  shrunk?: boolean;
  lastGoodAt?: string;
  /** The rows last applied to the member list, as a fingerprint, and when. */
  applied?: string;
  appliedAt?: string;
  people: SheetPerson[];
  warnings: string[];
}

const LOCAL_SHEET = '.data/sheet.json';
export const SHEET_NAME = 'Membership spreadsheet';

export const getSheetState = async () => (await readKey<SheetState | undefined>('sheet-state')) ?? { people: [], warnings: [] };
export const getDecisions = async () => new Set((await sheetDecisions.list()).map(d => d.id));
export const addDecisions = (ids: string[]) => sheetDecisions.save(...ids.map(id => ({ id })));
export const clearDecisions = async () => sheetDecisions.remove(...(await getDecisions()));

export async function sheetReady(): Promise<boolean> {
  return import.meta.env.DEV ? fs.access(LOCAL_SHEET).then(() => true, () => false) : sheetConfigured();
}
const rows = async (): Promise<string[][]> =>
  import.meta.env.DEV ? JSON.parse(await fs.readFile(LOCAL_SHEET, 'utf8')) : readSheet();

const DAY_MS = 24 * 60 * 60 * 1000;

/** Never adds, removes or invites anyone. Those wait for an admin.
    `force` accepts a big drop in people. `routine` is the hourly check, which
    leaves the database asleep (it's billed while awake) if the spreadsheet is
    the same as last time, except once a day. */
export async function syncSheet({ force = false, routine = false } = {}): Promise<{ ok: boolean; message: string }> {
  const state = await getSheetState();
  const checkedAt = new Date().toISOString();
  const stop = async (error: string, shrunk = false) => {
    await writeKey('sheet-state', { ...state, checkedAt, error, shrunk });
    return { ok: false, message: error };
  };
  let parsed: ReturnType<typeof parseSheet>;
  try {
    parsed = parseSheet(await rows());
  } catch (err) {
    return stop(err instanceof Error ? err.message : 'The spreadsheet could not be read.');
  }
  const { people, warnings } = parsed;
  if (!people.length) return stop('The spreadsheet looks empty, so nothing was changed.');
  if (!force && people.length < state.people.length * 0.8) {
    return stop(`The spreadsheet has ${people.length} people, down from ${state.people.length}. That's a big drop, so nothing was changed.`, true);
  }

  const applied = createHash('sha256').update(JSON.stringify(people)).digest('hex');
  if (routine && state.applied === applied && Date.now() - (Date.parse(state.appliedAt ?? '') || 0) < DAY_MS) {
    await writeKey('sheet-state', { ...state, checkedAt, lastGoodAt: checkedAt, error: undefined, shrunk: undefined });
    return { ok: true, message: 'The spreadsheet has not changed.' };
  }

  const decided = await getDecisions();
  let entries: ChangeLogEntry[] = [];
  await members.update(directory => {
    entries = [];
    let touched = false;
    for (const { member, person } of compare(directory, people, decided).linked) {
      const before = structuredClone(member);
      applySheet(member, person);
      touched ||= before.sheetKey !== member.sheetKey;
      const changes = diffRecords<MemberRecord>(before, member, [...SHEET_FIELDS]);
      if (changes.length) entries.push({ at: checkedAt, byEmail: '', byName: SHEET_NAME, memberId: member.id, memberName: member.name, action: 'edit', changes });
    }
    return touched || entries.length > 0;
  });
  await logChanges(entries);
  await writeKey('sheet-state', { checkedAt, lastGoodAt: checkedAt, applied, appliedAt: checkedAt, people, warnings } satisfies SheetState);
  return { ok: true, message: `Checked ${people.length} people in the spreadsheet. ${entries.length === 1 ? '1 member was' : `${entries.length} members were`} updated.` };
}
