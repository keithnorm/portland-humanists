/** Checks the Membership Committee's spreadsheet and updates the member list. */
import fs from 'node:fs/promises';
import {
  readKey, writeKey, updateDirectory, diffRecords, logChanges,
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
  people: SheetPerson[];
  warnings: string[];
}

const LOCAL_SHEET = '.data/sheet.json';
export const SHEET_NAME = 'Membership spreadsheet';

export const getSheetState = async () => (await readKey<SheetState | undefined>('sheet-state')) ?? { people: [], warnings: [] };
export const getDecisions = async () => new Set((await readKey<string[] | undefined>('sheet-decisions')) ?? []);
export const setDecisions = (d: Set<string>) => writeKey('sheet-decisions', [...d]);

export async function sheetReady(): Promise<boolean> {
  return import.meta.env.DEV ? fs.access(LOCAL_SHEET).then(() => true, () => false) : sheetConfigured();
}
const rows = async (): Promise<string[][]> =>
  import.meta.env.DEV ? JSON.parse(await fs.readFile(LOCAL_SHEET, 'utf8')) : readSheet();

/** Never adds, removes or invites anyone. Those wait for an admin. */
export async function syncSheet(force = false): Promise<{ ok: boolean; message: string }> {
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

  const decided = await getDecisions();
  let entries: ChangeLogEntry[] = [];
  const saved = await updateDirectory(directory => {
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
  if (!saved) return stop('The member list was being changed at the same time. This will try again within an hour.');
  await logChanges(entries);
  await writeKey('sheet-state', { checkedAt, lastGoodAt: checkedAt, people, warnings } satisfies SheetState);
  return { ok: true, message: `Checked ${people.length} people in the spreadsheet. ${entries.length === 1 ? '1 member was' : `${entries.length} members were`} updated.` };
}
