import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';

export function createMemoryD1(migrations, { foreignKeys = false } = {}) {
  const sql = new DatabaseSync(':memory:');
  if (foreignKeys) sql.exec('PRAGMA foreign_keys = ON');
  for (const file of migrations) {
    sql.exec(readFileSync(new URL(`../migrations/${file}`, import.meta.url), 'utf8'));
  }

  function prepare(query, values = []) {
    return {
      bind: (...args) => prepare(query, args),
      first: async () => sql.prepare(query).get(...values) ?? null,
      all: async () => ({ results: sql.prepare(query).all(...values) }),
      run: async () => ({ meta: sql.prepare(query).run(...values) }),
      query,
      values,
    };
  }

  const DB = {
    prepare,
    async batch(statements) {
      sql.exec('BEGIN');
      try {
        const results = statements.map(statement => {
          const rows = sql.prepare(statement.query).all(...statement.values);
          return { results: rows, meta: { changes: sql.prepare('SELECT changes() AS n').get().n } };
        });
        sql.exec('COMMIT');
        return results;
      } catch (error) {
        sql.exec('ROLLBACK');
        throw error;
      }
    },
  };

  return { sql, DB };
}
