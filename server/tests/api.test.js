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
const { normalizePhoneForTwilio } = await import('../sms.js');
const {
  initDb,
  closeDb,
  getRawEncryptedProfile,
  getRawEncryptedMedicalFile,
  getRawDbSecuritySample,
  DEMO_PROFILE_ID,
  DEMO_HOSPITAL_ID
} = await import('../db.js');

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

test('GET /api/health and public demo emergency profile expose only minimal fields & top 2 contacts', async () => {
  const healthResp = await fetch(`${baseUrl}/api/health`);
  assert.equal(healthResp.status, 200);
  const health = await healthResp.json();
  assert.equal(health.status, 'ok');
  assert.equal(health.database_engine, 'sqlite');
  assert.equal(health.demo_hospital_id, DEMO_HOSPITAL_ID);

  const sosResp = await fetch(`${baseUrl}/api/sos/${DEMO_PROFILE_ID}`);
  assert.equal(sosResp.status, 200);
  const sosData = await sosResp.json();
  assert.equal(sosData.profile.id, DEMO_PROFILE_ID);
  assert.equal(sosData.profile.blood_group, 'O+');
  assert.equal(sosData.profile.account_id, undefined);
  assert.equal(sosData.profile.email, undefined);
  assert.equal(sosData.profile.phone, undefined);
  assert.equal(sosData.profile.allergies, undefined);
  assert.equal(sosData.profile.chronic_conditions, undefined);
  assert.equal(sosData.profile.medications, undefined);
  assert.equal(sosData.profile.medical_notes, undefined);
  assert.equal(sosData.profile.emergency_contacts.length, 2);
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

  // Update profile while keeping UUID identical & verify offline QR stays privacy-preserving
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
  assert.ok(!updData.qr.payloads.offline_plain_text.includes('Shellfish'));
  assert.ok(!updData.qr.payloads.offline_plain_text.includes('Asthma'));
  assert.ok(!updData.qr.payloads.offline_plain_text.includes('Budesonide'));
  assert.ok(!updData.qr.payloads.offline_plain_text.includes('http'));

  // Verify sensitive fields are AES-encrypted at rest in SQLite
  const rawRow = await getRawEncryptedProfile(profileId);
  assert.ok(!rawRow.allergies_enc.includes('Shellfish'));
  assert.equal(rawRow.allergies_enc.split('.').length, 3);

  // Add 3 contacts & reorder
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
  assert.equal(c2.status, 201);
  const c3 = await fetch(`${baseUrl}/api/contacts`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${regData.token}` },
    body: JSON.stringify({ name: 'Ramesh Nair', relationship: 'Father', phone_number: '+919900110003' })
  });
  const c3Data = await c3.json();
  // Put Dr. Ananya (#1), Kiran (#2), Ramesh (#3)
  const ids = [
    c3Data.profile.emergency_contacts[1].contact_id,
    c3Data.profile.emergency_contacts[0].contact_id,
    c3Data.profile.emergency_contacts[2].contact_id
  ];

  const reorderResp = await fetch(`${baseUrl}/api/contacts/reorder`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${regData.token}` },
    body: JSON.stringify({ contact_ids: ids })
  });
  const reorderData = await reorderResp.json();
  assert.equal(reorderData.profile.emergency_contacts[0].name, 'Dr. Ananya');
  assert.ok(reorderData.qr.payloads.offline_plain_text.includes('Dr. Ananya'));
  assert.ok(reorderData.qr.payloads.offline_plain_text.includes('Kiran Nair'));
  assert.ok(!reorderData.qr.payloads.offline_plain_text.includes('Ramesh Nair'));

  // Public GET /api/sos/:id must return ONLY minimal fields and top 2 contacts
  const pubResp = await fetch(`${baseUrl}/api/sos/${profileId}`);
  assert.equal(pubResp.status, 200);
  const pubData = await pubResp.json();
  assert.equal(pubData.profile.emergency_contacts.length, 2);
  assert.equal(pubData.profile.emergency_contacts[0].name, 'Dr. Ananya');
  assert.equal(pubData.profile.emergency_contacts[1].name, 'Kiran Nair');
  assert.equal(pubData.profile.allergies, undefined);
  assert.equal(pubData.profile.medications, undefined);

  // Generate QR bundle & verify minimal offline payloads have ZERO sensitive medical history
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
  assert.ok(!qrData.payloads.smart_dual_text.includes('Sulfa Drugs'));
  assert.ok(!qrData.payloads.offline_vcard.includes('Sulfa Drugs'));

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
    'Emergency Contact 1: Dr. Ananya (Doctor)',
    'Emergency Phone 1: +919900110002',
    'Emergency Contact 2: Kiran Nair (Brother)',
    'Emergency Phone 2: +919900110001'
  ]) {
    assert.ok(qrData.payloads.offline_plain_text.includes(expected), `Missing field: ${expected}`);
  }
  const offlineJson = JSON.parse(qrData.payloads.offline_json);
  assert.equal(offlineJson.patient_name, 'Meera Nair');
  assert.equal(offlineJson.age, 29);
  assert.equal(offlineJson.blood_group, 'B+');
  assert.equal(offlineJson.emergency_contacts.length, 2);
  assert.equal(offlineJson.allergies, undefined);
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

  // Upload an encrypted medical file as the patient
  const samplePdfBytes = Buffer.from('%PDF-1.4\n%SEMS Encrypted Medical Report\n', 'utf8');
  const uploadResp = await fetch(`${baseUrl}/api/files`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${regData.token}`
    },
    body: JSON.stringify({
      file_name: 'allergy-report.pdf',
      mime_type: 'application/pdf',
      content_base64: samplePdfBytes.toString('base64')
    })
  });
  assert.equal(uploadResp.status, 201);
  const uploadData = await uploadResp.json();
  const rawFileRow = await getRawEncryptedMedicalFile(uploadData.file.file_id);
  assert.ok(!rawFileRow.content_enc.includes(samplePdfBytes.toString('base64')));
  assert.equal(rawFileRow.content_enc.split('.').length, 3);

  // Trigger SOS immediately on scan (bystander scan -> omits sensitive allergies in message_body, logs scanner_role)
  const sosTrigResp = await fetch(`${baseUrl}/api/sos/${profileId}/trigger`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      latitude: 12.9716,
      longitude: 77.5946,
      accuracy: 15,
      mode: 'online_api',
      scanner_role: 'bystander',
      triggered_by: 'scan_auto'
    })
  });
  assert.equal(sosTrigResp.status, 201);
  const sosTrigData = await sosTrigResp.json();
  assert.equal(sosTrigData.alert.mode, 'online_api');
  assert.equal(sosTrigData.alert.scanner_role, 'bystander');
  assert.equal(sosTrigData.alert.sms_status, 'sent');
  assert.equal(sosTrigData.alert.call_status, 'initiated');
  assert.equal(sosTrigData.alert.call_target.phone_number, '+919900110002');
  assert.equal(sosTrigData.alert.sms_recipients.length, 2);
  assert.ok(!sosTrigData.alert.message_body.includes('Sulfa Drugs'));
  assert.ok(sosTrigData.maps_url.includes('12.9716'));
  assert.ok(sosTrigData.sms_uri.startsWith('sms:+919900110002,+919900110001'));
  assert.ok(!sosTrigData.sms_uri.includes('+919900110003'));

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

  // --- HOSPITAL REGISTRATION, LOGIN, UNLOCK WITH MANDATORY LOCATION & AUDIT LOGS ---
  const hospRegResp = await fetch(`${baseUrl}/api/hospital/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      hospital_name: 'City Trauma Center',
      email: `er-${Date.now()}@trauma.sems`,
      phone: '+918040009999',
      license_number: 'KA-ER-2026-88',
      password: 'HospitalPin99!'
    })
  });
  assert.equal(hospRegResp.status, 201);
  const hospRegData = await hospRegResp.json();
  assert.ok(hospRegData.token);
  assert.ok(hospRegData.hospital.hospital_id.startsWith('HOSP-'));

  // Hospital login with seeded demo account HOSP-1001
  const demoHospLogin = await fetch(`${baseUrl}/api/hospital/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ hospital_id: 'hosp-1001', password: 'Hospital123!' })
  });
  assert.equal(demoHospLogin.status, 200);
  const demoHospData = await demoHospLogin.json();
  assert.equal(demoHospData.hospital.hospital_id, 'HOSP-1001');

  // Wrong hospital credentials must reject unlock
  const badUnlock = await fetch(`${baseUrl}/api/hospital/patient/${profileId}/unlock`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ hospital_id: 'HOSP-1001', password: 'wrong-password' })
  });
  assert.equal(badUnlock.status, 401);

  // Direct unlock on /sos/:id using Hospital ID + Password + GPS coordinates
  const directUnlock = await fetch(`${baseUrl}/api/hospital/patient/${profileId}/unlock`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      hospital_id: hospRegData.hospital.hospital_id,
      password: 'HospitalPin99!',
      latitude: 12.9784,
      longitude: 77.6408,
      accuracy: 12,
      access_method: 'sos_unlock'
    })
  });
  assert.equal(directUnlock.status, 200);
  const directData = await directUnlock.json();
  assert.deepEqual(directData.patient.allergies, ['Sulfa Drugs', 'Shellfish']);
  assert.equal(directData.patient.emergency_contacts.length, 3);
  assert.equal(directData.medical_files.length, 1);
  assert.equal(directData.access_log.latitude, 12.9784);
  assert.equal(directData.access_log.location_status, 'gps');

  // Hospital QR scan inside Hospital Dashboard (authenticated Bearer token + location_unavailable fallback + trigger_sos)
  const dashUnlock = await fetch(`${baseUrl}/api/hospital/patient/${profileId}/unlock`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${hospRegData.token}`
    },
    body: JSON.stringify({
      latitude: null,
      longitude: null,
      access_method: 'hospital_qr_scan',
      trigger_sos: true
    })
  });
  assert.equal(dashUnlock.status, 200);
  const dashData = await dashUnlock.json();
  assert.equal(dashData.access_log.location_status, 'location_unavailable');
  assert.equal(dashData.sos_alert.scanner_role, 'hospital');

  // Authenticated hospital retrieves decrypted medical file bytes
  const hospFileResp = await fetch(
    `${baseUrl}/api/hospital/patient/${profileId}/files/${uploadData.file.file_id}`,
    { headers: { Authorization: `Bearer ${hospRegData.token}` } }
  );
  assert.equal(hospFileResp.status, 200);
  const hospFileText = await hospFileResp.text();
  assert.ok(hospFileText.includes('SEMS Encrypted Medical Report'));

  // Hospital Audit Log & Patient Audit Log both contain recorded accesses
  const hospLogsResp = await fetch(`${baseUrl}/api/hospital/logs`, {
    headers: { Authorization: `Bearer ${hospRegData.token}` }
  });
  const hospLogs = await hospLogsResp.json();
  assert.equal(hospLogs.logs.length, 2);

  const patientLogsResp = await fetch(`${baseUrl}/api/profile/access-logs`, {
    headers: { Authorization: `Bearer ${regData.token}` }
  });
  const patientLogs = await patientLogsResp.json();
  assert.equal(patientLogs.logs.length, 2);

  // --- VERIFY OPTION 1 SECURITY AT REST (PER-PATIENT DEK + ENCRYPTED CONTACTS + BLIND INDEXES) ---
  const rawSample = await getRawDbSecuritySample(profileId);
  assert.equal(rawSample.profile.dek_enc.split('.').length, 3);
  assert.equal(rawSample.profile.phone, '');
  assert.equal(rawSample.user.email, null);
  assert.equal(rawSample.user.phone, null);
  assert.ok(rawSample.user.email_hash && rawSample.user.email_hash.length === 64);
  assert.ok(rawSample.user.email_enc.split('.').length === 3);

  // Every emergency contact must have ZERO plaintext name or phone number in DB!
  assert.equal(rawSample.contacts.length, 3);
  for (const rawContact of rawSample.contacts) {
    assert.equal(rawContact.name, '');
    assert.equal(rawContact.relationship, '');
    assert.equal(rawContact.phone_number, '');
    assert.equal(rawContact.name_enc.split('.').length, 3);
    assert.equal(rawContact.phone_number_enc.split('.').length, 3);
    assert.ok(!rawContact.phone_number_enc.includes('99001100'));
  }

  // Verify two patients have distinct DEKs (key isolation)
  const demoSample = await getRawDbSecuritySample(DEMO_PROFILE_ID);
  assert.notEqual(rawSample.profile.dek_enc, demoSample.profile.dek_enc);

  // SOS alert rows must NOT store raw contact numbers or raw SMS body in plaintext
  assert.ok(rawSample.alerts.length >= 1);
  for (const rawAlert of rawSample.alerts) {
    assert.ok(!rawAlert.sms_recipients.includes('+919900110002'));
    assert.ok(rawAlert.sms_recipients.includes('******0002'));
    assert.equal(rawAlert.message_body, '[Encrypted SOS payload]');
    assert.equal(rawAlert.message_body_enc.split('.').length, 3);
  }

  // Authenticated Patient SOS history still decrypts cleanly
  const sosHistResp = await fetch(`${baseUrl}/api/sos/history`, {
    headers: { Authorization: `Bearer ${regData.token}` }
  });
  const sosHist = await sosHistResp.json();
  assert.ok(sosHist.alerts[0].message_body.includes('Meera Nair'));
});

