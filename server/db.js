import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { encryptField, decryptField, decryptJsonArray, hashPassword } from './crypto.js';

const DATA_DIR = path.resolve(process.cwd(), 'data');
if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

const DB_PATH = process.env.EMRS_DB_PATH || process.env.SEMS_DB_PATH || path.join(DATA_DIR, 'sems.sqlite');

export const db = new DatabaseSync(DB_PATH);

db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;

  CREATE TABLE IF NOT EXISTS users (
    account_id TEXT PRIMARY KEY,
    email TEXT UNIQUE,
    phone TEXT UNIQUE,
    password_hash TEXT,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS medical_profiles (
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
  );

  CREATE TABLE IF NOT EXISTS emergency_contacts (
    contact_id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    name TEXT NOT NULL,
    relationship TEXT NOT NULL,
    phone_number TEXT NOT NULL,
    priority_order INTEGER NOT NULL DEFAULT 1,
    FOREIGN KEY (user_id) REFERENCES medical_profiles(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS sos_alerts (
    alert_id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    latitude REAL,
    longitude REAL,
    accuracy REAL,
    mode TEXT NOT NULL CHECK (mode IN ('online_api', 'offline_sms_fallback', 'location_unavailable')),
    sms_status TEXT NOT NULL DEFAULT 'queued',
    sms_recipients TEXT NOT NULL DEFAULT '[]',
    message_body TEXT NOT NULL DEFAULT '',
    triggered_by TEXT NOT NULL DEFAULT 'scan_auto',
    triggered_at TEXT NOT NULL,
    FOREIGN KEY (user_id) REFERENCES medical_profiles(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS otp_codes (
    phone TEXT PRIMARY KEY,
    code TEXT NOT NULL,
    expires_at INTEGER NOT NULL
  );
`);

export const DEMO_PROFILE_ID = '9f4c2b8a-3e1d-4c7a-9b2e-7a6d5c4b3a21';

function seedDemoProfile() {
  const existing = db.prepare('SELECT id FROM medical_profiles WHERE id = ?').get(DEMO_PROFILE_ID);
  if (existing) return;

  const accountId = 'acc-demo-patient-001';
  const now = new Date().toISOString();

  db.prepare(
    `INSERT OR IGNORE INTO users (account_id, email, phone, password_hash, created_at)
     VALUES (?, ?, ?, ?, ?)`
  ).run(accountId, 'demo@sems.health', '+919876543210', hashPassword('Emergency123!'), now);

  db.prepare(
    `INSERT OR IGNORE INTO medical_profiles (
      id, account_id, full_name, age, gender, phone, photo_url, blood_group,
      allergies_enc, chronic_conditions_enc, medications_enc, medical_notes_enc,
      auto_sos_on_scan, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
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
    encryptField('Carries EpiPen and Rescue Inhaler in left jacket pocket. If unconscious, check blood glucose immediately.'),
    1,
    now
  );

  const insertContact = db.prepare(
    `INSERT OR IGNORE INTO emergency_contacts (contact_id, user_id, name, relationship, phone_number, priority_order)
     VALUES (?, ?, ?, ?, ?, ?)`
  );
  insertContact.run('c-demo-1', DEMO_PROFILE_ID, 'Priya Sharma', 'Spouse', '+919876500001', 1);
  insertContact.run('c-demo-2', DEMO_PROFILE_ID, 'Dr. Rohan Mehta', 'Primary Physician', '+919876500002', 2);
  insertContact.run('c-demo-3', DEMO_PROFILE_ID, 'Vikram Sharma', 'Father', '+919876500003', 3);
}

seedDemoProfile();

export function formatProfileRow(row) {
  if (!row) return null;
  const contacts = db
    .prepare(
      `SELECT contact_id, user_id, name, relationship, phone_number, priority_order
       FROM emergency_contacts
       WHERE user_id = ?
       ORDER BY priority_order ASC, name ASC`
    )
    .all(row.id);

  return {
    id: row.id,
    account_id: row.account_id,
    full_name: row.full_name,
    age: row.age,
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

/**
 * Public bystander-safe projection: omits account_id and unnecessary personal auth fields.
 */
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

export function getProfileById(profileId) {
  const row = db.prepare('SELECT * FROM medical_profiles WHERE id = ?').get(profileId);
  return formatProfileRow(row);
}

export function getProfileByAccountId(accountId) {
  const row = db.prepare('SELECT * FROM medical_profiles WHERE account_id = ?').get(accountId);
  return formatProfileRow(row);
}

export function createUserAccount({ email, phone, password, full_name }) {
  const accountId = crypto.randomUUID();
  const profileId = crypto.randomUUID();
  const now = new Date().toISOString();

  const tx = db.exec.bind(db);
  tx('BEGIN');
  try {
    db.prepare(
      `INSERT INTO users (account_id, email, phone, password_hash, created_at)
       VALUES (?, ?, ?, ?, ?)`
    ).run(
      accountId,
      email ? email.trim().toLowerCase() : null,
      phone ? phone.trim() : null,
      password ? hashPassword(password) : null,
      now
    );

    db.prepare(
      `INSERT INTO medical_profiles (
        id, account_id, full_name, age, gender, phone, photo_url, blood_group,
        allergies_enc, chronic_conditions_enc, medications_enc, medical_notes_enc,
        auto_sos_on_scan, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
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
    );
    tx('COMMIT');
  } catch (err) {
    tx('ROLLBACK');
    throw err;
  }

  return { account_id: accountId, profile: getProfileById(profileId) };
}

export function updateMedicalProfile(accountId, data) {
  const existing = getProfileByAccountId(accountId);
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

  db.prepare(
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
     WHERE account_id = ?`
  ).run(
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
  );

  return getProfileByAccountId(accountId);
}
