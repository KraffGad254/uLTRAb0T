import crypto from 'node:crypto';
import {
  AuthenticationCreds,
  AuthenticationState,
  BufferJSON,
  initAuthCreds,
  proto,
  SignalDataTypeMap,
} from '@whiskeysockets/baileys';
import type { Pool } from 'pg';

export function cleanEnv(name: string): string {
  const raw = process.env[name];
  if (!raw) return '';
  return raw
    .trim()
    .replace(/^(['"])([\s\S]*)\1$/, '$2')
    .trim();
}

export function getWorkerDatabaseUrl(): string {
  return cleanEnv('NEON_DATABASE_URL');
}

export function getWorkerMasterSecret(): string {
  const configured = cleanEnv('APP_SECRET');
  if (configured) return configured;

  throw new Error('APP_SECRET is required and must match the Vercel application.');
}

export function getWorkerSigningSecret(): string {
  return getWorkerMasterSecret();
}

function getAesKey(): Buffer {
  return crypto.createHash('sha256').update(getWorkerMasterSecret()).digest();
}

export function decryptWorkerSecret(payload: string): string {
  const [ivB64, tagB64, dataB64] = payload.split('.');
  if (!ivB64 || !tagB64 || !dataB64) {
    throw new Error('Invalid encrypted secret payload');
  }
  const decipher = crypto.createDecipheriv('aes-256-gcm', getAesKey(), Buffer.from(ivB64, 'base64'));
  decipher.setAuthTag(Buffer.from(tagB64, 'base64'));
  return Buffer.concat([decipher.update(Buffer.from(dataB64, 'base64')), decipher.final()]).toString('utf8');
}

export function encryptWorkerSecret(plaintext: string): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', getAesKey(), iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  return `${iv.toString('base64')}.${cipher.getAuthTag().toString('base64')}.${encrypted.toString('base64')}`;
}

function encryptJson(value: unknown): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', getAesKey(), iv);
  const text = JSON.stringify(value, BufferJSON.replacer);
  const enc = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]);
  return `${iv.toString('base64')}.${cipher.getAuthTag().toString('base64')}.${enc.toString('base64')}`;
}

function decryptJson<T>(payload: string): T {
  const [ivB64, tagB64, dataB64] = payload.split('.');
  if (!ivB64 || !tagB64 || !dataB64) {
    throw new Error('Invalid encrypted JSON payload');
  }
  const decipher = crypto.createDecipheriv('aes-256-gcm', getAesKey(), Buffer.from(ivB64, 'base64'));
  decipher.setAuthTag(Buffer.from(tagB64, 'base64'));
  const dec = Buffer.concat([decipher.update(Buffer.from(dataB64, 'base64')), decipher.final()]).toString('utf8');
  return JSON.parse(dec, BufferJSON.reviver) as T;
}

export async function useNeonAuthState(pool: Pool, sessionId: string): Promise<{
  state: AuthenticationState;
  saveCreds: () => Promise<void>;
  flushSaves: () => Promise<void>;
  clearAll: () => Promise<void>;
}> {
  const row = await pool.query<{ encrypted_creds: string | null }>(
    `SELECT encrypted_creds FROM bot_connections WHERE session_id = $1 LIMIT 1`,
    [sessionId]
  );

  let creds: AuthenticationCreds;
  const rawCreds = row.rows[0]?.encrypted_creds;
  if (rawCreds) {
    try {
      creds = decryptJson<AuthenticationCreds>(rawCreds);
    } catch {
      throw new Error(
        'Unable to decrypt stored WhatsApp credentials. Verify APP_SECRET matches the Vercel application; no session data was changed.'
      );
    }
  } else {
    creds = initAuthCreds();
  }

  let saveChain: Promise<void> = Promise.resolve();
  let keyChain: Promise<void> = Promise.resolve();

  const saveCreds = async () => {
    const run = saveChain.then(async () => {
      await pool.query(
        `UPDATE bot_connections SET encrypted_creds = $1, updated_at = NOW() WHERE session_id = $2`,
        [encryptJson(creds), sessionId]
      );
    });
    saveChain = run.catch(() => {});
    return run;
  };

  const flushSaves = async () => {
    await Promise.allSettled([saveChain, keyChain]);
  };

  const clearAll = async () => {
    await flushSaves();
    await pool.query(`DELETE FROM whatsapp_auth_keys WHERE session_id = $1`, [sessionId]);
    await pool.query(
      `UPDATE bot_connections
       SET encrypted_creds = NULL,
           pairing_code = NULL,
           pairing_code_expires_at = NULL,
           qr_code = NULL,
           qr_expires_at = NULL,
           status = 'disconnected',
           updated_at = NOW()
       WHERE session_id = $1`,
      [sessionId]
    );
  };

  const state: AuthenticationState = {
    creds,
    keys: {
      get: async <T extends keyof SignalDataTypeMap>(type: T, ids: string[]) => {
        if (ids.length === 0) return {};
        const res = await pool.query<{ key_id: string; encrypted_value: string }>(
          `SELECT key_id, encrypted_value
           FROM whatsapp_auth_keys
           WHERE session_id = $1 AND key_type = $2 AND key_id = ANY($3::text[])`,
          [sessionId, type, ids]
        );
        const out: { [id: string]: SignalDataTypeMap[T] } = {};
        for (const r of res.rows) {
          try {
            let parsed = decryptJson<unknown>(r.encrypted_value);
            if (type === 'app-state-sync-key' && parsed) {
              parsed = proto.Message.AppStateSyncKeyData.fromObject(parsed as Record<string, unknown>);
            }
            out[r.key_id] = parsed as SignalDataTypeMap[T];
          } catch {
            throw new Error(
              'Unable to decrypt stored WhatsApp keys. Verify APP_SECRET matches the Vercel application; no session data was changed.'
            );
          }
        }
        return out;
      },
      set: async (data) => {
        const run = keyChain.then(async () => {
          const client = await pool.connect();
          try {
            await client.query('BEGIN');
            for (const category of Object.keys(data) as (keyof SignalDataTypeMap)[]) {
              const entries = data[category];
              if (!entries) continue;
              for (const [id, value] of Object.entries(entries)) {
                if (value) {
                  await client.query(
                    `INSERT INTO whatsapp_auth_keys (session_id, key_type, key_id, encrypted_value, updated_at)
                     VALUES ($1, $2, $3, $4, NOW())
                     ON CONFLICT (session_id, key_type, key_id)
                     DO UPDATE SET encrypted_value = EXCLUDED.encrypted_value, updated_at = NOW()`,
                    [sessionId, category, id, encryptJson(value)]
                  );
                } else {
                  await client.query(
                    `DELETE FROM whatsapp_auth_keys WHERE session_id = $1 AND key_type = $2 AND key_id = $3`,
                    [sessionId, category, id]
                  );
                }
              }
            }
            await client.query('COMMIT');
          } catch (e) {
            await client.query('ROLLBACK');
            throw e;
          } finally {
            client.release();
          }
        });
        keyChain = run.catch(() => {});
        return run;
      },
    },
  };

  return { state, saveCreds, flushSaves, clearAll };
}
