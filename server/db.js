import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import pg from 'pg';
import { DatabaseSync } from 'node:sqlite';
import { encryptField, decryptField, decryptJsonArray, hashPassword } from './crypto.js';

const DATABASE_URL = (process.env.DATABASE_URL || '').trim();
export const isPostgres = Boolean(DATABASE_URL);
export const databaseEngine = isPostgres ? 'postgresql' : 'sqlite';

let sqliteDb = null;
let pgPool = null;

if (isPostgres) {
  const isLocalPg = /localhost|127\.0\.0\.1/.test(DATABASE_URL);
  pgPool = new pg.Pool({
    connectionString: DATABASE_URL,
    ssl: isLocalPg ? false : { rejectUnauthorized: false },
    max: 10,
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 10000
  });
  pgPool.on('error', (err) => {
    console.error('PostgreSQL pool idle client error:', err.message);
  });
} else {
  const DATA_DIR = path.resolve(process.cwd(), 'data');
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
  const DB_PATH = process.env.EMRS_DB_PATH || process.env.SEMS_DB_PATH || path.join(DATA_DIR, 'sems.sqlite');
  sqliteDb = new DatabaseSync(DB_PATH);
  sqliteDb.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
}

function toPgSql(sql) {
  let idx = 0;
  return sql.replace(/\?/g, () => `$${++idx}`);
}

async function queryAll(sql, params = [], client = null) {
  if (isPostgres) {
    const runner = client || pgPool;
    const res = await runner.query(toPgSql(sql), params);
    return res.rows;
  }
  return sqliteDb.prepare(sql).all(...params);
}

async function queryOne(sql, params = [], client = null) {
  if (isPostgres) {
    const rows = await queryAll(sql, params, client);
    return rows[0] || null;
  }
  return sqliteDb.prepare(sql).get(...params) || null;
}

async function execute(sql, params = [], client = null) {
  if (isPostgres) {
    const runner = client || pgPool;
    return runner.query(toPgSql(sql), params);
  }
  return sqliteDb.prepare(sql).run(...params);
}

export const DEMO_PROFILE_ID = '9f4c2b8a-3e1d-4c7a-9b2e-7a6d5c4b3a21';

async function createSchema() {
  const ddl = [
    `CREATE TABLE IF NOT EXISTS users (
      account_id TEXT PRIMARY KEY,
      email TEXT UNIQUE,
      phone TEXT UNIQUE,
      password_hash TEXT,
      created_at TEXT NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS medical_profiles (
      id TEXT PRIMARY KEY,
      account_id TEXT UNIQUE NOT NULL,
      full_name TEXT NOT NULL,
      age INTEGER NOT NULL DEFAULT 0,
      gender TEXT NOT NULL DEFAULT '',
      phone TEXT NOT NULL DEFAULT '',
      photo_url TEXT DEFAULT '',
      blood_group TEXT NOT NULL DEFAULT '',
      allergies_enc TEXT NOT NULL DEFAULT '',
      chronic_conditions_enc TEXT NOT NULL DEFAULT '',
      medications_enc TEXT NOT NULL DEFAULT '',
      medical_notes_enc TEXT NOT NULL DEFAULT '',
      auto_sos_on_scan INTEGER NOT NULL DEFAULT 1,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (account_id) REFERENCES users(account_id) ON DELETE CASCADE
    )`,
    `CREATE TABLE IF NOT EXISTS emergency_contacts (
      contact_id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      name TEXT NOT NULL,
      relationship TEXT NOT NULL,
      phone_number TEXT NOT NULL,
      priority_order INTEGER NOT NULL DEFAULT 1,
      FOREIGN KEY (user_id) REFERENCES medical_profiles(id) ON DELETE CASCADE
    )`,
    `CREATE TABLE IF NOT EXISTS sos_alerts (
      alert_id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      latitude DOUBLE PRECISION,
      longitude DOUBLE PRECISION,
      accuracy DOUBLE PRECISION,
      mode TEXT NOT NULL CHECK (mode IN ('online_api', 'offline_sms_fallback', 'location_unavailable')),
      sms_status TEXT NOT NULL DEFAULT 'queued',
      sms_recipients TEXT NOT NULL DEFAULT '[]',
      message_body TEXT NOT NULL DEFAULT '',
      triggered_by TEXT NOT NULL DEFAULT 'scan_auto',
      triggered_at TEXT NOT NULL,
      FOREIGN KEY (user_id) REFERENCES medical_profiles(id) ON DELETE CASCADE
    )`,
    `CREATE TABLE IF NOT EXISTS otp_codes (
      phone TEXT PRIMARY KEY,
      code TEXT NOT NULL,
      expires_at BIGINT NOT NULL
    )`
  ];

  for (const stmt of ddl) {
    await execute(stmt);
  }
}

