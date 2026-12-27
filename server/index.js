import 'dotenv/config';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import {
  DEMO_PROFILE_ID,
  DEMO_HOSPITAL_ID,
  databaseEngine,
  initDb,
  findUserByEmail,
  findUserByPhone,
  createUserAccount,
  getProfileByAccountId,
  getProfileById,
  updateMedicalProfile,
  deleteUserAccount,
  saveOtp,
  verifyAndConsumeOtp,
  addEmergencyContact,
  reorderEmergencyContacts,
  updateEmergencyContact,
  deleteEmergencyContact,
  getSosHistory,
  getSosAlertById,
  insertSosAlert,
  updateSosAlertDeviceStatus,
  formatPublicEmergencyProfile,
  formatHospitalEmergencyProfile,
  sanitizeHospital,
  findHospitalById,
  findHospitalByEmail,
  createHospitalAccount,
  recordHospitalAccessLog,
  getHospitalAccessLogsByHospital,
  getHospitalAccessLogsByPatient,
  insertMedicalFile,
  listMedicalFilesByUser,
  getMedicalFileById,
  deleteMedicalFile
} from './db.js';
import { verifyPassword, signToken, verifyToken, getSecurityPosture } from './crypto.js';
import {
  getClientIp,
  createRateLimiter,
  createBruteForceGuard,
  buildCorsOptions
} from './security.js';
import {
  buildSosMessage,
  dispatchSmsToContacts,
  dispatchAutomatedEmergencyCall
} from './sms.js';
import {
  buildQrPayloads,
  generateProfileQrBundle,
  generateQrPngBuffer,
  generateQrSvg
} from './qr.js';

/**
 * Finds the best non-internal LAN IPv4 address (prefers Wi-Fi / Ethernet over virtual adapters)
 * so QR codes generated while running locally work immediately when scanned by a phone on the same network.
 */
export function getLanIpv4() {
  const nets = os.networkInterfaces();
  const candidates = [];
  for (const [name, addrs] of Object.entries(nets)) {
    const lower = name.toLowerCase();
    const isVirtual = /vethernet|wsl|docker|vmware|virtualbox|loopback|tailscale|tun|tap/.test(lower);
    for (const addr of addrs || []) {
      if (addr.family === 'IPv4' && !addr.internal) {
        candidates.push({ name, address: addr.address, isVirtual });
      }
    }
  }
  const preferred = candidates.find((c) => !c.isVirtual) || candidates[0];
  return preferred ? preferred.address : null;
}

