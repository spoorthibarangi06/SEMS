import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

// Use isolated temp DB for test suite
const tempDbPath = path.join(os.tmpdir(), `emrs-test-${Date.now()}.sqlite`);
process.env.EMRS_DB_PATH = tempDbPath;
process.env.SMS_PROVIDER = 'mock';

const { createApp } = await import('../index.js');
const { initDb, closeDb, getRawEncryptedProfile, DEMO_PROFILE_ID } = await import('../db.js');

await initDb();
const app = createApp();
let server;
let baseUrl;

test.before(async () => {
  await new Promise((resolve) => {
    server = app.listen(0, () => {
      const addr = server.address();
      baseUrl = `http://127.0.0.1:${addr.port}`;
      resolve();
    });
  });
});

test.after(async () => {
  await new Promise((resolve) => server.close(resolve));
  await closeDb();
  for (const suffix of ['', '-wal', '-shm']) {
    if (fs.existsSync(tempDbPath + suffix)) {
      fs.unlinkSync(tempDbPath + suffix);
    }
  }
});

test('GET /api/health and public demo emergency profile omits private fields', async () => {
  const healthResp = await fetch(`${baseUrl}/api/health`);
  assert.equal(healthResp.status, 200);
  const health = await healthResp.json();
  assert.equal(health.status, 'ok');
  assert.equal(health.database_engine, 'sqlite');

  const sosResp = await fetch(`${baseUrl}/api/sos/${DEMO_PROFILE_ID}`);
  assert.equal(sosResp.status, 200);
  const sosData = await sosResp.json();
  assert.equal(sosData.profile.id, DEMO_PROFILE_ID);
  assert.equal(sosData.profile.blood_group, 'O+');
  assert.equal(sosData.profile.account_id, undefined);
  assert.equal(sosData.profile.email, undefined);
  assert.ok(sosData.profile.emergency_contacts.length >= 3);
});

