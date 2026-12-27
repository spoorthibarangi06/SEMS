import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import pg from 'pg';
import { DatabaseSync } from 'node:sqlite';
import {
  encryptField,
  decryptField,
  decryptJsonArray,
  generatePatientDek,
  wrapDek,
  unwrapDek,
  blindIndex,
  hashOtpCode,
  verifyOtpHash,
  maskPhoneNumber,
  hashPassword
} from './crypto.js';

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
export const DEMO_HOSPITAL_ID = 'HOSP-1001';

async function ensureColumns(tableName, columns) {
  if (isPostgres) {
    for (const col of columns) {
      await execute(`ALTER TABLE ${tableName} ADD COLUMN IF NOT EXISTS ${col.name} ${col.pgDef || col.def}`);
    }
  } else {
    const existing = await queryAll(`PRAGMA table_info(${tableName})`);
    const names = new Set(existing.map((c) => c.name));
    for (const col of columns) {
      if (!names.has(col.name)) {
        await execute(`ALTER TABLE ${tableName} ADD COLUMN ${col.name} ${col.sqliteDef || col.def}`);
      }
    }
  }
}

async function createSchema() {
  const ddl = [
    `CREATE TABLE IF NOT EXISTS users (
      account_id TEXT PRIMARY KEY,
      email TEXT UNIQUE,
      phone TEXT UNIQUE,
      email_hash TEXT,
      phone_hash TEXT,
      email_enc TEXT NOT NULL DEFAULT '',
      phone_enc TEXT NOT NULL DEFAULT '',
      password_hash TEXT,
      created_at TEXT NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS medical_profiles (
      id TEXT PRIMARY KEY,
      account_id TEXT UNIQUE NOT NULL,
      dek_enc TEXT NOT NULL DEFAULT '',
      full_name TEXT NOT NULL,
      age INTEGER NOT NULL DEFAULT 0,
      gender TEXT NOT NULL DEFAULT '',
      phone TEXT NOT NULL DEFAULT '',
      phone_enc TEXT NOT NULL DEFAULT '',
      photo_url TEXT DEFAULT '',
      photo_url_enc TEXT NOT NULL DEFAULT '',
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
      name TEXT NOT NULL DEFAULT '',
      relationship TEXT NOT NULL DEFAULT '',
      phone_number TEXT NOT NULL DEFAULT '',
      name_enc TEXT NOT NULL DEFAULT '',
      relationship_enc TEXT NOT NULL DEFAULT '',
      phone_number_enc TEXT NOT NULL DEFAULT '',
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
      sms_recipients_enc TEXT NOT NULL DEFAULT '',
      message_body TEXT NOT NULL DEFAULT '',
      message_body_enc TEXT NOT NULL DEFAULT '',
      triggered_by TEXT NOT NULL DEFAULT 'scan_auto',
      scanner_role TEXT NOT NULL DEFAULT 'bystander',
      triggered_at TEXT NOT NULL,
      FOREIGN KEY (user_id) REFERENCES medical_profiles(id) ON DELETE CASCADE
    )`,
    `CREATE TABLE IF NOT EXISTS otp_codes (
      phone TEXT PRIMARY KEY,
      code TEXT NOT NULL,
      expires_at BIGINT NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS hospitals (
      hospital_id TEXT PRIMARY KEY,
      hospital_name TEXT NOT NULL,
      email TEXT UNIQUE NOT NULL,
      phone TEXT NOT NULL DEFAULT '',
      license_number TEXT NOT NULL DEFAULT '',
      password_hash TEXT NOT NULL,
      verified INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS hospital_access_logs (
      log_id TEXT PRIMARY KEY,
      hospital_id TEXT NOT NULL,
      hospital_name TEXT NOT NULL DEFAULT '',
      user_id TEXT NOT NULL,
      patient_name TEXT NOT NULL DEFAULT '',
      patient_name_enc TEXT NOT NULL DEFAULT '',
      access_method TEXT NOT NULL DEFAULT 'sos_unlock',
      latitude DOUBLE PRECISION,
      longitude DOUBLE PRECISION,
      accuracy DOUBLE PRECISION,
      location_status TEXT NOT NULL DEFAULT 'location_unavailable',
      accessed_at TEXT NOT NULL,
      FOREIGN KEY (hospital_id) REFERENCES hospitals(hospital_id) ON DELETE CASCADE,
      FOREIGN KEY (user_id) REFERENCES medical_profiles(id) ON DELETE CASCADE
    )`,
    `CREATE TABLE IF NOT EXISTS medical_files (
      file_id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      file_name TEXT NOT NULL,
      mime_type TEXT NOT NULL,
      size_bytes INTEGER NOT NULL DEFAULT 0,
      content_enc TEXT NOT NULL,
      uploaded_at TEXT NOT NULL,
      FOREIGN KEY (user_id) REFERENCES medical_profiles(id) ON DELETE CASCADE
    )`
  ];

  for (const stmt of ddl) {
    await execute(stmt);
  }

  await ensureColumns('users', [
    { name: 'email_hash', def: 'TEXT' },
    { name: 'phone_hash', def: 'TEXT' },
    { name: 'email_enc', def: `TEXT NOT NULL DEFAULT ''` },
    { name: 'phone_enc', def: `TEXT NOT NULL DEFAULT ''` }
  ]);
  await execute('CREATE UNIQUE INDEX IF NOT EXISTS idx_users_email_hash ON users(email_hash)');
  await execute('CREATE UNIQUE INDEX IF NOT EXISTS idx_users_phone_hash ON users(phone_hash)');

  await ensureColumns('medical_profiles', [
    { name: 'dek_enc', def: `TEXT NOT NULL DEFAULT ''` },
    { name: 'phone_enc', def: `TEXT NOT NULL DEFAULT ''` },
    { name: 'photo_url_enc', def: `TEXT NOT NULL DEFAULT ''` }
  ]);
  await ensureColumns('emergency_contacts', [
    { name: 'name_enc', def: `TEXT NOT NULL DEFAULT ''` },
    { name: 'relationship_enc', def: `TEXT NOT NULL DEFAULT ''` },
    { name: 'phone_number_enc', def: `TEXT NOT NULL DEFAULT ''` }
  ]);
  await ensureColumns('sos_alerts', [
    { name: 'scanner_role', def: `TEXT NOT NULL DEFAULT 'bystander'` },
    { name: 'sms_recipients_enc', def: `TEXT NOT NULL DEFAULT ''` },
    { name: 'message_body_enc', def: `TEXT NOT NULL DEFAULT ''` }
  ]);
  await ensureColumns('hospital_access_logs', [
    { name: 'patient_name_enc', def: `TEXT NOT NULL DEFAULT ''` }
  ]);
}