async function seedDemoProfile() {
  const existing = await queryOne('SELECT id FROM medical_profiles WHERE id = ?', [DEMO_PROFILE_ID]);
  if (existing) return;

  const accountId = 'acc-demo-patient-001';
  const now = new Date().toISOString();

  await execute(
    `INSERT INTO users (account_id, email, phone, password_hash, created_at)
     VALUES (?, ?, ?, ?, ?) ON CONFLICT DO NOTHING`,
    [accountId, 'demo@sems.health', '+919876543210', hashPassword('Emergency123!'), now]
  );

  await execute(
    `INSERT INTO medical_profiles (
      id, account_id, full_name, age, gender, phone, photo_url, blood_group,
      allergies_enc, chronic_conditions_enc, medications_enc, medical_notes_enc,
      auto_sos_on_scan, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING`,
    [
      DEMO_PROFILE_ID,
      accountId,
      'Aarav Sharma',
      32,
      'Male',
      '+919876543210',
      '',
      'O+',
      encryptField(['Penicillin (Severe Anaphylaxis)', 'Peanuts', 'Latex']),
      encryptField(['Type 1 Diabetes', 'Moderate Asthma']),
      encryptField(['Insulin Glargine 18 units nightly', 'Albuterol Inhaler (PRN)']),
      encryptField(
        'Carries EpiPen and Rescue Inhaler in left jacket pocket. If unconscious, check blood glucose immediately.'
      ),
      1,
      now
    ]
  );

  const demoContacts = [
    ['c-demo-1', DEMO_PROFILE_ID, 'Priya Sharma', 'Spouse', '+919876500001', 1],
    ['c-demo-2', DEMO_PROFILE_ID, 'Dr. Rohan Mehta', 'Primary Physician', '+919876500002', 2],
    ['c-demo-3', DEMO_PROFILE_ID, 'Vikram Sharma', 'Father', '+919876500003', 3]
  ];
  for (const c of demoContacts) {
    await execute(
      `INSERT INTO emergency_contacts (contact_id, user_id, name, relationship, phone_number, priority_order)
       VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING`,
      c
    );
  }
}

let initPromise = null;
export function initDb() {
  if (!initPromise) {
    initPromise = (async () => {
      await createSchema();
      await seedDemoProfile();
    })().catch((err) => {
      initPromise = null;
      throw err;
    });
  }
  return initPromise;
}

export async function closeDb() {
  if (pgPool) {
    await pgPool.end();
  }
  if (sqliteDb) {
    sqliteDb.close();
  }
}

async function formatProfileRow(row) {
  if (!row) return null;
  const contacts = await queryAll(
    `SELECT contact_id, user_id, name, relationship, phone_number, priority_order
     FROM emergency_contacts
     WHERE user_id = ?
     ORDER BY priority_order ASC, name ASC`,
    [row.id]
  );

  return {
    id: row.id,
    account_id: row.account_id,
    full_name: row.full_name,
    age: Number(row.age || 0),
    gender: row.gender,
    phone: row.phone,
    photo_url: row.photo_url || '',
    blood_group: row.blood_group,
    allergies: decryptJsonArray(row.allergies_enc),
    chronic_conditions: decryptJsonArray(row.chronic_conditions_enc),
    medications: decryptJsonArray(row.medications_enc),
    medical_notes: decryptField(row.medical_notes_enc, ''),
    auto_sos_on_scan: Boolean(row.auto_sos_on_scan),
    updated_at: row.updated_at,
    emergency_contacts: contacts
  };
}

export function formatPublicEmergencyProfile(profile) {
  if (!profile) return null;
  return {
    id: profile.id,
    full_name: profile.full_name,
    age: profile.age,
    gender: profile.gender,
    photo_url: profile.photo_url,
    blood_group: profile.blood_group,
    allergies: profile.allergies,
    chronic_conditions: profile.chronic_conditions,
    medications: profile.medications,
    medical_notes: profile.medical_notes,
    auto_sos_on_scan: profile.auto_sos_on_scan,
    updated_at: profile.updated_at,
    emergency_contacts: profile.emergency_contacts
  };
}

export async function getProfileById(profileId) {
  await initDb();
  const row = await queryOne('SELECT * FROM medical_profiles WHERE id = ?', [profileId]);
  return formatProfileRow(row);
}