export function createApp(securityConfig = {}) {
  const app = express();
  app.set('trust proxy', 1);

  app.use(
    helmet({
      contentSecurityPolicy: false,
      crossOriginEmbedderPolicy: false,
      frameguard: { action: 'deny' },
      referrerPolicy: { policy: 'strict-origin-when-cross-origin' }
    })
  );
  app.use(cors(buildCorsOptions()));
  app.use(express.json({ limit: '10mb' }));

  const loginGuard = createBruteForceGuard({
    maxAttempts: securityConfig.maxLoginAttempts || 5,
    windowMs: 15 * 60 * 1000,
    lockMs: 15 * 60 * 1000
  });

  const authRateLimiter = createRateLimiter({
    windowMs: 15 * 60 * 1000,
    maxRequests: securityConfig.authRateLimitMax || 40,
    message: 'Too many authentication attempts. Please try again later.'
  });

  const otpRequestRateLimiter = createRateLimiter({
    windowMs: 10 * 60 * 1000,
    maxRequests: securityConfig.otpRateLimitMax || 8,
    keyFn: (req) => `${getClientIp(req)}:${String(req.body?.phone || '').trim()}`,
    message: 'Too many OTP requests. Please wait before requesting another code.'
  });

  const sosTriggerRateLimiter = createRateLimiter({
    windowMs: 5 * 60 * 1000,
    maxRequests: securityConfig.sosRateLimitMax || 20,
    keyFn: (req) => `${getClientIp(req)}:${extractProfileId(req.params.id)}`,
    message: 'Too many SOS trigger requests in a short period.'
  });

  const hospitalUnlockRateLimiter = createRateLimiter({
    windowMs: 10 * 60 * 1000,
    maxRequests: securityConfig.hospitalUnlockRateLimitMax || 30,
    message: 'Too many hospital unlock attempts. Please wait and retry.'
  });

  function requireAuth(req, res, next) {
    const authHeader = req.headers.authorization || '';
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : null;
    if (!token) {
      return res.status(401).json({ error: 'Authentication required' });
    }
    const decoded = verifyToken(token);
    if (!decoded || !decoded.account_id || decoded.role === 'hospital') {
      return res.status(401).json({ error: 'Invalid or expired patient session token' });
    }
    req.auth = decoded;
    return next();
  }

  function requireHospitalAuth(req, res, next) {
    const authHeader = req.headers.authorization || '';
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : null;
    if (!token) {
      return res.status(401).json({ error: 'Hospital authentication required' });
    }
    const decoded = verifyToken(token);
    if (!decoded || decoded.role !== 'hospital' || !decoded.hospital_id) {
      return res.status(401).json({ error: 'Invalid or expired hospital session token' });
    }
    req.hospitalAuth = decoded;
    return next();
  }

  function getQrOrigin(req) {
    const requestedOrigin = req.query?.origin ? String(req.query.origin).trim() : '';
    if (requestedOrigin && /^https?:\/\/[^/]+$/i.test(requestedOrigin)) {
      return requestedOrigin;
    }
    if (process.env.APP_ORIGIN && process.env.APP_ORIGIN.trim()) {
      return process.env.APP_ORIGIN.trim().replace(/\/+$/, '');
    }

    const proto = req.headers['x-forwarded-proto'] || req.protocol || 'http';
    const rawHost = req.headers['x-forwarded-host'] || req.headers.host || `localhost:${process.env.PORT || 3000}`;

    const hostOnly = rawHost.split(':')[0].toLowerCase();
    if (hostOnly === 'localhost' || hostOnly === '127.0.0.1') {
      const lanIp = getLanIpv4();
      if (lanIp) {
        const portPart = rawHost.includes(':') ? `:${rawHost.split(':')[1]}` : '';
        return `${proto}://${lanIp}${portPart}`;
      }
    }

    return `${proto}://${rawHost}`;
  }

  app.get('/api/health', async (_req, res) => {
    try {
      await initDb();
      res.json({
        status: 'ok',
        service: 'SEMS — Smart Emergency Medical System',
        database_engine: databaseEngine,
        demo_profile_id: DEMO_PROFILE_ID,
        demo_hospital_id: DEMO_HOSPITAL_ID,
        lan_ip: getLanIpv4(),
        sms_provider: process.env.SMS_PROVIDER || 'mock',
        security_layer: getSecurityPosture(),
        timestamp: new Date().toISOString()
      });
    } catch (err) {
      res.status(500).json({ status: 'error', error: err.message });
    }
  });

  // --- AUTH ENDPOINTS ---
  app.post('/api/auth/register', authRateLimiter, async (req, res) => {
    try {
      const { email, password, phone, full_name } = req.body || {};
      if (!email || !password || !full_name) {
        return res.status(400).json({ error: 'Full name, email, and password are required' });
      }
      if (String(password).length < 6) {
        return res.status(400).json({ error: 'Password must be at least 6 characters' });
      }
      const cleanEmail = String(email).trim().toLowerCase();
      const existing = await findUserByEmail(cleanEmail);
      if (existing) {
        return res.status(409).json({ error: 'An account with this email already exists' });
      }
      if (phone) {
        const cleanPhone = String(phone).trim();
        const phoneExisting = await findUserByPhone(cleanPhone);
        if (phoneExisting) {
          return res.status(409).json({ error: 'An account with this phone number already exists' });
        }
      }

      const { account_id, profile } = await createUserAccount({
        email: cleanEmail,
        phone: phone ? String(phone).trim() : null,
        password: String(password),
        full_name: String(full_name).trim()
      });

      const token = signToken({ account_id, profile_id: profile.id });
      const qr = await generateProfileQrBundle(profile, getQrOrigin(req));
      return res.status(201).json({ token, profile, qr });
    } catch (err) {
      return res.status(500).json({ error: err.message || 'Registration failed' });
    }
  });

  app.post('/api/auth/login', authRateLimiter, async (req, res) => {
    try {
      const { email, password } = req.body || {};
      if (!email || !password) {
        return res.status(400).json({ error: 'Email and password are required' });
      }
      const cleanEmail = String(email).trim().toLowerCase();
      const lockKey = `patient:${cleanEmail}`;
      const lockState = loginGuard.checkLocked(lockKey);
      if (lockState.locked) {
        res.setHeader('Retry-After', String(lockState.retryAfterSeconds));
        return res.status(429).json({
          error: `Account temporarily locked due to repeated failed logins. Try again in ${lockState.retryAfterSeconds}s.`,
          retry_after_seconds: lockState.retryAfterSeconds
        });
      }

      const user = await findUserByEmail(cleanEmail);
      if (!user || !verifyPassword(String(password), user.password_hash)) {
        loginGuard.recordFailure(lockKey);
        return res.status(401).json({ error: 'Invalid email or password' });
      }
      loginGuard.clearFailures(lockKey);
      const profile = await getProfileByAccountId(user.account_id);
      const token = signToken({ account_id: user.account_id, profile_id: profile.id });
      return res.json({ token, profile });
    } catch (err) {
      return res.status(500).json({ error: err.message || 'Login failed' });
    }
  });

  app.post('/api/auth/otp/request', otpRequestRateLimiter, async (req, res) => {
    try {
      const { phone } = req.body || {};
      const cleanPhone = String(phone || '').trim();
      if (!cleanPhone || cleanPhone.length < 7) {
        return res.status(400).json({ error: 'Valid mobile number is required' });
      }
      const code = String(crypto.randomInt(100000, 999999));
      const expiresAt = Date.now() + 5 * 60 * 1000;

      await saveOtp(cleanPhone, code, expiresAt);

      await dispatchSmsToContacts({
        contacts: [{ name: 'SEMS User', relationship: 'Self', phone_number: cleanPhone }],
        messageBody: `Your SEMS verification OTP is ${code}. Valid for 5 minutes.`
      });

      const isMock = (process.env.SMS_PROVIDER || 'mock').toLowerCase() === 'mock';
      return res.json({
        sent: true,
        expires_in_seconds: 300,
        ...(isMock ? { demo_otp: code } : {})
      });
    } catch (err) {
      return res.status(500).json({ error: err.message || 'Failed to request OTP' });
    }
  });

  app.post('/api/auth/otp/verify', authRateLimiter, async (req, res) => {
    try {
      const { phone, code, full_name } = req.body || {};
      const cleanPhone = String(phone || '').trim();
      const cleanCode = String(code || '').trim();
      if (!cleanPhone || !cleanCode) {
        return res.status(400).json({ error: 'Phone number and OTP code are required' });
      }

      const lockKey = `otp:${cleanPhone}`;
      const lockState = loginGuard.checkLocked(lockKey);
      if (lockState.locked) {
        res.setHeader('Retry-After', String(lockState.retryAfterSeconds));
        return res.status(429).json({
          error: `OTP verification temporarily locked. Request a new OTP in ${lockState.retryAfterSeconds}s.`,
          retry_after_seconds: lockState.retryAfterSeconds
        });
      }

      const valid = await verifyAndConsumeOtp(cleanPhone, cleanCode);
      if (!valid) {
        loginGuard.recordFailure(lockKey);
        return res.status(401).json({ error: 'Invalid or expired OTP code' });
      }
      loginGuard.clearFailures(lockKey);

      let user = await findUserByPhone(cleanPhone);
      let profile;
      if (!user) {
        const created = await createUserAccount({
          email: null,
          phone: cleanPhone,
          password: null,
          full_name: full_name ? String(full_name).trim() : `Patient ${cleanPhone.slice(-4)}`
        });
        user = { account_id: created.account_id };
        profile = created.profile;
      } else {
        profile = await getProfileByAccountId(user.account_id);
      }

      const token = signToken({ account_id: user.account_id, profile_id: profile.id });
      const qr = await generateProfileQrBundle(profile, getQrOrigin(req));
      return res.json({ token, profile, qr });
    } catch (err) {
      return res.status(500).json({ error: err.message || 'OTP verification failed' });
    }
  });

  app.get('/api/auth/me', requireAuth, async (req, res) => {
    try {
      const profile = await getProfileByAccountId(req.auth.account_id);
      if (!profile) return res.status(404).json({ error: 'Profile not found' });
      return res.json({ profile });
    } catch (err) {
      return res.status(500).json({ error: err.message });
    }
  });

  // --- PROFILE & CONTACTS ---
  app.get('/api/profile', requireAuth, async (req, res) => {
    try {
      const profile = await getProfileByAccountId(req.auth.account_id);
      if (!profile) return res.status(404).json({ error: 'Profile not found' });
      return res.json({ profile });
    } catch (err) {
      return res.status(500).json({ error: err.message });
    }
  });

  app.put('/api/profile', requireAuth, async (req, res) => {
    try {
      const updated = await updateMedicalProfile(req.auth.account_id, req.body || {});
      if (!updated) return res.status(404).json({ error: 'Profile not found' });
      const qr = await generateProfileQrBundle(updated, getQrOrigin(req));
      return res.json({ profile: updated, qr });
    } catch (err) {
      return res.status(500).json({ error: err.message || 'Profile update failed' });
    }
  });

  app.delete('/api/profile', requireAuth, async (req, res) => {
    try {
      await deleteUserAccount(req.auth.account_id);
      return res.json({ deleted: true });
    } catch (err) {
      return res.status(500).json({ error: err.message });
    }
  });

  app.post('/api/contacts', requireAuth, async (req, res) => {
    try {
      const profile = await getProfileByAccountId(req.auth.account_id);
      if (!profile) return res.status(404).json({ error: 'Profile not found' });
      const { name, relationship, phone_number } = req.body || {};
      if (!name || !phone_number) {
        return res.status(400).json({ error: 'Contact name and phone number are required' });
      }
      const updated = await addEmergencyContact(profile.id, { name, relationship, phone_number });
      const qr = await generateProfileQrBundle(updated, getQrOrigin(req));
      return res.status(201).json({ profile: updated, qr });
    } catch (err) {
      return res.status(500).json({ error: err.message });
    }
  });

  app.put('/api/contacts/reorder', requireAuth, async (req, res) => {
    try {
      const profile = await getProfileByAccountId(req.auth.account_id);
      if (!profile) return res.status(404).json({ error: 'Profile not found' });
      const { contact_ids } = req.body || {};
      if (!Array.isArray(contact_ids)) {
        return res.status(400).json({ error: 'contact_ids array is required' });
      }
      const updated = await reorderEmergencyContacts(profile.id, contact_ids);
      const qr = await generateProfileQrBundle(updated, getQrOrigin(req));
      return res.json({ profile: updated, qr });
    } catch (err) {
      return res.status(500).json({ error: err.message });
    }
  });

  app.put('/api/contacts/:contactId', requireAuth, async (req, res) => {
    try {
      const profile = await getProfileByAccountId(req.auth.account_id);
      if (!profile) return res.status(404).json({ error: 'Profile not found' });
      const { name, relationship, phone_number } = req.body || {};
      const updated = await updateEmergencyContact(profile.id, req.params.contactId, {
        name,
        relationship,
        phone_number
      });
      const qr = await generateProfileQrBundle(updated, getQrOrigin(req));
      return res.json({ profile: updated, qr });
    } catch (err) {
      return res.status(500).json({ error: err.message });
    }
  });

  app.delete('/api/contacts/:contactId', requireAuth, async (req, res) => {
    try {
      const profile = await getProfileByAccountId(req.auth.account_id);
      if (!profile) return res.status(404).json({ error: 'Profile not found' });
      const updated = await deleteEmergencyContact(profile.id, req.params.contactId);
      const qr = await generateProfileQrBundle(updated, getQrOrigin(req));
      return res.json({ profile: updated, qr });
    } catch (err) {
      return res.status(500).json({ error: err.message });
    }
  });

  // --- QR GENERATION ENDPOINTS ---
  app.get('/api/qr', requireAuth, async (req, res) => {
    try {
      const profile = await getProfileByAccountId(req.auth.account_id);
      if (!profile) return res.status(404).json({ error: 'Profile not found' });
      const origin = getQrOrigin(req);
      const bundle = await generateProfileQrBundle(profile, origin);

      return res.json({
        ...bundle,
        lan_ip: getLanIpv4()
      });
    } catch (err) {
      return res.status(500).json({ error: err.message || 'QR generation failed' });
    }
  });

  app.get('/api/qr/download', requireAuth, async (req, res) => {
    try {
      const profile = await getProfileByAccountId(req.auth.account_id);
      if (!profile) return res.status(404).json({ error: 'Profile not found' });
      const origin = getQrOrigin(req);
      const payloads = buildQrPayloads(profile, origin);
      const type = String(req.query.type || 'offline');
      const format = String(req.query.format || 'png');

      const text =
        type === 'smart'
          ? payloads.smart_dual_text
          : type === 'primary'
            ? payloads.primary_url
            : type === 'json'
              ? payloads.offline_json
              : type === 'vcard'
                ? payloads.offline_vcard
                : type === 'sms'
                  ? payloads.offline_sms_qr
                  : type === 'hybrid'
                    ? payloads.hybrid_offline_url
                    : payloads.offline_plain_text;

      if (format === 'svg') {
        const svg = await generateQrSvg(text, { width: 600 });
        res.setHeader('Content-Type', 'image/svg+xml');
        res.setHeader('Content-Disposition', `attachment; filename="sems-qr-${type}-${profile.id.slice(0, 8)}.svg"`);
        return res.send(svg);
      }

      const png = await generateQrPngBuffer(text, { width: 1000 });
      res.setHeader('Content-Type', 'image/png');
      res.setHeader('Content-Disposition', `attachment; filename="sems-qr-${type}-${profile.id.slice(0, 8)}.png"`);
      return res.send(png);
    } catch (err) {
      return res.status(500).json({ error: err.message || 'QR download failed' });
    }
  });

  // --- PATIENT ACCESS AUDIT LOGS & ENCRYPTED MEDICAL FILES ---
  app.get('/api/profile/access-logs', requireAuth, async (req, res) => {
    try {
      const profile = await getProfileByAccountId(req.auth.account_id);
      if (!profile) return res.status(404).json({ error: 'Profile not found' });
      const logs = await getHospitalAccessLogsByPatient(profile.id);
      return res.json({
        logs: logs.map((l) => ({
          ...l,
          maps_url:
            l.latitude !== null && l.longitude !== null
              ? `https://maps.google.com/?q=${l.latitude},${l.longitude}`
              : null
        }))
      });
    } catch (err) {
      return res.status(500).json({ error: err.message });
    }
  });

  app.get('/api/files', requireAuth, async (req, res) => {
    try {
      const profile = await getProfileByAccountId(req.auth.account_id);
      if (!profile) return res.status(404).json({ error: 'Profile not found' });
      const files = await listMedicalFilesByUser(profile.id);
      return res.json({ files });
    } catch (err) {
      return res.status(500).json({ error: err.message });
    }
  });

  const ALLOWED_FILE_TYPES = new Set(['application/pdf', 'image/png', 'image/jpeg', 'image/jpg']);
  const MAX_MEDICAL_FILE_BYTES = 5 * 1024 * 1024;

  app.post('/api/files', requireAuth, async (req, res) => {
    try {
      const profile = await getProfileByAccountId(req.auth.account_id);
      if (!profile) return res.status(404).json({ error: 'Profile not found' });
      const { file_name, mime_type, content_base64 } = req.body || {};
      const cleanName = String(file_name || '').trim();
      const cleanMime = String(mime_type || '').trim().toLowerCase();
      if (!cleanName || !cleanMime || !content_base64) {
        return res.status(400).json({ error: 'file_name, mime_type, and content_base64 are required' });
      }
      if (!ALLOWED_FILE_TYPES.has(cleanMime)) {
        return res.status(400).json({ error: 'Only PDF, PNG, and JPG medical files are supported' });
      }
      const rawB64 = String(content_base64).replace(/^data:[^;]+;base64,/, '');
      const buf = Buffer.from(rawB64, 'base64');
      if (!buf.length || buf.length > MAX_MEDICAL_FILE_BYTES) {
        return res.status(400).json({ error: 'File must be non-empty and at most 5 MB' });
      }
      const file = await insertMedicalFile({
        user_id: profile.id,
        file_name: cleanName,
        mime_type: cleanMime === 'image/jpg' ? 'image/jpeg' : cleanMime,
        size_bytes: buf.length,
        content_base64: rawB64
      });
      return res.status(201).json({ file });
    } catch (err) {
      return res.status(500).json({ error: err.message || 'File upload failed' });
    }
  });

  app.get('/api/files/:fileId', requireAuth, async (req, res) => {
    try {
      const profile = await getProfileByAccountId(req.auth.account_id);
      if (!profile) return res.status(404).json({ error: 'Profile not found' });
      const file = await getMedicalFileById(req.params.fileId, profile.id);
      if (!file) return res.status(404).json({ error: 'Medical file not found' });
      const buf = Buffer.from(file.content_base64 || '', 'base64');
      res.setHeader('Content-Type', file.mime_type);
      res.setHeader('Content-Disposition', `inline; filename="${file.file_name.replace(/["\r\n]/g, '')}"`);
      return res.send(buf);
    } catch (err) {
      return res.status(500).json({ error: err.message });
    }
  });

  app.delete('/api/files/:fileId', requireAuth, async (req, res) => {
    try {
      const profile = await getProfileByAccountId(req.auth.account_id);
      if (!profile) return res.status(404).json({ error: 'Profile not found' });
      await deleteMedicalFile(req.params.fileId, profile.id);
      return res.json({ deleted: true });
    } catch (err) {
      return res.status(500).json({ error: err.message });
    }
  });

  // --- SOS HISTORY ---
  app.get('/api/sos/history', requireAuth, async (req, res) => {
    try {
      const profile = await getProfileByAccountId(req.auth.account_id);
      if (!profile) return res.status(404).json({ error: 'Profile not found' });
      const alerts = await getSosHistory(profile.id);
      return res.json({ alerts });
    } catch (err) {
      return res.status(500).json({ error: err.message });
    }
  });

  function extractProfileId(rawParam) {
    const str = String(rawParam || '');
    const uuidMatch = str.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i);
    return uuidMatch ? uuidMatch[0] : str.trim();
  }

  function normalizeLocationInput(body = {}) {
    const latNum = typeof body.latitude === 'number' && Number.isFinite(body.latitude) ? body.latitude : null;
    const lngNum = typeof body.longitude === 'number' && Number.isFinite(body.longitude) ? body.longitude : null;
    const accNum = typeof body.accuracy === 'number' && Number.isFinite(body.accuracy) ? body.accuracy : null;
    const hasCoords = latNum !== null && lngNum !== null;
    return {
      latitude: latNum,
      longitude: lngNum,
      accuracy: accNum,
      hasCoords,
      location_status: hasCoords ? 'gps' : 'location_unavailable',
      maps_url: hasCoords ? `https://maps.google.com/?q=${latNum},${lngNum}` : null
    };
  }

  async function dispatchAndRecordSos({ profile, body = {} }) {
    const loc = normalizeLocationInput(body);
    const scannerRole = body.scanner_role === 'hospital' ? 'hospital' : 'bystander';
    const resolvedMode =
      body.mode === 'offline_sms_fallback'
        ? 'offline_sms_fallback'
        : loc.hasCoords
          ? 'online_api'
          : 'location_unavailable';

    const timestamp = body.triggered_at || new Date().toISOString();
    const alertId = body.alert_id || crypto.randomUUID();

    const existingAlert = await getSosAlertById(alertId);
    if (existingAlert) {
      return {
        statusCode: 200,
        payload: {
          deduplicated: true,
          alert: {
            ...existingAlert,
            sms_recipients: JSON.parse(existingAlert.sms_recipients || '[]')
          }
        }
      };
    }

    const triggeredBy = body.triggered_by || 'manual_button';
    const messageBody = buildSosMessage({
      profile,
      latitude: loc.latitude,
      longitude: loc.longitude,
      accuracy: loc.accuracy,
      mode: resolvedMode,
      scannerRole,
      triggeredBy,
      timestamp
    });

    let dispatchResult;
    let callResult;
    if (body.delivery_channel === 'device_sms') {
      const contacts = profile.emergency_contacts || [];
      dispatchResult = {
        provider: 'device_cellular_sms',
        status: contacts.length ? 'sent_via_device' : 'no_contacts',
        results: contacts.map((c) => ({
          name: c.name,
          relationship: c.relationship,
          phone_number: c.phone_number,
          delivered: true,
          provider: 'device_cellular_sms',
          external_id: null,
          error: null
        }))
      };
      callResult = {
        status: contacts.length ? 'awaiting_permission' : 'no_contacts',
        target: contacts[0] || null,
        provider: 'device_dialer'
      };
    } else {
      [dispatchResult, callResult] = await Promise.all([
        dispatchSmsToContacts({
          contacts: profile.emergency_contacts,
          messageBody
        }),
        dispatchAutomatedEmergencyCall({
          profile,
          contacts: profile.emergency_contacts,
          latitude: loc.latitude,
          longitude: loc.longitude
        })
      ]);
    }

    await insertSosAlert({
      alert_id: alertId,
      user_id: profile.id,
      latitude: loc.latitude,
      longitude: loc.longitude,
      accuracy: loc.accuracy,
      mode: resolvedMode,
      sms_status: dispatchResult.status,
      sms_recipients: dispatchResult.results,
      message_body: messageBody,
      triggered_by: triggeredBy,
      scanner_role: scannerRole,
      triggered_at: timestamp
    });

    // Only expose top 2 contacts in unauthenticated bystander SMS/tel links
    const publicContacts = (profile.emergency_contacts || []).slice(0, 2);
    const numbers = publicContacts.map((c) => c.phone_number).filter(Boolean).join(',');
    const smsUri = numbers ? `sms:${numbers}?body=${encodeURIComponent(messageBody)}` : null;
    const primaryPhone = publicContacts[0]?.phone_number || null;

    return {
      statusCode: 201,
      payload: {
        alert: {
          alert_id: alertId,
          user_id: profile.id,
          latitude: loc.latitude,
          longitude: loc.longitude,
          accuracy: loc.accuracy,
          location_source: loc.location_status,
          mode: resolvedMode,
          sms_status: dispatchResult.status,
          sms_recipients: dispatchResult.results.slice(0, 2),
          call_status: callResult.status,
          call_target: callResult.target
            ? {
                name: callResult.target.name,
                relationship: callResult.target.relationship,
                phone_number: callResult.target.phone_number
              }
            : null,
          call_provider: callResult.provider,
          message_body: messageBody,
          triggered_by: body.triggered_by || 'scan_auto',
          scanner_role: scannerRole,
          triggered_at: timestamp
        },
        maps_url: loc.maps_url,
        sms_uri: smsUri,
        tel_uri: primaryPhone ? `tel:${primaryPhone}` : null
      }
    };
  }

  // --- PUBLIC BYSTANDER EMERGENCY VIEW & AUTO-SOS DISPATCH ---
  app.get('/api/sos/:id', async (req, res) => {
    try {
      const profile = await getProfileById(extractProfileId(req.params.id));
      if (!profile) {
        return res.status(404).json({ error: 'Emergency medical profile not found' });
      }
      return res.json({ profile: formatPublicEmergencyProfile(profile) });
    } catch (err) {
      return res.status(500).json({ error: err.message });
    }
  });

  app.post('/api/sos/:id/trigger', sosTriggerRateLimiter, async (req, res) => {
    try {
      const profile = await getProfileById(extractProfileId(req.params.id));
      if (!profile) {
        return res.status(404).json({ error: 'Emergency medical profile not found' });
      }

      const result = await dispatchAndRecordSos({ profile, body: req.body || {} });
      return res.status(result.statusCode).json(result.payload);
    } catch (err) {
      return res.status(500).json({ error: err.message || 'SOS dispatch failed' });
    }
  });

  app.post('/api/sos/:id/alert/:alertId/device-fallback', sosTriggerRateLimiter, async (req, res) => {
    try {
      const profileId = extractProfileId(req.params.id);
      const profile = await getProfileById(profileId);
      if (!profile) {
        return res.status(404).json({ error: 'Emergency medical profile not found' });
      }

      const { action } = req.body || {};
      if (action === 'call_permission_granted') {
        return res.json({
          ok: true,
          call_status: 'initiated_via_device'
        });
      }

      const updated = await updateSosAlertDeviceStatus(req.params.alertId, profileId, {
        sms_status: 'sent_via_device',
        mark_recipients_device_sent: true
      });
      if (!updated) {
        return res.status(404).json({ error: 'SOS alert not found' });
      }
      return res.json({
        ok: true,
        sms_status: updated.sms_status
      });
    } catch (err) {
      return res.status(500).json({ error: err.message || 'Failed to update device fallback status' });
    }
  });

  // --- HOSPITAL AUTHENTICATION, UNLOCK & AUDIT LOGS ---
  app.post('/api/hospital/register', authRateLimiter, async (req, res) => {
    try {
      const { hospital_id, hospital_name, email, phone, license_number, password } = req.body || {};
      if (!hospital_name || !email || !password) {
        return res.status(400).json({ error: 'Hospital name, email, and password/PIN are required' });
      }
      if (String(password).length < 6) {
        return res.status(400).json({ error: 'Password/PIN must be at least 6 characters' });
      }
      const cleanEmail = String(email).trim().toLowerCase();
      if (await findHospitalByEmail(cleanEmail)) {
        return res.status(409).json({ error: 'A hospital with this email is already registered' });
      }
      if (hospital_id && (await findHospitalById(hospital_id))) {
        return res.status(409).json({ error: 'This Hospital ID is already taken' });
      }

      const hospital = await createHospitalAccount({
        hospital_id,
        hospital_name,
        email: cleanEmail,
        phone,
        license_number,
        password
      });

      const token = signToken({
        role: 'hospital',
        hospital_id: hospital.hospital_id,
        hospital_name: hospital.hospital_name
      });
      return res.status(201).json({ token, hospital });
    } catch (err) {
      return res.status(500).json({ error: err.message || 'Hospital registration failed' });
    }
  });

  app.post('/api/hospital/login', authRateLimiter, async (req, res) => {
    try {
      const { hospital_id, password } = req.body || {};
      if (!hospital_id || !password) {
        return res.status(400).json({ error: 'Hospital ID and password/PIN are required' });
      }
      const normHospitalId = String(hospital_id).trim().toUpperCase();
      const lockKey = `hospital:${normHospitalId}`;
      const lockState = loginGuard.checkLocked(lockKey);
      if (lockState.locked) {
        res.setHeader('Retry-After', String(lockState.retryAfterSeconds));
        return res.status(429).json({
          error: `Hospital login temporarily locked due to repeated failures. Retry in ${lockState.retryAfterSeconds}s.`,
          retry_after_seconds: lockState.retryAfterSeconds
        });
      }

      const row = await findHospitalById(normHospitalId);
      if (!row || !verifyPassword(String(password), row.password_hash)) {
        loginGuard.recordFailure(lockKey);
        return res.status(401).json({ error: 'Invalid Hospital ID or password/PIN' });
      }
      if (!row.verified) {
        return res.status(403).json({ error: 'Hospital account is inactive or pending verification' });
      }
      loginGuard.clearFailures(lockKey);
      const hospital = sanitizeHospital(row);
      const token = signToken({
        role: 'hospital',
        hospital_id: hospital.hospital_id,
        hospital_name: hospital.hospital_name
      });
      return res.json({ token, hospital });
    } catch (err) {
      return res.status(500).json({ error: err.message || 'Hospital login failed' });
    }
  });

  app.get('/api/hospital/me', requireHospitalAuth, async (req, res) => {
    try {
      const row = await findHospitalById(req.hospitalAuth.hospital_id);
      if (!row) return res.status(404).json({ error: 'Hospital account not found' });
      return res.json({ hospital: sanitizeHospital(row) });
    } catch (err) {
      return res.status(500).json({ error: err.message });
    }
  });

  app.get('/api/hospital/logs', requireHospitalAuth, async (req, res) => {
    try {
      const logs = await getHospitalAccessLogsByHospital(req.hospitalAuth.hospital_id);
      return res.json({
        logs: logs.map((l) => ({
          ...l,
          maps_url:
            l.latitude !== null && l.longitude !== null
              ? `https://maps.google.com/?q=${l.latitude},${l.longitude}`
              : null
        }))
      });
    } catch (err) {
      return res.status(500).json({ error: err.message });
    }
  });

  app.post('/api/hospital/patient/:id/unlock', hospitalUnlockRateLimiter, async (req, res) => {
    try {
      let hospital = null;
      let hospitalToken = null;

      // Authenticate via Bearer hospital JWT OR Hospital ID + Password/PIN
      const authHeader = req.headers.authorization || '';
      const bearerToken = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : null;
      if (bearerToken) {
        const decoded = verifyToken(bearerToken);
        if (decoded && decoded.role === 'hospital' && decoded.hospital_id) {
          const row = await findHospitalById(decoded.hospital_id);
          if (row && row.verified) {
            hospital = sanitizeHospital(row);
            hospitalToken = bearerToken;
          }
        }
      }

      if (!hospital) {
        const { hospital_id, password } = req.body || {};
        if (!hospital_id || !password) {
          return res.status(401).json({ error: 'Valid Hospital ID and password/PIN are required to unlock records' });
        }
        const normHospitalId = String(hospital_id).trim().toUpperCase();
        const lockKey = `hospital:${normHospitalId}`;
        const lockState = loginGuard.checkLocked(lockKey);
        if (lockState.locked) {
          res.setHeader('Retry-After', String(lockState.retryAfterSeconds));
          return res.status(429).json({
            error: `Hospital access temporarily locked due to repeated failures. Retry in ${lockState.retryAfterSeconds}s.`,
            retry_after_seconds: lockState.retryAfterSeconds
          });
        }

        const row = await findHospitalById(normHospitalId);
        if (!row || !verifyPassword(String(password), row.password_hash)) {
          loginGuard.recordFailure(lockKey);
          return res.status(401).json({ error: 'Invalid Hospital ID or password/PIN' });
        }
        if (!row.verified) {
          return res.status(403).json({ error: 'Hospital account is inactive' });
        }
        loginGuard.clearFailures(lockKey);
        hospital = sanitizeHospital(row);
        hospitalToken = signToken({
          role: 'hospital',
          hospital_id: hospital.hospital_id,
          hospital_name: hospital.hospital_name
        });
      }

      const profile = await getProfileById(extractProfileId(req.params.id));
      if (!profile) {
        return res.status(404).json({ error: 'Patient medical profile not found' });
      }

      const loc = normalizeLocationInput(req.body || {});
      const accessMethod = ['sos_unlock', 'hospital_dashboard_lookup', 'hospital_qr_scan'].includes(
        req.body?.access_method
      )
        ? req.body.access_method
        : 'sos_unlock';

      const accessLog = await recordHospitalAccessLog({
        hospital_id: hospital.hospital_id,
        hospital_name: hospital.hospital_name,
        user_id: profile.id,
        patient_name: profile.full_name,
        access_method: accessMethod,
        latitude: loc.latitude,
        longitude: loc.longitude,
        accuracy: loc.accuracy,
        location_status: loc.location_status
      });

      let sosAlert = null;
      if (req.body?.trigger_sos) {
        const sosResult = await dispatchAndRecordSos({
          profile,
          body: {
            ...(req.body || {}),
            scanner_role: 'hospital',
            triggered_by: accessMethod === 'hospital_qr_scan' ? 'hospital_qr_scan' : 'hospital_lookup'
          }
        });
        sosAlert = sosResult.payload.alert;
      }

      const files = await listMedicalFilesByUser(profile.id);
      return res.json({
        hospital,
        hospital_token: hospitalToken,
        patient: formatHospitalEmergencyProfile(profile),
        medical_files: files,
        access_log: {
          ...accessLog,
          maps_url: loc.maps_url
        },
        ...(sosAlert ? { sos_alert: sosAlert } : {})
      });
    } catch (err) {
      return res.status(500).json({ error: err.message || 'Hospital unlock failed' });
    }
  });

  app.get('/api/hospital/patient/:id/files/:fileId', requireHospitalAuth, async (req, res) => {
    try {
      const profileId = extractProfileId(req.params.id);
      const file = await getMedicalFileById(req.params.fileId, profileId);
      if (!file) return res.status(404).json({ error: 'Medical file not found' });
      const buf = Buffer.from(file.content_base64 || '', 'base64');
      res.setHeader('Content-Type', file.mime_type);
      res.setHeader('Content-Disposition', `inline; filename="${file.file_name.replace(/["\r\n]/g, '')}"`);
      return res.send(buf);
    } catch (err) {
      return res.status(500).json({ error: err.message });
    }
  });

  // Serve built frontend in dist/
  const distDir = path.resolve(process.cwd(), 'dist');
  if (fs.existsSync(distDir)) {
    app.use(express.static(distDir, { maxAge: '1h' }));
    app.get('*', (req, res, next) => {
      if (req.path.startsWith('/api/')) return next();
      return res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  return app;
}

const isMainModule =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));

if (isMainModule) {
  const PORT = Number(process.env.PORT || 3000);
  const HOST = process.env.HOST || '0.0.0.0';
  await initDb();
  const app = createApp();
  const server = app.listen(PORT, HOST, () => {
    const lanIp = getLanIpv4();
    console.log(`SEMS Server running at http://localhost:${PORT} (DB: ${databaseEngine})`);
    if (lanIp) {
      console.log(`SEMS Mobile LAN URL (for phone QR scans): http://${lanIp}:${PORT}`);
      console.log(`Demo emergency QR route: http://${lanIp}:${PORT}/sos/${DEMO_PROFILE_ID}`);
    } else {
      console.log(`Demo emergency QR route: http://localhost:${PORT}/sos/${DEMO_PROFILE_ID}`);
    }
  });

  server.on('error', (err) => {
    if (err.code === 'EADDRINUSE') {
      console.error(
        `Port ${PORT} is already in use by another process. Stop the existing server (or set PORT=3001) and retry.`
      );
      process.exit(1);
    }
    throw err;
  });
}