async function seedDemoProfile() {
  const existing = await queryOne('SELECT id FROM medical_profiles WHERE id = ?', [DEMO_PROFILE_ID]);
  if (existing) return;

  const accountId = 'acc-demo-patient-001';
  const now = new Date().toISOString();
  const demoEmail = 'demo@sems.health';
  const demoPhone = '+919876543210';
  const dek = generatePatientDek();

  await execute(
    `INSERT INTO users (account_id, email, phone, email_hash, phone_hash, email_enc, phone_enc, password_hash, created_at)
     VALUES (?, NULL, NULL, ?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING`,
    [
      accountId,
      blindIndex(demoEmail),
      blindIndex(demoPhone),
      encryptField(demoEmail),
      encryptField(demoPhone),
      hashPassword('Emergency123!'),
      now
    ]
  );

  await execute(
    `INSERT INTO medical_profiles (
      id, account_id, dek_enc, full_name, age, gender, phone, phone_enc, photo_url, photo_url_enc, blood_group,
      allergies_enc, chronic_conditions_enc, medications_enc, medical_notes_enc,
      auto_sos_on_scan, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, '', ?, '', '', ?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING`,
    [
      DEMO_PROFILE_ID,
      accountId,
      wrapDek(dek),
      'Aarav Sharma',
      32,
      'Male',
      encryptField(demoPhone, dek),
      'O+',
      encryptField(['Penicillin (Severe Anaphylaxis)', 'Peanuts', 'Latex'], dek),
      encryptField(['Type 1 Diabetes', 'Moderate Asthma'], dek),
      encryptField(['Insulin Glargine 18 units nightly', 'Albuterol Inhaler (PRN)'], dek),
      encryptField(
        'Carries EpiPen and Rescue Inhaler in left jacket pocket. If unconscious, check blood glucose immediately.',
        dek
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
  for (const [cid, uid, cName, cRel, cPhone, order] of demoContacts) {
    await execute(
      `INSERT INTO emergency_contacts (
        contact_id, user_id, name, relationship, phone_number,
        name_enc, relationship_enc, phone_number_enc, priority_order
      ) VALUES (?, ?, '', '', '', ?, ?, ?, ?) ON CONFLICT DO NOTHING`,
      [cid, uid, encryptField(cName, dek), encryptField(cRel, dek), encryptField(cPhone, dek), order]
    );
  }
}

async function migrateLegacyPlaintextRows() {
  // 1) Migrate legacy plaintext users -> blind index + AES-256-GCM
  const legacyUsers = await queryAll(
    `SELECT * FROM users WHERE (email IS NOT NULL AND email != '') OR (phone IS NOT NULL AND phone != '') OR email_hash IS NULL`
  );
  for (const u of legacyUsers) {
    const cleanEmail = u.email ? u.email.trim().toLowerCase() : decryptField(u.email_enc, '');
    const cleanPhone = u.phone ? u.phone.trim() : decryptField(u.phone_enc, '');
    await execute(
      `UPDATE users SET
        email = NULL,
        phone = NULL,
        email_hash = COALESCE(email_hash, ?),
        phone_hash = COALESCE(phone_hash, ?),
        email_enc = CASE WHEN email_enc = '' AND ? != '' THEN ? ELSE email_enc END,
        phone_enc = CASE WHEN phone_enc = '' AND ? != '' THEN ? ELSE phone_enc END
       WHERE account_id = ?`,
      [
        cleanEmail ? blindIndex(cleanEmail) : null,
        cleanPhone ? blindIndex(cleanPhone) : null,
        cleanEmail || '',
        cleanEmail ? encryptField(cleanEmail) : '',
        cleanPhone || '',
        cleanPhone ? encryptField(cleanPhone) : '',
        u.account_id
      ]
    );
  }

  // 2) Upgrade legacy medical_profiles without per-patient DEK or with plaintext phone/photo
  const profilesToMigrate = await queryAll(
    `SELECT * FROM medical_profiles WHERE dek_enc = '' OR phone != '' OR (photo_url IS NOT NULL AND photo_url != '')`
  );
  for (const p of profilesToMigrate) {
    let dek = unwrapDek(p.dek_enc);
    const needsRewrap = !dek;
    if (!dek) {
      dek = generatePatientDek();
    }
    const phonePlain = p.phone || decryptField(p.phone_enc, '', dek);
    const photoPlain = p.photo_url || decryptField(p.photo_url_enc, '', dek);
    const allergies = decryptJsonArray(p.allergies_enc, needsRewrap ? null : dek);
    const conditions = decryptJsonArray(p.chronic_conditions_enc, needsRewrap ? null : dek);
    const meds = decryptJsonArray(p.medications_enc, needsRewrap ? null : dek);
    const notes = decryptField(p.medical_notes_enc, '', needsRewrap ? null : dek);

    await execute(
      `UPDATE medical_profiles SET
        dek_enc = ?,
        phone = '',
        phone_enc = ?,
        photo_url = '',
        photo_url_enc = ?,
        allergies_enc = ?,
        chronic_conditions_enc = ?,
        medications_enc = ?,
        medical_notes_enc = ?
       WHERE id = ?`,
      [
        wrapDek(dek),
        phonePlain ? encryptField(phonePlain, dek) : '',
        photoPlain ? encryptField(photoPlain, dek) : '',
        encryptField(allergies, dek),
        encryptField(conditions, dek),
        encryptField(meds, dek),
        encryptField(notes, dek),
        p.id
      ]
    );
  }

  // 3) Migrate legacy plaintext emergency_contacts -> per-patient DEK encrypted columns
  const legacyContacts = await queryAll(
    `SELECT ec.*, mp.dek_enc
     FROM emergency_contacts ec
     JOIN medical_profiles mp ON mp.id = ec.user_id
     WHERE ec.phone_number_enc = '' AND (ec.phone_number != '' OR ec.name != '')`
  );
  for (const c of legacyContacts) {
    const dek = unwrapDek(c.dek_enc);
    await execute(
      `UPDATE emergency_contacts SET
        name = '',
        relationship = '',
        phone_number = '',
        name_enc = ?,
        relationship_enc = ?,
        phone_number_enc = ?
       WHERE contact_id = ?`,
      [
        encryptField(c.name, dek),
        encryptField(c.relationship, dek),
        encryptField(c.phone_number, dek),
        c.contact_id
      ]
    );
  }

  // 4) Migrate legacy plaintext hospital_access_logs.patient_name
  const legacyLogs = await queryAll(
    `SELECT log_id, patient_name FROM hospital_access_logs WHERE patient_name != '' AND patient_name_enc = ''`
  );
  for (const log of legacyLogs) {
    await execute(
      `UPDATE hospital_access_logs SET patient_name = '', patient_name_enc = ? WHERE log_id = ?`,
      [encryptField(log.patient_name), log.log_id]
    );
  }
}

async function seedDemoHospital() {
  const existing = await queryOne('SELECT hospital_id FROM hospitals WHERE hospital_id = ?', [DEMO_HOSPITAL_ID]);
  if (existing) return;

  const now = new Date().toISOString();
  await execute(
    `INSERT INTO hospitals (
      hospital_id, hospital_name, email, phone, license_number, password_hash, verified, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING`,
    [
      DEMO_HOSPITAL_ID,
      'Apollo City Emergency Hospital',
      'er@apollocity.sems.health',
      '+918040001001',
      'KA-BLR-MED-2026-001',
      hashPassword('Hospital123!'),
      1,
      now
    ]
  );
}

let initPromise = null;
export function initDb() {
  if (!initPromise) {
    initPromise = (async () => {
      await createSchema();
      await seedDemoProfile();
      await seedDemoHospital();
      await migrateLegacyPlaintextRows();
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

async function getProfileDek(profileId) {
  const row = await queryOne('SELECT dek_enc FROM medical_profiles WHERE id = ?', [profileId]);
  if (!row) return null;
  let dek = unwrapDek(row.dek_enc);
  if (!dek) {
    dek = generatePatientDek();
    await execute('UPDATE medical_profiles SET dek_enc = ? WHERE id = ?', [wrapDek(dek), profileId]);
  }
  return dek;
}

async function formatProfileRow(row) {
  if (!row) return null;
  const dek = unwrapDek(row.dek_enc);
  const contactRows = await queryAll(
    `SELECT contact_id, user_id, name, relationship, phone_number,
            name_enc, relationship_enc, phone_number_enc, priority_order
     FROM emergency_contacts
     WHERE user_id = ?
     ORDER BY priority_order ASC`,
    [row.id]
  );

  const contacts = contactRows
    .map((c) => ({
      contact_id: c.contact_id,
      user_id: c.user_id,
      name: decryptField(c.name_enc, c.name || '', dek) || c.name || '',
      relationship: decryptField(c.relationship_enc, c.relationship || '', dek) || c.relationship || '',
      phone_number: decryptField(c.phone_number_enc, c.phone_number || '', dek) || c.phone_number || '',
      priority_order: Number(c.priority_order || 1)
    }))
    .sort((a, b) => a.priority_order - b.priority_order || a.name.localeCompare(b.name));

  return {
    id: row.id,
    account_id: row.account_id,
    full_name: row.full_name,
    age: Number(row.age || 0),
    gender: row.gender,
    phone: decryptField(row.phone_enc, row.phone || '', dek) || row.phone || '',
    photo_url: decryptField(row.photo_url_enc, row.photo_url || '', dek) || row.photo_url || '',
    blood_group: row.blood_group,
    allergies: decryptJsonArray(row.allergies_enc, dek),
    chronic_conditions: decryptJsonArray(row.chronic_conditions_enc, dek),
    medications: decryptJsonArray(row.medications_enc, dek),
    medical_notes: decryptField(row.medical_notes_enc, '', dek),
    auto_sos_on_scan: Boolean(row.auto_sos_on_scan),
    updated_at: row.updated_at,
    emergency_contacts: contacts
  };
}

export function formatPublicEmergencyProfile(profile) {
  if (!profile) return null;
  // Privacy-preserving public view: strictly omit allergies, conditions, medications, medical notes, and files.
  // Expose only minimal non-sensitive identity, blood group, and top 2 priority emergency contacts.
  return {
    id: profile.id,
    full_name: profile.full_name,
    age: profile.age,
    gender: profile.gender,
    photo_url: profile.photo_url,
    blood_group: profile.blood_group,
    auto_sos_on_scan: profile.auto_sos_on_scan,
    updated_at: profile.updated_at,
    emergency_contacts: (profile.emergency_contacts || []).slice(0, 2)
  };
}

export function formatHospitalEmergencyProfile(profile) {
  if (!profile) return null;
  return {
    id: profile.id,
    full_name: profile.full_name,
    age: profile.age,
    gender: profile.gender,
    phone: profile.phone,
    photo_url: profile.photo_url,
    blood_group: profile.blood_group,
    allergies: profile.allergies,
    chronic_conditions: profile.chronic_conditions,
    medications: profile.medications,
    medical_notes: profile.medical_notes,
    auto_sos_on_scan: profile.auto_sos_on_scan,
    updated_at: profile.updated_at,
    emergency_contacts: profile.emergency_contacts || []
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
  const clean = String(email || '').trim().toLowerCase();
  const hash = blindIndex(clean);
  if (!hash) return null;
  return queryOne('SELECT * FROM users WHERE email_hash = ? OR email = ?', [hash, clean]);
}

export async function findUserByPhone(phone) {
  await initDb();
  const clean = String(phone || '').trim();
  const hash = blindIndex(clean);
  if (!hash) return null;
  return queryOne('SELECT * FROM users WHERE phone_hash = ? OR phone = ?', [hash, clean]);
}

async function runInTransaction(workFn) {
  if (isPostgres) {
    const client = await pgPool.connect();
    try {
      await client.query('BEGIN');
      const res = await workFn(client);
      await client.query('COMMIT');
      return res;
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  }
  sqliteDb.exec('BEGIN');
  try {
    const res = await workFn(null);
    sqliteDb.exec('COMMIT');
    return res;
  } catch (err) {
    sqliteDb.exec('ROLLBACK');
    throw err;
  }
}

export async function createUserAccount({ email, phone, password, full_name }) {
  await initDb();
  const accountId = crypto.randomUUID();
  const profileId = crypto.randomUUID();
  const now = new Date().toISOString();
  const cleanEmail = email ? email.trim().toLowerCase() : null;
  const cleanPhone = phone ? phone.trim() : null;
  const dek = generatePatientDek();

  await runInTransaction(async (client) => {
    await execute(
      `INSERT INTO users (account_id, email, phone, email_hash, phone_hash, email_enc, phone_enc, password_hash, created_at)
       VALUES (?, NULL, NULL, ?, ?, ?, ?, ?, ?)`,
      [
        accountId,
        cleanEmail ? blindIndex(cleanEmail) : null,
        cleanPhone ? blindIndex(cleanPhone) : null,
        cleanEmail ? encryptField(cleanEmail) : '',
        cleanPhone ? encryptField(cleanPhone) : '',
        password ? hashPassword(password) : null,
        now
      ],
      client
    );
    await execute(
      `INSERT INTO medical_profiles (
        id, account_id, dek_enc, full_name, age, gender, phone, phone_enc, photo_url, photo_url_enc, blood_group,
        allergies_enc, chronic_conditions_enc, medications_enc, medical_notes_enc,
        auto_sos_on_scan, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, '', ?, '', '', ?, ?, ?, ?, ?, ?, ?)`,
      [
        profileId,
        accountId,
        wrapDek(dek),
        full_name || 'New Patient',
        0,
        '',
        cleanPhone ? encryptField(cleanPhone, dek) : '',
        '',
        encryptField([], dek),
        encryptField([], dek),
        encryptField([], dek),
        encryptField('', dek),
        1,
        now
      ],
      client
    );
  });

  return { account_id: accountId, profile: await getProfileById(profileId) };
}

export async function updateMedicalProfile(accountId, data) {
  const existing = await getProfileByAccountId(accountId);
  if (!existing) return null;
  const dek = await getProfileDek(existing.id);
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

  const nextPhone = String(data.phone ?? existing.phone).trim();
  const nextPhoto = String(data.photo_url ?? existing.photo_url);

  await execute(
    `UPDATE medical_profiles SET
      full_name = ?,
      age = ?,
      gender = ?,
      phone = '',
      phone_enc = ?,
      photo_url = '',
      photo_url_enc = ?,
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
      nextPhone ? encryptField(nextPhone, dek) : '',
      nextPhoto ? encryptField(nextPhoto, dek) : '',
      String(data.blood_group ?? existing.blood_group).trim(),
      encryptField(data.allergies !== undefined ? normalizeList(data.allergies) : existing.allergies, dek),
      encryptField(
        data.chronic_conditions !== undefined
          ? normalizeList(data.chronic_conditions)
          : existing.chronic_conditions,
        dek
      ),
      encryptField(
        data.medications !== undefined ? normalizeList(data.medications) : existing.medications,
        dek
      ),
      encryptField(data.medical_notes !== undefined ? String(data.medical_notes) : existing.medical_notes, dek),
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
  const phoneKey = blindIndex(phone);
  const codeHash = hashOtpCode(code);
  await execute(
    `INSERT INTO otp_codes (phone, code, expires_at) VALUES (?, ?, ?)
     ON CONFLICT(phone) DO UPDATE SET code = excluded.code, expires_at = excluded.expires_at`,
    [phoneKey, codeHash, expiresAt]
  );
}

export async function verifyAndConsumeOtp(phone, code) {
  await initDb();
  const phoneKey = blindIndex(phone);
  const otpRow = await queryOne('SELECT * FROM otp_codes WHERE phone = ?', [phoneKey]);
  if (!otpRow || !verifyOtpHash(code, otpRow.code) || Number(otpRow.expires_at) < Date.now()) {
    return false;
  }
  await execute('DELETE FROM otp_codes WHERE phone = ?', [phoneKey]);
  return true;
}

export async function addEmergencyContact(profileId, { name, relationship, phone_number }) {
  await initDb();
  const dek = await getProfileDek(profileId);
  const maxRow = await queryOne(
    'SELECT COALESCE(MAX(priority_order), 0) AS max_order FROM emergency_contacts WHERE user_id = ?',
    [profileId]
  );
  const contactId = crypto.randomUUID();
  await execute(
    `INSERT INTO emergency_contacts (
      contact_id, user_id, name, relationship, phone_number,
      name_enc, relationship_enc, phone_number_enc, priority_order
    ) VALUES (?, ?, '', '', '', ?, ?, ?, ?)`,
    [
      contactId,
      profileId,
      encryptField(String(name).trim(), dek),
      encryptField(String(relationship || 'Emergency Contact').trim(), dek),
      encryptField(String(phone_number).trim(), dek),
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
  const existing = await queryOne(
    'SELECT * FROM emergency_contacts WHERE contact_id = ? AND user_id = ?',
    [contactId, profileId]
  );
  if (!existing) return getProfileById(profileId);

  const dek = await getProfileDek(profileId);
  const currentName = decryptField(existing.name_enc, existing.name || '', dek) || existing.name || '';
  const currentRel =
    decryptField(existing.relationship_enc, existing.relationship || '', dek) || existing.relationship || '';
  const currentPhone =
    decryptField(existing.phone_number_enc, existing.phone_number || '', dek) || existing.phone_number || '';

  const nextName = name !== undefined ? String(name).trim() : currentName;
  const nextRel = relationship !== undefined ? String(relationship).trim() : currentRel;
  const nextPhone = phone_number !== undefined ? String(phone_number).trim() : currentPhone;

  await execute(
    `UPDATE emergency_contacts
     SET name = '',
         relationship = '',
         phone_number = '',
         name_enc = ?,
         relationship_enc = ?,
         phone_number_enc = ?
     WHERE contact_id = ? AND user_id = ?`,
    [
      encryptField(nextName, dek),
      encryptField(nextRel, dek),
      encryptField(nextPhone, dek),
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
  const dek = await getProfileDek(profileId);
  const rows = await queryAll(
    'SELECT * FROM sos_alerts WHERE user_id = ? ORDER BY triggered_at DESC LIMIT 50',
    [profileId]
  );
  return rows.map((r) => {
    const recipientsRaw = decryptField(r.sms_recipients_enc, '', dek) || r.sms_recipients || '[]';
    let parsedRecipients = [];
    try {
      parsedRecipients = JSON.parse(recipientsRaw);
    } catch {
      parsedRecipients = [];
    }
    const decryptedBody = decryptField(r.message_body_enc, '', dek);
    return {
      ...r,
      message_body: decryptedBody || r.message_body,
      sms_recipients: parsedRecipients
    };
  });
}

export async function getSosAlertById(alertId) {
  await initDb();
  return queryOne('SELECT * FROM sos_alerts WHERE alert_id = ?', [alertId]);
}

export async function insertSosAlert(alert) {
  await initDb();
  const dek = await getProfileDek(alert.user_id);
  const maskedRecipients = (alert.sms_recipients || []).map((r) => ({
    name: r.name,
    relationship: r.relationship,
    phone_masked: maskPhoneNumber(r.phone_number),
    delivered: Boolean(r.delivered),
    provider: r.provider,
    external_id: r.external_id || null,
    error: r.error || null
  }));
  await execute(
    `INSERT INTO sos_alerts (
      alert_id, user_id, latitude, longitude, accuracy, mode,
      sms_status, sms_recipients, sms_recipients_enc, message_body, message_body_enc,
      triggered_by, scanner_role, triggered_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, '[Encrypted SOS payload]', ?, ?, ?, ?)`,
    [
      alert.alert_id,
      alert.user_id,
      alert.latitude,
      alert.longitude,
      alert.accuracy,
      alert.mode,
      alert.sms_status,
      JSON.stringify(maskedRecipients),
      encryptField(JSON.stringify(maskedRecipients), dek),
      encryptField(alert.message_body || '', dek),
      alert.triggered_by,
      alert.scanner_role || 'bystander',
      alert.triggered_at
    ]
  );
}

export async function updateSosAlertDeviceStatus(alertId, profileId, { sms_status, mark_recipients_device_sent = false }) {
  await initDb();
  const row = await queryOne('SELECT * FROM sos_alerts WHERE alert_id = ? AND user_id = ?', [alertId, profileId]);
  if (!row) return null;

  const dek = await getProfileDek(profileId);
  let recipients = [];
  try {
    const raw = decryptField(row.sms_recipients_enc, '', dek) || row.sms_recipients || '[]';
    recipients = JSON.parse(raw);
  } catch {
    recipients = [];
  }

  if (mark_recipients_device_sent && Array.isArray(recipients)) {
    recipients = recipients.map((r) => ({
      ...r,
      delivered: true,
      provider: r.delivered ? r.provider : 'device_cellular_sms',
      error: null
    }));
  }

  const nextStatus = sms_status || row.sms_status;
  const serialized = JSON.stringify(recipients);
  await execute(
    `UPDATE sos_alerts
     SET sms_status = ?,
         sms_recipients = ?,
         sms_recipients_enc = ?
     WHERE alert_id = ? AND user_id = ?`,
    [nextStatus, serialized, encryptField(serialized, dek), alertId, profileId]
  );
  return queryOne('SELECT * FROM sos_alerts WHERE alert_id = ? AND user_id = ?', [alertId, profileId]);
}

export async function getRawEncryptedProfile(profileId) {
  await initDb();
  return queryOne('SELECT allergies_enc FROM medical_profiles WHERE id = ?', [profileId]);
}

// --- HOSPITALS & AUDIT LOGS ---

export function sanitizeHospital(row) {
  if (!row) return null;
  return {
    hospital_id: row.hospital_id,
    hospital_name: row.hospital_name,
    email: row.email,
    phone: row.phone,
    license_number: row.license_number,
    verified: Boolean(row.verified),
    created_at: row.created_at
  };
}

export async function findHospitalById(hospitalId) {
  await initDb();
  const normalized = String(hospitalId || '').trim().toUpperCase();
  if (!normalized) return null;
  return queryOne('SELECT * FROM hospitals WHERE UPPER(hospital_id) = ?', [normalized]);
}

export async function findHospitalByEmail(email) {
  await initDb();
  const clean = String(email || '').trim().toLowerCase();
  if (!clean) return null;
  return queryOne('SELECT * FROM hospitals WHERE email = ?', [clean]);
}

export async function createHospitalAccount({
  hospital_id,
  hospital_name,
  email,
  phone,
  license_number,
  password
}) {
  await initDb();
  let finalId = String(hospital_id || '').trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '');
  if (!finalId) {
    finalId = `HOSP-${crypto.randomInt(100000, 999999)}`;
  }
  const now = new Date().toISOString();
  await execute(
    `INSERT INTO hospitals (
      hospital_id, hospital_name, email, phone, license_number, password_hash, verified, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      finalId,
      String(hospital_name).trim(),
      String(email).trim().toLowerCase(),
      String(phone || '').trim(),
      String(license_number || '').trim(),
      hashPassword(String(password)),
      1,
      now
    ]
  );
  return sanitizeHospital(await findHospitalById(finalId));
}

export async function recordHospitalAccessLog(entry) {
  await initDb();
  const logId = entry.log_id || crypto.randomUUID();
  const accessedAt = entry.accessed_at || new Date().toISOString();
  await execute(
    `INSERT INTO hospital_access_logs (
      log_id, hospital_id, hospital_name, user_id, patient_name, patient_name_enc,
      access_method, latitude, longitude, accuracy, location_status, accessed_at
    ) VALUES (?, ?, ?, ?, '', ?, ?, ?, ?, ?, ?, ?)`,
    [
      logId,
      entry.hospital_id,
      entry.hospital_name || '',
      entry.user_id,
      encryptField(entry.patient_name || ''),
      entry.access_method || 'sos_unlock',
      entry.latitude ?? null,
      entry.longitude ?? null,
      entry.accuracy ?? null,
      entry.location_status || 'location_unavailable',
      accessedAt
    ]
  );
  const row = await queryOne('SELECT * FROM hospital_access_logs WHERE log_id = ?', [logId]);
  return row
    ? { ...row, patient_name: decryptField(row.patient_name_enc, row.patient_name || '') || row.patient_name || '' }
    : null;
}

export async function getHospitalAccessLogsByHospital(hospitalId) {
  await initDb();
  const rows = await queryAll(
    'SELECT * FROM hospital_access_logs WHERE hospital_id = ? ORDER BY accessed_at DESC LIMIT 100',
    [hospitalId]
  );
  return rows.map((r) => ({
    ...r,
    patient_name: decryptField(r.patient_name_enc, r.patient_name || '') || r.patient_name || ''
  }));
}

export async function getHospitalAccessLogsByPatient(profileId) {
  await initDb();
  const rows = await queryAll(
    'SELECT * FROM hospital_access_logs WHERE user_id = ? ORDER BY accessed_at DESC LIMIT 100',
    [profileId]
  );
  return rows.map((r) => ({
    ...r,
    patient_name: decryptField(r.patient_name_enc, r.patient_name || '') || r.patient_name || ''
  }));
}

// --- ENCRYPTED MEDICAL FILES ---

export async function insertMedicalFile({ user_id, file_name, mime_type, size_bytes, content_base64 }) {
  await initDb();
  const dek = await getProfileDek(user_id);
  const fileId = crypto.randomUUID();
  const uploadedAt = new Date().toISOString();
  const contentEnc = encryptField(content_base64, dek);
  await execute(
    `INSERT INTO medical_files (
      file_id, user_id, file_name, mime_type, size_bytes, content_enc, uploaded_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [fileId, user_id, String(file_name).trim(), String(mime_type).trim(), Number(size_bytes || 0), contentEnc, uploadedAt]
  );
  return {
    file_id: fileId,
    user_id,
    file_name: String(file_name).trim(),
    mime_type: String(mime_type).trim(),
    size_bytes: Number(size_bytes || 0),
    uploaded_at: uploadedAt
  };
}

export async function listMedicalFilesByUser(profileId) {
  await initDb();
  return queryAll(
    `SELECT file_id, user_id, file_name, mime_type, size_bytes, uploaded_at
     FROM medical_files
     WHERE user_id = ?
     ORDER BY uploaded_at DESC`,
    [profileId]
  );
}

export async function getMedicalFileById(fileId, profileId) {
  await initDb();
  const dek = await getProfileDek(profileId);
  const row = await queryOne(
    'SELECT * FROM medical_files WHERE file_id = ? AND user_id = ?',
    [fileId, profileId]
  );
  if (!row) return null;
  return {
    file_id: row.file_id,
    user_id: row.user_id,
    file_name: row.file_name,
    mime_type: row.mime_type,
    size_bytes: Number(row.size_bytes || 0),
    content_base64: decryptField(row.content_enc, '', dek),
    uploaded_at: row.uploaded_at
  };
}

export async function deleteMedicalFile(fileId, profileId) {
  await initDb();
  await execute('DELETE FROM medical_files WHERE file_id = ? AND user_id = ?', [fileId, profileId]);
}

export async function getRawEncryptedMedicalFile(fileId) {
  await initDb();
  return queryOne('SELECT content_enc FROM medical_files WHERE file_id = ?', [fileId]);
}

export async function getRawDbSecuritySample(profileId) {
  await initDb();
  const profile = await queryOne('SELECT * FROM medical_profiles WHERE id = ?', [profileId]);
  const user = profile ? await queryOne('SELECT * FROM users WHERE account_id = ?', [profile.account_id]) : null;
  const contacts = await queryAll('SELECT * FROM emergency_contacts WHERE user_id = ?', [profileId]);
  const alerts = await queryAll('SELECT * FROM sos_alerts WHERE user_id = ?', [profileId]);
  const otps = await queryAll('SELECT * FROM otp_codes');
  return { profile, user, contacts, alerts, otps };
}
