import crypto from 'node:crypto';

const DEFAULT_AUTH_SECRET = 'emrs-dev-auth-secret-change-in-production';
const DEFAULT_ENC_KEY = 'emrs-dev-32-byte-encryption-key!!';

const AUTH_SECRET = process.env.AUTH_SECRET || DEFAULT_AUTH_SECRET;
const RAW_ENC_KEY = process.env.ENCRYPTION_KEY || DEFAULT_ENC_KEY;

function getMasterAesKey() {
  return crypto.createHash('sha256').update(RAW_ENC_KEY).digest();
}

function getBlindIndexKey() {
  return crypto
    .createHmac('sha256', RAW_ENC_KEY)
    .update('sems-blind-index-key-v1')
    .digest();
}

export function getSecurityPosture() {
  return {
    encryption_algorithm: 'AES-256-GCM (Per-Patient DEK Envelope Encryption)',
    password_hashing: 'scrypt (16-byte random salt, timingSafeEqual)',
    blind_index: 'HMAC-SHA256 (email, phone, OTP)',
    using_default_auth_secret: AUTH_SECRET === DEFAULT_AUTH_SECRET,
    using_default_encryption_key: RAW_ENC_KEY === DEFAULT_ENC_KEY
  };
}

/**
 * Generates a unique 256-bit Data Encryption Key (DEK) for a patient record.
 */
export function generatePatientDek() {
  return crypto.randomBytes(32);
}

/**
 * Encrypts a patient's 256-bit DEK using the server's Master KEK (AES-256-GCM).
 */
export function wrapDek(dekBuffer) {
  return encryptWithKey(dekBuffer.toString('base64'), getMasterAesKey());
}

/**
 * Unwraps a patient's 256-bit DEK using the server's Master KEK.
 */
export function unwrapDek(wrappedDek) {
  if (!wrappedDek) return null;
  const b64 = decryptWithKey(wrappedDek, getMasterAesKey(), '');
  if (!b64) return null;
  try {
    const buf = Buffer.from(b64, 'base64');
    return buf.length === 32 ? buf : null;
  } catch {
    return null;
  }
}

export function encryptWithKey(plaintext, keyBuffer) {
  if (plaintext === null || plaintext === undefined) return '';
  const text = typeof plaintext === 'string' ? plaintext : JSON.stringify(plaintext);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', keyBuffer, iv);
  const encrypted = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString('base64')}.${tag.toString('base64')}.${encrypted.toString('base64')}`;
}

export function decryptWithKey(ciphertext, keyBuffer, fallback = '') {
  if (!ciphertext || typeof ciphertext !== 'string') return fallback;
  const parts = ciphertext.split('.');
  if (parts.length !== 3) return ciphertext;
  try {
    const [ivB64, tagB64, dataB64] = parts;
    const decipher = crypto.createDecipheriv(
      'aes-256-gcm',
      keyBuffer,
      Buffer.from(ivB64, 'base64')
    );
    decipher.setAuthTag(Buffer.from(tagB64, 'base64'));
    const decrypted = Buffer.concat([
      decipher.update(Buffer.from(dataB64, 'base64')),
      decipher.final()
    ]);
    return decrypted.toString('utf8');
  } catch {
    return null;
  }
}

/**
 * Encrypts sensitive fields using a per-patient DEK when provided, or the Master Key.
 */
export function encryptField(plaintext, dekBuffer = null) {
  return encryptWithKey(plaintext, dekBuffer || getMasterAesKey());
}

/**
 * Decrypts AES-256-GCM fields; tries the patient DEK first and transparently falls back
 * to the legacy Master Key so pre-migration rows continue working without data loss.
 */
export function decryptField(ciphertext, fallback = '', dekBuffer = null) {
  if (!ciphertext || typeof ciphertext !== 'string') return fallback;
  if (ciphertext.split('.').length !== 3) return ciphertext;

  if (dekBuffer) {
    const withDek = decryptWithKey(ciphertext, dekBuffer, null);
    if (withDek !== null) return withDek;
  }
  const withMaster = decryptWithKey(ciphertext, getMasterAesKey(), null);
  return withMaster !== null ? withMaster : fallback;
}

export function decryptJsonArray(ciphertext, dekBuffer = null) {
  const raw = decryptField(ciphertext, '[]', dekBuffer);
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return raw ? [raw] : [];
  }
}

/**
 * Computes a deterministic HMAC-SHA256 blind index for encrypted email/phone/OTP lookups.
 */
export function blindIndex(value) {
  const normalized = String(value || '').trim().toLowerCase();
  if (!normalized) return null;
  return crypto.createHmac('sha256', getBlindIndexKey()).update(normalized).digest('hex');
}

export function hashOtpCode(code) {
  const clean = String(code || '').trim();
  return crypto
    .createHmac('sha256', getBlindIndexKey())
    .update(`otp:${clean}`)
    .digest('hex');
}

export function verifyOtpHash(inputCode, storedHash) {
  if (!inputCode || !storedHash) return false;
  const candidate = Buffer.from(hashOtpCode(inputCode), 'hex');
  const stored = Buffer.from(String(storedHash), 'hex');
  if (candidate.length !== stored.length) return false;
  return crypto.timingSafeEqual(candidate, stored);
}

/**
 * Masks phone numbers for non-sensitive logs (e.g. +919876500001 -> +91******0001).
 */
export function maskPhoneNumber(phone) {
  const raw = String(phone || '').trim();
  if (!raw) return '';
  if (raw.length <= 4) return '****';
  const prefix = raw.startsWith('+') ? raw.slice(0, 3) : raw.slice(0, 2);
  const suffix = raw.slice(-4);
  const stars = '*'.repeat(Math.max(4, raw.length - prefix.length - suffix.length));
  return `${prefix}${stars}${suffix}`;
}

export function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${hash}`;
}

export function verifyPassword(password, stored) {
  if (!stored || !stored.includes(':')) return false;
  const [salt, keyHex] = stored.split(':');
  const hashBuf = crypto.scryptSync(password, salt, 64);
  const keyBuf = Buffer.from(keyHex, 'hex');
  if (hashBuf.length !== keyBuf.length) return false;
  return crypto.timingSafeEqual(hashBuf, keyBuf);
}

export function signToken(payload, ttlSeconds = 60 * 60 * 24 * 7) {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const body = Buffer.from(
    JSON.stringify({
      ...payload,
      iat: Math.floor(Date.now() / 1000),
      exp: Math.floor(Date.now() / 1000) + ttlSeconds
    })
  ).toString('base64url');
  const signature = crypto
    .createHmac('sha256', AUTH_SECRET)
    .update(`${header}.${body}`)
    .digest('base64url');
  return `${header}.${body}.${signature}`;
}

export function verifyToken(token) {
  if (!token || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [header, body, sig] = parts;
  const expected = crypto
    .createHmac('sha256', AUTH_SECRET)
    .update(`${header}.${body}`)
    .digest('base64url');
  const sigBuf = Buffer.from(sig);
  const expBuf = Buffer.from(expected);
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return null;
  }
  try {
    const parsed = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    if (parsed.exp && parsed.exp < Math.floor(Date.now() / 1000)) return null;
    return parsed;
  } catch {
    return null;
  }
}
