import crypto from 'node:crypto';
import type { Pool } from 'pg';
import { cleanEnv } from './neon-auth-state.js';

const LEASE_KEY = 'worker_leader_lease';
const DEFAULT_LEASE_TTL_MS = 30_000;

const processInstanceId =
  cleanEnv('RAILWAY_REPLICA_ID') ||
  cleanEnv('RENDER_INSTANCE_ID') ||
  cleanEnv('FLY_ALLOC_ID') ||
  `${cleanEnv('HOSTNAME') || 'worker'}-${crypto.randomUUID().slice(0, 8)}`;

export function getWorkerInstanceId(): string {
  return processInstanceId;
}

export interface WorkerLeaseRecord {
  ownerId: string;
  acquiredAt: string;
  renewedAt: string;
  expiresAtMs: number;
  released?: boolean;
}

function parseLease(raw: unknown): WorkerLeaseRecord | null {
  if (!raw) return null;
  let obj: Record<string, unknown> | null = null;
  if (typeof raw === 'string') {
    try {
      const p: unknown = JSON.parse(raw);
      if (p && typeof p === 'object' && !Array.isArray(p)) obj = p as Record<string, unknown>;
    } catch {
      return null;
    }
  } else if (typeof raw === 'object' && !Array.isArray(raw)) {
    obj = raw as Record<string, unknown>;
  }
  if (!obj || typeof obj.ownerId !== 'string') return null;
  return {
    ownerId: obj.ownerId,
    acquiredAt: typeof obj.acquiredAt === 'string' ? obj.acquiredAt : new Date().toISOString(),
    renewedAt: typeof obj.renewedAt === 'string' ? obj.renewedAt : new Date().toISOString(),
    expiresAtMs: Number(obj.expiresAtMs) || 0,
    released: Boolean(obj.released),
  };
}

export async function acquireOrRenewWorkerLease(
  pool: Pool,
  ownerId: string = processInstanceId,
  ttlMs: number = DEFAULT_LEASE_TTL_MS
): Promise<{ acquired: boolean; currentOwner: string | null }> {
  const client = await pool.connect().catch(() => null);
  if (!client) return { acquired: false, currentOwner: null };

  try {
    await client.query('BEGIN');
    const existingRes = await client.query<{ value: unknown }>(
      `SELECT value FROM system_settings WHERE key = $1 FOR UPDATE`,
      [LEASE_KEY]
    );
    const now = Date.now();
    const existing = parseLease(existingRes.rows[0]?.value);
    const canClaim =
      !existing ||
      existing.released === true ||
      existing.ownerId === ownerId ||
      existing.expiresAtMs <= now;

    if (!canClaim) {
      await client.query('COMMIT');
      return { acquired: false, currentOwner: existing.ownerId };
    }

    const nextRecord: WorkerLeaseRecord = {
      ownerId,
      acquiredAt: existing?.ownerId === ownerId ? existing.acquiredAt : new Date(now).toISOString(),
      renewedAt: new Date(now).toISOString(),
      expiresAtMs: now + ttlMs,
      released: false,
    };

    await client.query(
      `INSERT INTO system_settings (key, value, updated_at)
       VALUES ($1, $2::jsonb, NOW())
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`,
      [LEASE_KEY, JSON.stringify(nextRecord)]
    );
    await client.query('COMMIT');
    return { acquired: true, currentOwner: ownerId };
  } catch {
    await client.query('ROLLBACK').catch(() => {});
    return { acquired: false, currentOwner: null };
  } finally {
    client.release();
  }
}

export async function releaseWorkerLease(pool: Pool, ownerId: string = processInstanceId): Promise<void> {
  const client = await pool.connect().catch(() => null);
  if (!client) return;

  try {
    await client.query('BEGIN');
    const existingRes = await client.query<{ value: unknown }>(
      `SELECT value FROM system_settings WHERE key = $1 FOR UPDATE`,
      [LEASE_KEY]
    );
    const existing = parseLease(existingRes.rows[0]?.value);
    if (existing && existing.ownerId === ownerId) {
      const now = Date.now();
      const releasedRecord: WorkerLeaseRecord = {
        ownerId,
        acquiredAt: existing.acquiredAt,
        renewedAt: new Date(now).toISOString(),
        expiresAtMs: now - 1000,
        released: true,
      };
      await client.query(
        `UPDATE system_settings SET value = $2::jsonb, updated_at = NOW() WHERE key = $1`,
        [LEASE_KEY, JSON.stringify(releasedRecord)]
      );
    }
    await client.query('COMMIT');
  } catch {
    await client.query('ROLLBACK').catch(() => {});
  } finally {
    client.release();
  }
}

export async function forceClaimWorkerLease(
  pool: Pool,
  ownerId: string = processInstanceId,
  ttlMs: number = DEFAULT_LEASE_TTL_MS
): Promise<boolean> {
  const client = await pool.connect().catch(() => null);
  if (!client) return false;
  try {
    const now = Date.now();
    const record: WorkerLeaseRecord = {
      ownerId,
      acquiredAt: new Date(now).toISOString(),
      renewedAt: new Date(now).toISOString(),
      expiresAtMs: now + ttlMs,
      released: false,
    };
    await client.query(
      `INSERT INTO system_settings (key, value, updated_at)
       VALUES ($1, $2::jsonb, NOW())
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`,
      [LEASE_KEY, JSON.stringify(record)]
    );
    return true;
  } catch {
    return false;
  } finally {
    client.release();
  }
}

export async function getWorkerLeaseOwner(pool: Pool): Promise<WorkerLeaseRecord | null> {
  const res = await pool
    .query<{ value: unknown }>(`SELECT value FROM system_settings WHERE key = $1 LIMIT 1`, [LEASE_KEY])
    .catch(() => ({ rows: [] as Array<{ value: unknown }> }));
  return parseLease(res.rows[0]?.value);
}