test('Mobile OTP hashes codes at rest & brute-force login lockout protects accounts', async () => {
  const phone = '+919811122233';
  const reqResp = await fetch(`${baseUrl}/api/auth/otp/request`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ phone })
  });
  assert.equal(reqResp.status, 200);
  const reqData = await reqResp.json();
  assert.ok(reqData.demo_otp);

  // Verify raw otp_codes row stores HMAC hashes, never plaintext phone or plaintext 6-digit OTP
  const preVerifySample = await getRawDbSecuritySample(DEMO_PROFILE_ID);
  assert.ok(preVerifySample.otps.length >= 1);
  for (const row of preVerifySample.otps) {
    assert.ok(!row.phone.includes('9811122233'));
    assert.notEqual(row.code, reqData.demo_otp);
  }

  const verResp = await fetch(`${baseUrl}/api/auth/otp/verify`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ phone, code: reqData.demo_otp, full_name: 'OTP Patient' })
  });
  assert.equal(verResp.status, 200);
  const verData = await verResp.json();
  assert.ok(verData.token);
  assert.equal(verData.profile.full_name, 'OTP Patient');

  // Verify brute-force lockout: 5 failed login attempts trigger 429 lockout on the 6th
  const lockEmail = `locktest-${Date.now()}@test.emrs`;
  await fetch(`${baseUrl}/api/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ full_name: 'Lock Test', email: lockEmail, password: 'ValidPassword123!' })
  });
  for (let i = 0; i < 5; i += 1) {
    const failResp = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: lockEmail, password: 'WrongPassword!' })
    });
    assert.equal(failResp.status, 401);
  }
  const lockedResp = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: lockEmail, password: 'ValidPassword123!' })
  });
  assert.equal(lockedResp.status, 429);
  const lockedData = await lockedResp.json();
  assert.ok(lockedData.retry_after_seconds > 0);
});

test('Indian phone normalization and device SMS + call permission fallback update SOS log status', async () => {
  assert.equal(normalizePhoneForTwilio('6363594071'), '+916363594071');
  assert.equal(normalizePhoneForTwilio('+918073534205'), '+918073534205');

  const devTrigger = await fetch(`${baseUrl}/api/sos/${DEMO_PROFILE_ID}/trigger`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      latitude: 12.82727,
      longitude: 77.5899,
      accuracy: 19,
      mode: 'online_api',
      triggered_by: 'manual_button',
      delivery_channel: 'device_sms'
    })
  });
  assert.equal(devTrigger.status, 201);
  const devData = await devTrigger.json();
  assert.equal(devData.alert.sms_status, 'sent_via_device');
  assert.equal(devData.alert.call_status, 'awaiting_permission');

  // Verify confirming device SMS handoff and call permission on an existing alert
  const stdTrigger = await fetch(`${baseUrl}/api/sos/${DEMO_PROFILE_ID}/trigger`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      latitude: 12.82727,
      longitude: 77.5899,
      mode: 'online_api',
      triggered_by: 'manual_button'
    })
  });
  assert.equal(stdTrigger.status, 201);
  const stdData = await stdTrigger.json();

  const smsFallbackResp = await fetch(
    `${baseUrl}/api/sos/${DEMO_PROFILE_ID}/alert/${stdData.alert.alert_id}/device-fallback`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'device_sms_launched' })
    }
  );
  assert.equal(smsFallbackResp.status, 200);
  const smsFallbackData = await smsFallbackResp.json();
  assert.equal(smsFallbackData.sms_status, 'sent_via_device');

  const callPermResp = await fetch(
    `${baseUrl}/api/sos/${DEMO_PROFILE_ID}/alert/${stdData.alert.alert_id}/device-fallback`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'call_permission_granted' })
    }
  );
  assert.equal(callPermResp.status, 200);
  const callPermData = await callPermResp.json();
  assert.equal(callPermData.call_status, 'initiated_via_device');
});
