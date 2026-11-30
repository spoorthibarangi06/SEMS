import 'dotenv/config';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import {
  db,
  DEMO_PROFILE_ID,
  createUserAccount,
  getProfileByAccountId,
  getProfileById,
  updateMedicalProfile,
  formatPublicEmergencyProfile
} from './db.js';
import { verifyPassword, signToken, verifyToken } from './crypto.js';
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

export function createApp() {
  const app = express();
  app.set('trust proxy', 1);

  app.use(
    helmet({
      contentSecurityPolicy: false,
      crossOriginEmbedderPolicy: false
    })
  );
  app.use(cors());
  app.use(express.json({ limit: '2mb' }));

  function requireAuth(req, res, next) {
    const authHeader = req.headers.authorization || '';
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : null;
    if (!token) {
      return res.status(401).json({ error: 'Authentication required' });
    }
    const decoded = verifyToken(token);
    if (!decoded || !decoded.account_id) {
      return res.status(401).json({ error: 'Invalid or expired session token' });
    }
    req.auth = decoded;
    return next();
  }

  function getQrOrigin(req) {
    // Allow explicit override from QR Studio query param or APP_ORIGIN env var
    const requestedOrigin = req.query?.origin ? String(req.query.origin).trim() : '';
    if (requestedOrigin && /^https?:\/\/[^/]+$/i.test(requestedOrigin)) {
      return requestedOrigin;
    }
    if (process.env.APP_ORIGIN && process.env.APP_ORIGIN.trim()) {
      return process.env.APP_ORIGIN.trim().replace(/\/+$/, '');
    }

    const proto = req.headers['x-forwarded-proto'] || req.protocol || 'http';
    const rawHost = req.headers['x-forwarded-host'] || req.headers.host || `localhost:${process.env.PORT || 3000}`;

    // If accessed via localhost / 127.0.0.1, rewrite to the PC's LAN IPv4 so phones scanning the QR reach the emergency view!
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

  app.get('/api/health', (_req, res) => {
    res.json({
      status: 'ok',
      service: 'SEMS — Smart Emergency Medical System',
      demo_profile_id: DEMO_PROFILE_ID,
      lan_ip: getLanIpv4(),
      sms_provider: process.env.SMS_PROVIDER || 'mock',
      timestamp: new Date().toISOString()
    });
  });

  // --- AUTH ENDPOINTS ---
  app.post('/api/auth/register', async (req, res) => {
    try {
      const { email, password, phone, full_name } = req.body || {};
      if (!email || !password || !full_name) {
        return res.status(400).json({ error: 'Full name, email, and password are required' });
      }
      if (String(password).length < 6) {
        return res.status(400).json({ error: 'Password must be at least 6 characters' });
      }
      const cleanEmail = String(email).trim().toLowerCase();
      const existing = db.prepare('SELECT account_id FROM users WHERE email = ?').get(cleanEmail);
      if (existing) {
        return res.status(409).json({ error: 'An account with this email already exists' });
      }
      if (phone) {
        const cleanPhone = String(phone).trim();
        const phoneExisting = db.prepare('SELECT account_id FROM users WHERE phone = ?').get(cleanPhone);
        if (phoneExisting) {
          return res.status(409).json({ error: 'An account with this phone number already exists' });
        }
      }

      const { account_id, profile } = createUserAccount({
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

  app.post('/api/auth/login', (req, res) => {
    const { email, password } = req.body || {};
    if (!email || !password) {
      return res.status(400).json({ error: 'Email and password are required' });
    }
    const cleanEmail = String(email).trim().toLowerCase();
    const user = db.prepare('SELECT * FROM users WHERE email = ?').get(cleanEmail);
    if (!user || !verifyPassword(String(password), user.password_hash)) {
      return res.status(401).json({ error: 'Invalid email or password' });
    }
    const profile = getProfileByAccountId(user.account_id);
    const token = signToken({ account_id: user.account_id, profile_id: profile.id });
    return res.json({ token, profile });
  });

  app.post('/api/auth/otp/request', async (req, res) => {
    const { phone } = req.body || {};
    const cleanPhone = String(phone || '').trim();
    if (!cleanPhone || cleanPhone.length < 7) {
      return res.status(400).json({ error: 'Valid mobile number is required' });
    }
    const code = String(crypto.randomInt(100000, 999999));
    const expiresAt = Date.now() + 5 * 60 * 1000;

    db.prepare(
      `INSERT INTO otp_codes (phone, code, expires_at) VALUES (?, ?, ?)
       ON CONFLICT(phone) DO UPDATE SET code = excluded.code, expires_at = excluded.expires_at`
    ).run(cleanPhone, code, expiresAt);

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
  });

  app.post('/api/auth/otp/verify', async (req, res) => {
    const { phone, code, full_name } = req.body || {};
    const cleanPhone = String(phone || '').trim();
    const cleanCode = String(code || '').trim();
    if (!cleanPhone || !cleanCode) {
      return res.status(400).json({ error: 'Phone number and OTP code are required' });
    }

    const otpRow = db.prepare('SELECT * FROM otp_codes WHERE phone = ?').get(cleanPhone);
    if (!otpRow || otpRow.code !== cleanCode || otpRow.expires_at < Date.now()) {
      return res.status(401).json({ error: 'Invalid or expired OTP code' });
    }
    db.prepare('DELETE FROM otp_codes WHERE phone = ?').run(cleanPhone);

    let user = db.prepare('SELECT * FROM users WHERE phone = ?').get(cleanPhone);
    let profile;
    if (!user) {
      const created = createUserAccount({
        email: null,
        phone: cleanPhone,
        password: null,
        full_name: full_name ? String(full_name).trim() : `Patient ${cleanPhone.slice(-4)}`
      });
      user = { account_id: created.account_id };
      profile = created.profile;
    } else {
      profile = getProfileByAccountId(user.account_id);
    }

    const token = signToken({ account_id: user.account_id, profile_id: profile.id });
    const qr = await generateProfileQrBundle(profile, getQrOrigin(req));
    return res.json({ token, profile, qr });
  });

  app.get('/api/auth/me', requireAuth, (req, res) => {
    const profile = getProfileByAccountId(req.auth.account_id);
    if (!profile) return res.status(404).json({ error: 'Profile not found' });
    return res.json({ profile });
  });

  // --- PROFILE & CONTACTS ---
  app.get('/api/profile', requireAuth, (req, res) => {
    const profile = getProfileByAccountId(req.auth.account_id);
    if (!profile) return res.status(404).json({ error: 'Profile not found' });
    return res.json({ profile });
  });

  app.put('/api/profile', requireAuth, async (req, res) => {
    const updated = updateMedicalProfile(req.auth.account_id, req.body || {});
    if (!updated) return res.status(404).json({ error: 'Profile not found' });
    const qr = await generateProfileQrBundle(updated, getQrOrigin(req));
    return res.json({ profile: updated, qr });
  });

  app.delete('/api/profile', requireAuth, (req, res) => {
    db.prepare('DELETE FROM users WHERE account_id = ?').run(req.auth.account_id);
    return res.json({ deleted: true });
  });

  app.post('/api/contacts', requireAuth, async (req, res) => {
    const profile = getProfileByAccountId(req.auth.account_id);
    if (!profile) return res.status(404).json({ error: 'Profile not found' });
    const { name, relationship, phone_number } = req.body || {};
    if (!name || !phone_number) {
      return res.status(400).json({ error: 'Contact name and phone number are required' });
    }
    const maxRow = db
      .prepare('SELECT COALESCE(MAX(priority_order), 0) AS max_order FROM emergency_contacts WHERE user_id = ?')
      .get(profile.id);
    const contactId = crypto.randomUUID();
    db.prepare(
      `INSERT INTO emergency_contacts (contact_id, user_id, name, relationship, phone_number, priority_order)
       VALUES (?, ?, ?, ?, ?, ?)`
    ).run(
      contactId,
      profile.id,
      String(name).trim(),
      String(relationship || 'Emergency Contact').trim(),
      String(phone_number).trim(),
      (maxRow?.max_order || 0) + 1
    );
    const updated = getProfileById(profile.id);
    const qr = await generateProfileQrBundle(updated, getQrOrigin(req));
    return res.status(201).json({ profile: updated, qr });
  });

  app.put('/api/contacts/reorder', requireAuth, async (req, res) => {
    const profile = getProfileByAccountId(req.auth.account_id);
    if (!profile) return res.status(404).json({ error: 'Profile not found' });
    const { contact_ids } = req.body || {};
    if (!Array.isArray(contact_ids)) {
      return res.status(400).json({ error: 'contact_ids array is required' });
    }
    const stmt = db.prepare(
      'UPDATE emergency_contacts SET priority_order = ? WHERE contact_id = ? AND user_id = ?'
    );
    contact_ids.forEach((cid, idx) => {
      stmt.run(idx + 1, cid, profile.id);
    });
    const updated = getProfileById(profile.id);
    const qr = await generateProfileQrBundle(updated, getQrOrigin(req));
    return res.json({ profile: updated, qr });
  });

  app.put('/api/contacts/:contactId', requireAuth, async (req, res) => {
    const profile = getProfileByAccountId(req.auth.account_id);
    if (!profile) return res.status(404).json({ error: 'Profile not found' });
    const { name, relationship, phone_number } = req.body || {};
    db.prepare(
      `UPDATE emergency_contacts
       SET name = COALESCE(?, name),
           relationship = COALESCE(?, relationship),
           phone_number = COALESCE(?, phone_number)
       WHERE contact_id = ? AND user_id = ?`
    ).run(
      name !== undefined ? String(name).trim() : null,
      relationship !== undefined ? String(relationship).trim() : null,
      phone_number !== undefined ? String(phone_number).trim() : null,
      req.params.contactId,
      profile.id
    );
    const updated = getProfileById(profile.id);
    const qr = await generateProfileQrBundle(updated, getQrOrigin(req));
    return res.json({ profile: updated, qr });
  });

  app.delete('/api/contacts/:contactId', requireAuth, async (req, res) => {
    const profile = getProfileByAccountId(req.auth.account_id);
    if (!profile) return res.status(404).json({ error: 'Profile not found' });
    db.prepare('DELETE FROM emergency_contacts WHERE contact_id = ? AND user_id = ?').run(
      req.params.contactId,
      profile.id
    );
    const updated = getProfileById(profile.id);
    const qr = await generateProfileQrBundle(updated, getQrOrigin(req));
    return res.json({ profile: updated, qr });
  });

  // --- QR GENERATION ENDPOINTS ---
  app.get('/api/qr', requireAuth, async (req, res) => {
    try {
      const profile = getProfileByAccountId(req.auth.account_id);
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
      const profile = getProfileByAccountId(req.auth.account_id);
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

  // --- SOS HISTORY ---
  app.get('/api/sos/history', requireAuth, (req, res) => {
    const profile = getProfileByAccountId(req.auth.account_id);
    if (!profile) return res.status(404).json({ error: 'Profile not found' });
    const rows = db
      .prepare('SELECT * FROM sos_alerts WHERE user_id = ? ORDER BY triggered_at DESC LIMIT 50')
      .all(profile.id)
      .map((r) => ({
        ...r,
        sms_recipients: JSON.parse(r.sms_recipients || '[]')
      }));
    return res.json({ alerts: rows });
  });

  function extractProfileId(rawParam) {
    const str = String(rawParam || '');
    const uuidMatch = str.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i);
    return uuidMatch ? uuidMatch[0] : str.trim();
  }

  // --- PUBLIC BYSTANDER EMERGENCY VIEW & AUTO-SOS DISPATCH ---
  app.get('/api/sos/:id', (req, res) => {
    const profile = getProfileById(extractProfileId(req.params.id));
    if (!profile) {
      return res.status(404).json({ error: 'Emergency medical profile not found' });
    }
    return res.json({ profile: formatPublicEmergencyProfile(profile) });
  });

  app.post('/api/sos/:id/trigger', async (req, res) => {
    try {
      const profile = getProfileById(extractProfileId(req.params.id));
      if (!profile) {
        return res.status(404).json({ error: 'Emergency medical profile not found' });
      }

      const { latitude, longitude, accuracy, mode, triggered_by, alert_id, triggered_at } = req.body || {};
      const latNum = typeof latitude === 'number' && Number.isFinite(latitude) ? latitude : null;
      const lngNum = typeof longitude === 'number' && Number.isFinite(longitude) ? longitude : null;
      const accNum = typeof accuracy === 'number' && Number.isFinite(accuracy) ? accuracy : null;
      const locationSource = latNum !== null && lngNum !== null ? 'gps' : 'unavailable';

      const resolvedMode =
        mode === 'offline_sms_fallback'
          ? 'offline_sms_fallback'
          : latNum !== null && lngNum !== null
            ? 'online_api'
            : 'location_unavailable';

      const timestamp = triggered_at || new Date().toISOString();
      const alertId = alert_id || crypto.randomUUID();

      const existingAlert = db.prepare('SELECT * FROM sos_alerts WHERE alert_id = ?').get(alertId);
      if (existingAlert) {
        return res.json({
          deduplicated: true,
          alert: {
            ...existingAlert,
            sms_recipients: JSON.parse(existingAlert.sms_recipients || '[]')
          }
        });
      }

      const messageBody = buildSosMessage({
        profile,
        latitude: latNum,
        longitude: lngNum,
        accuracy: accNum,
        mode: resolvedMode,
        timestamp
      });

      const [dispatchResult, callResult] = await Promise.all([
        dispatchSmsToContacts({
          contacts: profile.emergency_contacts,
          messageBody
        }),
        dispatchAutomatedEmergencyCall({
          profile,
          contacts: profile.emergency_contacts,
          latitude: latNum,
          longitude: lngNum
        })
      ]);

      db.prepare(
        `INSERT INTO sos_alerts (
          alert_id, user_id, latitude, longitude, accuracy, mode,
          sms_status, sms_recipients, message_body, triggered_by, triggered_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        alertId,
        profile.id,
        latNum,
        lngNum,
        accNum,
        resolvedMode,
        dispatchResult.status,
        JSON.stringify(dispatchResult.results),
        messageBody,
        triggered_by || 'scan_auto',
        timestamp
      );

      const numbers = profile.emergency_contacts.map((c) => c.phone_number).filter(Boolean).join(',');
      const smsUri = numbers ? `sms:${numbers}?body=${encodeURIComponent(messageBody)}` : null;
      const primaryPhone = profile.emergency_contacts[0]?.phone_number || null;

      return res.status(201).json({
        alert: {
          alert_id: alertId,
          user_id: profile.id,
          latitude: latNum,
          longitude: lngNum,
          accuracy: accNum,
          location_source: locationSource,
          mode: resolvedMode,
          sms_status: dispatchResult.status,
          sms_recipients: dispatchResult.results,
          call_status: callResult.status,
          call_target: callResult.target,
          call_provider: callResult.provider,
          message_body: messageBody,
          triggered_by: triggered_by || 'scan_auto',
          triggered_at: timestamp
        },
        maps_url: latNum !== null && lngNum !== null ? `https://maps.google.com/?q=${latNum},${lngNum}` : null,
        sms_uri: smsUri,
        tel_uri: primaryPhone ? `tel:${primaryPhone}` : null
      });
    } catch (err) {
      return res.status(500).json({ error: err.message || 'SOS dispatch failed' });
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
  const app = createApp();
  const server = app.listen(PORT, HOST, () => {
    const lanIp = getLanIpv4();
    console.log(`SEMS Server running at http://localhost:${PORT}`);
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