export async function getProfileByAccountId(accountId) {
  await initDb();
  const row = await queryOne('SELECT * FROM medical_profiles WHERE account_id = ?', [accountId]);
  return formatProfileRow(row);
}

export async function findUserByEmail(email) {
  await initDb();
  return queryOne('SELECT * FROM users WHERE email = ?', [email]);
}

export async function findUserByPhone(phone) {
  await initDb();
  return queryOne('SELECT * FROM users WHERE phone = ?', [phone]);
}

export async function createUserAccount({ email, phone, password, full_name }) {
  await initDb();
  const accountId = crypto.randomUUID();
  const profileId = crypto.randomUUID();
  const now = new Date().toISOString();

  if (isPostgres) {
    const client = await pgPool.connect();
    try {
      await client.query('BEGIN');
      await execute(
        `INSERT INTO users (account_id, email, phone, password_hash, created_at)
         VALUES (?, ?, ?, ?, ?)`,
        [
          accountId,
          email ? email.trim().toLowerCase() : null,
          phone ? phone.trim() : null,
          password ? hashPassword(password) : null,
          now
        ],
        client
      );
      await execute(
        `INSERT INTO medical_profiles (
          id, account_id, full_name, age, gender, phone, photo_url, blood_group,
          allergies_enc, chronic_conditions_enc, medications_enc, medical_notes_enc,
          auto_sos_on_scan, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          profileId,
          accountId,
          full_name || 'New Patient',
          0,
          '',
          phone ? phone.trim() : '',
          '',
          '',
          encryptField([]),
          encryptField([]),
          encryptField([]),
          encryptField(''),
          1,
          now
        ],
        client
      );
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  } else {
    sqliteDb.exec('BEGIN');
    try {
      await execute(
        `INSERT INTO users (account_id, email, phone, password_hash, created_at)
         VALUES (?, ?, ?, ?, ?)`,
        [
          accountId,
          email ? email.trim().toLowerCase() : null,
          phone ? phone.trim() : null,
          password ? hashPassword(password) : null,
          now
        ]
      );
      await execute(
        `INSERT INTO medical_profiles (
          id, account_id, full_name, age, gender, phone, photo_url, blood_group,
          allergies_enc, chronic_conditions_enc, medications_enc, medical_notes_enc,
          auto_sos_on_scan, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          profileId,
          accountId,
          full_name || 'New Patient',
          0,
          '',
          phone ? phone.trim() : '',
          '',
          '',
          encryptField([]),
          encryptField([]),
          encryptField([]),
          encryptField(''),
          1,
          now
        ]
      );
      sqliteDb.exec('COMMIT');
    } catch (err) {
      sqliteDb.exec('ROLLBACK');
      throw err;
    }
  }

  return { account_id: accountId, profile: await getProfileById(profileId) };
}

export async function updateMedicalProfile(accountId, data) {
  const existing = await getProfileByAccountId(accountId);
  if (!existing) return null;
  const now = new Date().toISOString();

  const normalizeList = (val) => {
    if (Array.isArray(val)) return val.map((v) => String(v).trim()).filter(Boolean);
    if (typeof val === 'string') {
      return val
        .split(/[\n,]/)
        .map((v) => v.trim())
        .filter(Boolean);
    }
    return [];
  };

  await execute(
    `UPDATE medical_profiles SET
      full_name = ?,
      age = ?,
      gender = ?,
      phone = ?,
      photo_url = ?,
      blood_group = ?,
      allergies_enc = ?,
      chronic_conditions_enc = ?,
      medications_enc = ?,
      medical_notes_enc = ?,
      auto_sos_on_scan = ?,
      updated_at = ?
     WHERE account_id = ?`,
    [
      String(data.full_name ?? existing.full_name).trim(),
      Number.isFinite(Number(data.age)) ? Math.max(0, Math.min(130, Number(data.age))) : existing.age,
      String(data.gender ?? existing.gender).trim(),
      String(data.phone ?? existing.phone).trim(),
      String(data.photo_url ?? existing.photo_url),
      String(data.blood_group ?? existing.blood_group).trim(),
      encryptField(data.allergies !== undefined ? normalizeList(data.allergies) : existing.allergies),
      encryptField(
        data.chronic_conditions !== undefined
          ? normalizeList(data.chronic_conditions)
          : existing.chronic_conditions
      ),
      encryptField(
        data.medications !== undefined ? normalizeList(data.medications) : existing.medications
      ),
      encryptField(data.medical_notes !== undefined ? String(data.medical_notes) : existing.medical_notes),
      data.auto_sos_on_scan !== undefined ? (data.auto_sos_on_scan ? 1 : 0) : existing.auto_sos_on_scan ? 1 : 0,
      now,
      accountId
    ]
  );

  return getProfileByAccountId(accountId);
}

