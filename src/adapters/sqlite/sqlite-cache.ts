/**
 * SqliteCache — SQLite-backed Cache adapter.
 *
 * A durable implementation of the `Cache` port (the same one InMemoryCache and
 * RedisCache implement), so SWR-cached responses survive process restarts
 * without requiring Redis. Stale-while-revalidate semantics live in `SwrCache`;
 * this layer only stores key → value with an optional expiry.
 *
 * Values are JSON-serialized. `expires_at` is epoch ms (null = never expires).
 * Expired rows are deleted when read, and swept in bulk every
 * `PURGE_EVERY_WRITES` writes so entries that are never read again do not
 * accumulate.
 */

import type { Database, Statement } from "better-sqlite3";
import type { Cache } from "../../ports/cache.js";
import { ensureSchema } from "./schema.js";

interface CacheRow {
  value: string;
  expires_at: number | null;
}

const PURGE_EVERY_WRITES = 500;

export class SqliteCache implements Cache {
  private readonly selectStmt: Statement<[string], CacheRow>;
  private readonly upsertStmt: Statement<[string, string, number | null]>;
  private readonly deleteStmt: Statement<[string]>;
  private readonly deleteLikeStmt: Statement<[string]>;
  private readonly purgeStmt: Statement<[number]>;
  private writesSincePurge = 0;

  constructor(db: Database) {
    ensureSchema(db);
    this.selectStmt = db.prepare(
      "SELECT value, expires_at FROM cache_entries WHERE key = ?",
    );
    this.upsertStmt = db.prepare(
      `INSERT OR REPLACE INTO cache_entries (key, value, expires_at)
       VALUES (?, ?, ?)`,
    );
    this.deleteStmt = db.prepare("DELETE FROM cache_entries WHERE key = ?");
    this.deleteLikeStmt = db.prepare(
      "DELETE FROM cache_entries WHERE key LIKE ? ESCAPE '\\'",
    );
    this.purgeStmt = db.prepare(
      "DELETE FROM cache_entries WHERE expires_at IS NOT NULL AND expires_at <= ?",
    );
  }

  async get<T>(key: string): Promise<T | null> {
    const row = this.selectStmt.get(key);
    if (!row) return null;
    if (row.expires_at !== null && row.expires_at <= Date.now()) {
      this.deleteStmt.run(key);
      return null;
    }
    try {
      return JSON.parse(row.value) as T;
    } catch {
      return null; // unreadable row: treat as a miss
    }
  }

  async set<T>(key: string, value: T, ttlSeconds?: number): Promise<void> {
    const expiresAt =
      ttlSeconds === undefined ? null : Date.now() + ttlSeconds * 1000;
    this.upsertStmt.run(key, JSON.stringify(value), expiresAt);

    if (++this.writesSincePurge >= PURGE_EVERY_WRITES) {
      this.purgeExpired();
    }
  }

  async deletePattern(pattern: string): Promise<number> {
    // Translate the glob `*` wildcard to SQL LIKE `%`, escaping LIKE specials.
    const like = pattern
      .replace(/\\/g, "\\\\")
      .replace(/%/g, "\\%")
      .replace(/_/g, "\\_")
      .replace(/\*/g, "%");
    return this.deleteLikeStmt.run(like).changes;
  }

  /** Delete every expired row. Returns the number removed. */
  purgeExpired(): number {
    this.writesSincePurge = 0;
    return this.purgeStmt.run(Date.now()).changes;
  }
}
