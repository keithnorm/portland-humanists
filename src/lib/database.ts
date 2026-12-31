/**
 * Records in Netlify Database (Postgres), one row each, so two people saving
 * different records at once can't undo each other's work. Netlify backs the
 * database up every day and before every deploy.
 *
 * Also used by netlify/functions, so nothing here may depend on Astro.
 */
import { getDatabase } from '@netlify/database';

export type Kind = 'member' | 'video' | 'minutes' | 'newsletter' | 'change' | 'renewal' | 'signup'
  | 'reading' | 'old-login' | 'sheet-decision';

let db: ReturnType<typeof getDatabase> | undefined;
const query = (text: string, params: unknown[]) =>
  (db ??= getDatabase()).sql.unsafe(text, params as never[]) as unknown as Promise<{ data: string }[]>;
const parse = <T>(rows: { data: string }[]) => rows.map(r => JSON.parse(r.data) as T);

const UPSERT = `INSERT INTO records (kind, id, data) VALUES ($1, $2, $3::json)
  ON CONFLICT (kind, id) DO UPDATE SET data = excluded.data, updated_at = now()`;

/** Oldest first. */
export async function listRecords<T>(kind: Kind): Promise<T[]> {
  return parse<T>(await query('SELECT data::text AS data FROM records WHERE kind = $1 ORDER BY position', [kind]));
}

export async function getRecord<T>(kind: Kind, id: string): Promise<T | null> {
  return parse<T>(await query('SELECT data::text AS data FROM records WHERE kind = $1 AND id = $2', [kind, id]))[0] ?? null;
}

/** Newest first, optionally only those where one field has this value. */
export async function newestRecords<T>(kind: Kind, limit: number, field?: string, value?: string): Promise<T[]> {
  return parse<T>(await query(
    `SELECT data::text AS data FROM records WHERE kind = $1 AND ($3::text IS NULL OR data->>$3::text = $4::text)
     ORDER BY position DESC LIMIT $2::int`, [kind, limit, field ?? null, value ?? null]));
}

/** Saves only if nothing is there yet. False if someone got there first. */
export async function createRecord(kind: Kind, record: { id: string }): Promise<boolean> {
  const rows = await query(
    'INSERT INTO records (kind, id, data) VALUES ($1, $2, $3::json) ON CONFLICT DO NOTHING RETURNING id AS data',
    [kind, record.id, JSON.stringify(record)]);
  return rows.length > 0;
}

export async function removeRecords(kind: Kind, ids: string[]): Promise<void> {
  if (ids.length) await query('DELETE FROM records WHERE kind = $1 AND id = ANY($2::text[])', [kind, ids]);
}

type Run = (text: string, params: unknown[]) => Promise<{ data: string }[]>;

/** All of it is saved, or none of it. */
async function transaction<T>(work: (run: Run) => Promise<T>): Promise<T> {
  const { pool } = getDatabase();
  try {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const result = await work(async (text, params) => (await client.query(text, params as never[])).rows);
      await client.query('COMMIT');
      return result;
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  } finally {
    await pool.end();
  }
}

export async function saveRecords(kind: Kind, records: { id: string }[]): Promise<void> {
  if (records.length === 1) return void await query(UPSERT, [kind, records[0]!.id, JSON.stringify(records[0])]);
  if (records.length) await transaction(async run => { for (const r of records) await run(UPSERT, [kind, r.id, JSON.stringify(r)]); });
}

/** Reads the whole list, lets `change` alter or add to it, and saves only the
    records that differ. Nobody else can change the list in between. */
export async function changeRecords<T extends { id: string }>(kind: Kind, change: (records: T[]) => boolean): Promise<void> {
  await transaction(async run => {
    await run('SELECT pg_advisory_xact_lock(hashtext($1))', [kind]);
    const rows = await run('SELECT data::text AS data FROM records WHERE kind = $1 ORDER BY position FOR UPDATE', [kind]);
    const records = parse<T>(rows);
    const before = new Map(records.map(r => [r.id, JSON.stringify(r)]));
    if (!change(records)) return;
    for (const r of records) {
      const now = JSON.stringify(r);
      if (before.get(r.id) !== now) await run(UPSERT, [kind, r.id, now]);
    }
  });
}

/** For netlify/functions/load-members.ts. A kind that already has records is
    left alone unless `replace`, which overwrites matching ids and deletes none.
    Returns what happened to each kind. */
export async function loadRecords(lists: Record<string, { id: string }[]>, replace: boolean): Promise<Record<string, string>> {
  return transaction(async run => {
    const result: Record<string, string> = {};
    for (const [kind, list] of Object.entries(lists)) {
      const count = async () => Number((await run('SELECT count(*)::text AS data FROM records WHERE kind = $1', [kind]))[0]!.data);
      const already = await count();
      if (already && !replace) { result[kind] = `skipped, ${already} already there`; continue; }
      await run(
        `INSERT INTO records (kind, id, data)
         SELECT $1, r.id, r.data::json FROM unnest($2::text[], $3::text[]) WITH ORDINALITY AS r(id, data, n) ORDER BY r.n
         ON CONFLICT (kind, id) DO UPDATE SET data = excluded.data, updated_at = now()`,
        [kind, list.map(r => r.id), list.map(r => JSON.stringify(r))]);
      result[kind] = `${list.length} loaded, ${await count()} in the database`;
    }
    return result;
  });
}