export async function deleteUserAccount(accountId) {
  await initDb();
  await execute('DELETE FROM users WHERE account_id = ?', [accountId]);
}

export async function saveOtp(phone, code, expiresAt) {
  await initDb();
  await execute(
    `INSERT INTO otp_codes (phone, code, expires_at) VALUES (?, ?, ?)
     ON CONFLICT(phone) DO UPDATE SET code = excluded.code, expires_at = excluded.expires_at`,
    [phone, code, expiresAt]
  );
}

export async function verifyAndConsumeOtp(phone, code) {
  await initDb();
  const otpRow = await queryOne('SELECT * FROM otp_codes WHERE phone = ?', [phone]);
  if (!otpRow || otpRow.code !== code || Number(otpRow.expires_at) < Date.now()) {
    return false;
  }
  await execute('DELETE FROM otp_codes WHERE phone = ?', [phone]);
  return true;
}

export async function addEmergencyContact(profileId, { name, relationship, phone_number }) {
  await initDb();
  const maxRow = await queryOne(
    'SELECT COALESCE(MAX(priority_order), 0) AS max_order FROM emergency_contacts WHERE user_id = ?',
    [profileId]
  );
  const contactId = crypto.randomUUID();
  await execute(
    `INSERT INTO emergency_contacts (contact_id, user_id, name, relationship, phone_number, priority_order)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [
      contactId,
      profileId,
      String(name).trim(),
      String(relationship || 'Emergency Contact').trim(),
      String(phone_number).trim(),
      Number(maxRow?.max_order || 0) + 1
    ]
  );
  return getProfileById(profileId);
}

export async function reorderEmergencyContacts(profileId, contactIds) {
  await initDb();
  for (let idx = 0; idx < contactIds.length; idx += 1) {
    await execute(
      'UPDATE emergency_contacts SET priority_order = ? WHERE contact_id = ? AND user_id = ?',
      [idx + 1, contactIds[idx], profileId]
    );
  }
  return getProfileById(profileId);
}

export async function updateEmergencyContact(profileId, contactId, { name, relationship, phone_number }) {
  await initDb();
  await execute(
    `UPDATE emergency_contacts
     SET name = COALESCE(?, name),
         relationship = COALESCE(?, relationship),
         phone_number = COALESCE(?, phone_number)
     WHERE contact_id = ? AND user_id = ?`,
    [
      name !== undefined ? String(name).trim() : null,
      relationship !== undefined ? String(relationship).trim() : null,
      phone_number !== undefined ? String(phone_number).trim() : null,
      contactId,
      profileId
    ]
  );
  return getProfileById(profileId);
}

export async function deleteEmergencyContact(profileId, contactId) {
  await initDb();
  await execute('DELETE FROM emergency_contacts WHERE contact_id = ? AND user_id = ?', [
    contactId,
    profileId
  ]);
  return getProfileById(profileId);
}

export async function getSosHistory(profileId) {
  await initDb();
  const rows = await queryAll(
    'SELECT * FROM sos_alerts WHERE user_id = ? ORDER BY triggered_at DESC LIMIT 50',
    [profileId]
  );
  return rows.map((r) => ({
    ...r,
    sms_recipients: JSON.parse(r.sms_recipients || '[]')
  }));
}

export async function getSosAlertById(alertId) {
  await initDb();
  return queryOne('SELECT * FROM sos_alerts WHERE alert_id = ?', [alertId]);
}

export async function insertSosAlert(alert) {
  await initDb();
  await execute(
    `INSERT INTO sos_alerts (
      alert_id, user_id, latitude, longitude, accuracy, mode,
      sms_status, sms_recipients, message_body, triggered_by, triggered_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      alert.alert_id,
      alert.user_id,
      alert.latitude,
      alert.longitude,
      alert.accuracy,
      alert.mode,
      alert.sms_status,
      JSON.stringify(alert.sms_recipients || []),
      alert.message_body,
      alert.triggered_by,
      alert.triggered_at
    ]
  );
}

export async function getRawEncryptedProfile(profileId) {
  await initDb();
  return queryOne('SELECT allergies_enc FROM medical_profiles WHERE id = ?', [profileId]);
}