test('Email registration, login, encrypted profile update, contacts reorder, QR dual-payload, and SOS dispatch', async () => {
  const email = `patient-${Date.now()}@test.emrs`;
  const regResp = await fetch(`${baseUrl}/api/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      full_name: 'Meera Nair',
      email,
      password: 'Password123!',
      phone: '+919900112233'
    })
  });
  assert.equal(regResp.status, 201);
  const regData = await regResp.json();
  assert.ok(regData.token);
  assert.ok(regData.qr?.payloads?.offline_plain_text.includes('Meera Nair'));
  assert.ok(regData.qr?.qr_images?.offline_data_url.startsWith('data:image/png;base64,'));
  const profileId = regData.profile.id;

  // Update profile while keeping UUID identical & verify offline QR auto-regenerates
  const updResp = await fetch(`${baseUrl}/api/profile`, {
    method: 'PUT',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${regData.token}`
    },
    body: JSON.stringify({
      full_name: 'Meera Nair',
      age: 29,
      gender: 'Female',
      blood_group: 'B+',
      allergies: ['Sulfa Drugs', 'Shellfish'],
      chronic_conditions: ['Asthma'],
      medications: ['Budesonide Inhaler 200mcg'],
      medical_notes: 'Carries rescue inhaler in handbag.',
      auto_sos_on_scan: true
    })
  });
  assert.equal(updResp.status, 200);
  const updData = await updResp.json();
  assert.equal(updData.profile.id, profileId);
  assert.equal(updData.profile.blood_group, 'B+');
  assert.deepEqual(updData.profile.allergies, ['Sulfa Drugs', 'Shellfish']);
  assert.ok(updData.qr.payloads.offline_plain_text.includes('Blood Group: B+'));
  assert.ok(updData.qr.payloads.offline_plain_text.includes('Budesonide Inhaler 200mcg'));
  assert.ok(!updData.qr.payloads.offline_plain_text.includes('http'));

  // Verify sensitive fields are AES-encrypted at rest in SQLite
  const rawRow = await getRawEncryptedProfile(profileId);
  assert.ok(!rawRow.allergies_enc.includes('Shellfish'));
  assert.equal(rawRow.allergies_enc.split('.').length, 3);

  // Add 2 contacts & reorder
  const c1 = await fetch(`${baseUrl}/api/contacts`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${regData.token}` },
    body: JSON.stringify({ name: 'Kiran Nair', relationship: 'Brother', phone_number: '+919900110001' })
  });
  assert.equal(c1.status, 201);
  const c2 = await fetch(`${baseUrl}/api/contacts`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${regData.token}` },
    body: JSON.stringify({ name: 'Dr. Ananya', relationship: 'Doctor', phone_number: '+919900110002' })
  });
  const c2Data = await c2.json();
  const ids = c2Data.profile.emergency_contacts.map((c) => c.contact_id).reverse();

  const reorderResp = await fetch(`${baseUrl}/api/contacts/reorder`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${regData.token}` },
    body: JSON.stringify({ contact_ids: ids })
  });
  const reorderData = await reorderResp.json();
  assert.equal(reorderData.profile.emergency_contacts[0].name, 'Dr. Ananya');
  assert.ok(reorderData.qr.payloads.offline_plain_text.includes('Dr. Ananya'));
  assert.ok(reorderData.qr.payloads.offline_plain_text.includes('+919900110002'));

  // Generate QR bundle & verify all 9 required fields in offline plain-text and JSON (without any http URL)
  const qrResp = await fetch(`${baseUrl}/api/qr`, {
    headers: {
      Authorization: `Bearer ${regData.token}`,
      Host: 'localhost:3000'
    }
  });
  assert.equal(qrResp.status, 200);
  const qrData = await qrResp.json();
  if (qrData.lan_ip) {
    assert.ok(qrData.payloads.primary_url.includes(qrData.lan_ip));
    assert.ok(!qrData.payloads.primary_url.includes('localhost'));
  }
  assert.ok(qrData.payloads.primary_url.endsWith(`/sos/${profileId}`));
  assert.ok(qrData.payloads.hybrid_offline_url.includes('#d='));
  assert.ok(qrData.payloads.smart_dual_text.startsWith(`${qrData.payloads.primary_url}#\n`));
  assert.ok(qrData.payloads.smart_dual_text.includes('Patient Name: Meera Nair'));

  // Verify /api/sos/:id works even if a mobile scanner appends %0ASEMS... to the path
  const noisySosResp = await fetch(`${baseUrl}/api/sos/${profileId}%0ASEMS%20EMERGENCY`);
  assert.equal(noisySosResp.status, 200);
  const noisySosData = await noisySosResp.json();
  assert.equal(noisySosData.profile.id, profileId);
  assert.ok(qrData.qr_images.smart_data_url.startsWith('data:image/png;base64,'));
  assert.ok(!qrData.payloads.offline_plain_text.includes('http'));
  for (const expected of [
    'Patient Name: Meera Nair',
    'Age: 29',
    'Blood Group: B+',
    'Allergies: Sulfa Drugs, Shellfish',
    'Medical Conditions: Asthma',
    'Current Medications: Budesonide Inhaler 200mcg',
    'Emergency Contact Name: Dr. Ananya',
    'Emergency Contact Number: +919900110002',
    'Emergency Instructions: Carries rescue inhaler in handbag.'
  ]) {
    assert.ok(qrData.payloads.offline_plain_text.includes(expected), `Missing field: ${expected}`);
  }
  const offlineJson = JSON.parse(qrData.payloads.offline_json);
  assert.equal(offlineJson.patient_name, 'Meera Nair');
  assert.equal(offlineJson.age, 29);
  assert.equal(offlineJson.blood_group, 'B+');
  assert.equal(offlineJson.emergency_contact_number, '+919900110002');
  assert.ok(qrData.qr_images.offline_data_url.startsWith('data:image/png;base64,'));
  assert.ok(qrData.qr_images.json_data_url.startsWith('data:image/png;base64,'));

  // Verify downloadable PNG endpoint returns valid PNG bytes
  const dlResp = await fetch(`${baseUrl}/api/qr/download?type=offline&format=png`, {
    headers: { Authorization: `Bearer ${regData.token}` }
  });
  assert.equal(dlResp.status, 200);
  const pngBytes = new Uint8Array(await dlResp.arrayBuffer());
  assert.equal(pngBytes[0], 0x89);
  assert.equal(pngBytes[1], 0x50); // 'P'
  assert.equal(pngBytes[2], 0x4e); // 'N'
  assert.equal(pngBytes[3], 0x47); // 'G'

  // Trigger SOS immediately on scan (online_api -> sends Auto-SMS + Auto-Call)
  const sosTrigResp = await fetch(`${baseUrl}/api/sos/${profileId}/trigger`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      latitude: 12.9716,
      longitude: 77.5946,
      accuracy: 15,
      mode: 'online_api',
      triggered_by: 'scan_auto'
    })
  });
  assert.equal(sosTrigResp.status, 201);
  const sosTrigData = await sosTrigResp.json();
  assert.equal(sosTrigData.alert.mode, 'online_api');
  assert.equal(sosTrigData.alert.sms_status, 'sent');
  assert.equal(sosTrigData.alert.call_status, 'initiated');
  assert.equal(sosTrigData.alert.call_target.phone_number, '+919900110002');
  assert.equal(sosTrigData.alert.sms_recipients.length, 2);
  assert.ok(sosTrigData.maps_url.includes('12.9716'));
  assert.ok(sosTrigData.sms_uri.startsWith('sms:+919900110002,+919900110001'));

  // Trigger offline replay with same alert_id -> deduplicated
  const offlineAlertId = 'offline-replay-uuid-001';
  const r1 = await fetch(`${baseUrl}/api/sos/${profileId}/trigger`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      alert_id: offlineAlertId,
      latitude: null,
      longitude: null,
      mode: 'offline_sms_fallback',
      triggered_by: 'scan_auto_synced'
    })
  });
  assert.equal(r1.status, 201);
  const r2 = await fetch(`${baseUrl}/api/sos/${profileId}/trigger`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      alert_id: offlineAlertId,
      mode: 'offline_sms_fallback'
    })
  });
  const r2Data = await r2.json();
  assert.equal(r2Data.deduplicated, true);
});

test('Mobile OTP request and verify flow', async () => {
  const phone = '+919811122233';
  const reqResp = await fetch(`${baseUrl}/api/auth/otp/request`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ phone })
  });
  assert.equal(reqResp.status, 200);
  const reqData = await reqResp.json();
  assert.ok(reqData.demo_otp);

  const verResp = await fetch(`${baseUrl}/api/auth/otp/verify`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ phone, code: reqData.demo_otp, full_name: 'OTP Patient' })
  });
  assert.equal(verResp.status, 200);
  const verData = await verResp.json();
  assert.ok(verData.token);
  assert.equal(verData.profile.full_name, 'OTP Patient');
});
