// Reading the database's own table list and foreign keys, and deleting a set of rows across many
// tables in a safe order. Shared by deleteOrganizationCompletely (services/sandbox.ts) and the
// clear-records maintenance task (services/ops-tasks.ts), so a fix here reaches both.

import type { Tx } from './db';

/** Quotes a table or column name for SQL. */
export const q = (ident: string) => `"${ident.replace(/"/g, '""')}"`;

const CHUNK = 1000;
/** Splits a list into parts of at most `n` (keeps each query's parameter list a sensible size). */
export const chunks = <T>(xs: T[], n = CHUNK) => Array.from({ length: Math.ceil(xs.length / n) }, (_, i) => xs.slice(i * n, i * n + n));

export interface ForeignKey {
  child: string;
  column: string;
  parent: string;
  parentColumn: string;
  nullable: boolean;
}
export interface TableInfo {
  /** Column name → SQL type */
  columns: Map<string, string>;
  hasId: boolean;
}
export interface Catalog {
  tables: Map<string, TableInfo>;
  fks: ForeignKey[];
}

/** Every table, its columns, and every foreign key in the database. */
export async function readCatalog(tx: Tx): Promise<Catalog> {
  const cols = await tx.$queryRawUnsafe<{ table: string; column: string; type: string }[]>(
    `SELECT c.relname AS "table", a.attname AS "column", format_type(a.atttypid, a.atttypmod) AS "type"
       FROM pg_attribute a
       JOIN pg_class c ON c.oid = a.attrelid
       JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = current_schema() AND c.relkind IN ('r', 'p') AND a.attnum > 0 AND NOT a.attisdropped`,
  );
  const tables = new Map<string, TableInfo>();
  for (const r of cols) {
    if (r.table === '_prisma_migrations') continue;
    const t = tables.get(r.table) ?? { columns: new Map(), hasId: false };
    t.columns.set(r.column, r.type);
    if (r.column === 'id') t.hasId = true;
    tables.set(r.table, t);
  }
  const fkRows = await tx.$queryRawUnsafe<{ child: string; parent: string; columns: string[]; parentColumns: string[]; nullable: boolean[] }[]>(
    `SELECT c.relname AS child, p.relname AS parent,
            array(SELECT a.attname::text FROM unnest(k.conkey) WITH ORDINALITY u(n, i) JOIN pg_attribute a ON a.attrelid = k.conrelid AND a.attnum = u.n ORDER BY u.i) AS columns,
            array(SELECT a.attname::text FROM unnest(k.confkey) WITH ORDINALITY u(n, i) JOIN pg_attribute a ON a.attrelid = k.confrelid AND a.attnum = u.n ORDER BY u.i) AS "parentColumns",
            array(SELECT NOT a.attnotnull FROM unnest(k.conkey) WITH ORDINALITY u(n, i) JOIN pg_attribute a ON a.attrelid = k.conrelid AND a.attnum = u.n ORDER BY u.i) AS nullable
       FROM pg_constraint k
       JOIN pg_class c ON c.oid = k.conrelid
       JOIN pg_namespace n ON n.oid = c.relnamespace
       JOIN pg_class p ON p.oid = k.confrelid
      WHERE k.contype = 'f' AND n.nspname = current_schema()`,
  );
  const fks: ForeignKey[] = fkRows.map((f) => {
    // Every relation in this schema is a single column pointing at an "id". Anything else
    // would need more care than this routine takes, so it refuses instead of guessing.
    if (f.columns.length !== 1 || f.parentColumns[0] !== 'id') throw new Error(`Can't delete safely: foreign key ${f.child}(${f.columns.join(',')}) → ${f.parent}(${f.parentColumns.join(',')}) isn't a plain id link`);
    return { child: f.child, column: f.columns[0]!, parent: f.parent, parentColumn: 'id', nullable: f.nullable[0]! };
  });
  for (const f of fks) if (!tables.get(f.parent)?.hasId) throw new Error(`Can't delete safely: ${f.parent} is referenced but has no id column`);
  return { tables, fks };
}

/**
 * Deletes exactly the rows given (by id, per table) inside the caller's transaction:
 *  1. empties the optional links on those rows (this breaks reference loops such as
 *     BOL → file → receipt → BOL, or site → file → rental → site), then
 *  2. deletes table by table, children before parents (only required links are left; a loop
 *     among them is refused), checking that each delete removed exactly the rows asked for.
 * Ids must be unique per table. Anything else that points at these rows (link tables with no id,
 * kept rows) is the caller's to deal with first. Returns the rows deleted per table.
 */
export async function deleteRowsInFkOrder(tx: Tx, { tables, fks }: Catalog, idsByTable: Map<string, string[]>): Promise<Record<string, number>> {
  const idType = (t: string) => tables.get(t)!.columns.get('id')!;
  const ids = (t: string) => idsByTable.get(t) ?? [];
  for (const t of idsByTable.keys()) if (!tables.get(t)?.hasId) throw new Error(`Can't delete safely: ${t} has no id column`);

  for (const f of fks) {
    if (!f.nullable || !ids(f.child).length) continue;
    for (const part of chunks(ids(f.child))) await tx.$executeRawUnsafe(`UPDATE ${q(f.child)} SET ${q(f.column)} = NULL WHERE id = ANY($1::${idType(f.child)}[]) AND ${q(f.column)} IS NOT NULL`, part);
  }

  const out: Record<string, number> = {};
  const pending = new Set([...idsByTable.keys()].filter((t) => ids(t).length));
  while (pending.size) {
    const ready = [...pending].filter((t) => !fks.some((f) => !f.nullable && f.parent === t && f.child !== t && pending.has(f.child)));
    if (!ready.length) throw new Error(`Can't delete safely: required links loop between ${[...pending].join(', ')}`);
    for (const t of ready) {
      let n = 0;
      for (const part of chunks(ids(t))) n += await tx.$executeRawUnsafe(`DELETE FROM ${q(t)} WHERE id = ANY($1::${idType(t)}[])`, part);
      if (n !== ids(t).length) throw new Error(`Deleting ${t}: expected ${ids(t).length} row(s), deleted ${n}`);
      out[t] = n;
      pending.delete(t);
    }
  }
  return out;
}
