import QRCode from 'qrcode';

/**
 * Structured plain text containing all 9 required emergency medical fields.
 * Intentionally excludes http(s) URLs so default iPhone and Android camera apps
 * display the readable medical text immediately offline instead of trying to open a webpage.
 */
export function buildOfflineStructuredText(profile) {
  const primaryContact = (profile.emergency_contacts || [])[0];
  const contactName = primaryContact
    ? `${primaryContact.name}${primaryContact.relationship ? ` (${primaryContact.relationship})` : ''}`
    : 'Not set';
  const contactPhone = primaryContact?.phone_number || 'Not set';

  const allergies = profile.allergies?.length ? profile.allergies.join(', ') : 'None listed';
  const conditions = profile.chronic_conditions?.length
    ? profile.chronic_conditions.join(', ')
    : 'None listed';
  const medications = profile.medications?.length ? profile.medications.join(', ') : 'None listed';
  const instructions = (profile.medical_notes || '').trim() || 'None listed';

  return [
    'SEMS EMERGENCY MEDICAL ID',
    `Patient Name: ${profile.full_name || 'Unknown'}`,
    `Age: ${profile.age ? profile.age : 'Not specified'}`,
    `Blood Group: ${profile.blood_group || 'Unknown'}`,
    `Allergies: ${allergies}`,
    `Medical Conditions: ${conditions}`,
    `Current Medications: ${medications}`,
    `Emergency Contact Name: ${contactName}`,
    `Emergency Contact Number: ${contactPhone}`,
    `Emergency Instructions: ${instructions.slice(0, 180)}`
  ].join('\n');
}

/**
 * Structured JSON representation containing all 9 required emergency medical fields.
 */
export function buildOfflineStructuredJson(profile) {
  const primaryContact = (profile.emergency_contacts || [])[0];
  return JSON.stringify({
    type: 'SEMS_EMERGENCY_MEDICAL_ID',
    patient_name: profile.full_name || 'Unknown',
    age: profile.age || null,
    blood_group: profile.blood_group || 'Unknown',
    allergies: profile.allergies || [],
    medical_conditions: profile.chronic_conditions || [],
    current_medications: profile.medications || [],
    emergency_contact_name: primaryContact?.name || 'Not set',
    emergency_contact_number: primaryContact?.phone_number || 'Not set',
    emergency_instructions: (profile.medical_notes || '').trim().slice(0, 180) || 'None listed'
  });
}

/**
 * Standard vCard 3.0 offline contact + medical notes card (no URL) for native phone dialer/contacts import.
 */
export function buildOfflineVcard(profile) {
  const primaryContact = (profile.emergency_contacts || [])[0];
  const contactStr = primaryContact
    ? `${primaryContact.name} (${primaryContact.relationship || 'ICE'}): ${primaryContact.phone_number}`
    : 'Not set';

  return [
    'BEGIN:VCARD',
    'VERSION:3.0',
    `FN:ICE - ${profile.full_name || 'Patient'} (${profile.blood_group || 'N/A'})`,
    primaryContact?.phone_number ? `TEL;TYPE=CELL:${primaryContact.phone_number}` : '',
    `NOTE:Age: ${profile.age || 'N/A'} | Blood: ${profile.blood_group || 'Unknown'} | Allergies: ${
      profile.allergies?.length ? profile.allergies.join(', ') : 'None'
    } | Conditions: ${
      profile.chronic_conditions?.length ? profile.chronic_conditions.join(', ') : 'None'
    } | Meds: ${
      profile.medications?.length ? profile.medications.join(', ') : 'None'
    } | Instructions: ${(profile.medical_notes || '').trim().slice(0, 120) || 'None'} | ICE: ${contactStr}`,
    'END:VCARD'
  ]
    .filter(Boolean)
    .join('\n');
}

/**
 * Builds all QR payloads:
 * - offline_plain_text: Fully offline structured text (all 9 fields, zero URLs)
 * - offline_json: Fully offline structured JSON (all 9 fields, zero URLs)
 * - offline_vcard: Fully offline vCard 3.0
 * - primary_url & hybrid_offline_url: Optional online Auto-SOS / PWA emergency view
 * - offline_sms_qr: Optional direct cellular SMSTO payload
 */
export function buildQrPayloads(profile, origin) {
  const cleanOrigin = (origin || 'http://localhost:3000').replace(/\/+$/, '');
  const primaryUrl = `${cleanOrigin}/sos/${profile.id}`;
  const primaryContact = (profile.emergency_contacts || [])[0];

  const offlinePlainText = buildOfflineStructuredText(profile);
  // Put '#\n' after the URL so browsers keep the request path strictly '/sos/<uuid>'
  // even when scanners include the multi-line offline medical text below it.
  const offlinePlusOnlineText = `${primaryUrl}#\n${offlinePlainText}`;
  const offlineJson = buildOfflineStructuredJson(profile);
  const vcardLines = buildOfflineVcard(profile);

  const compactOfflineObj = {
    id: profile.id,
    n: profile.full_name,
    ...(profile.age ? { a: profile.age } : {}),
    ...(profile.blood_group ? { b: profile.blood_group } : {}),
    ...(profile.allergies?.length ? { al: profile.allergies.slice(0, 4) } : {}),
    ...(profile.chronic_conditions?.length ? { cc: profile.chronic_conditions.slice(0, 3) } : {}),
    ...(profile.medications?.length ? { m: profile.medications.slice(0, 3) } : {}),
    ...(profile.medical_notes ? { mn: profile.medical_notes.slice(0, 140) } : {}),
    ec: (profile.emergency_contacts || []).slice(0, 3).map((c) => ({
      n: c.name,
      r: c.relationship,
      p: c.phone_number
    }))
  };

  const encodedFragment = Buffer.from(JSON.stringify(compactOfflineObj), 'utf8').toString('base64url');
  const hybridUrl = `${primaryUrl}#d=${encodedFragment}`;

  const primaryPhone = primaryContact?.phone_number || '';
  const offlineSmsBody = `[SEMS SOS] ${profile.full_name} needs urgent help! Blood: ${profile.blood_group || 'Unknown'} | Allergies: ${profile.allergies?.length ? profile.allergies.slice(0, 3).join(', ') : 'None'}`;
  const offlineSmsQr = primaryPhone ? `SMSTO:${primaryPhone}:${offlineSmsBody}` : offlinePlainText;
  const allNumbers = (profile.emergency_contacts || []).map((c) => c.phone_number).filter(Boolean).join(',');

  return {
    smart_dual_text: offlinePlusOnlineText,
    offline_plain_text: offlinePlainText,
    offline_json: offlineJson,
    offline_vcard: vcardLines,
    offline_sms_qr: offlineSmsQr,
    primary_url: primaryUrl,
    hybrid_offline_url: hybridUrl,
    sms_numbers: allNumbers
  };
}

export async function generateQrDataUrl(text, options = {}) {
  return QRCode.toDataURL(text, {
    errorCorrectionLevel: options.errorCorrectionLevel || 'M',
    margin: options.margin ?? 3,
    width: options.width ?? 640,
    color: {
      dark: options.dark || '#0f172a',
      light: options.light || '#ffffff'
    }
  });
}

export async function generateQrPngBuffer(text, options = {}) {
  return QRCode.toBuffer(text, {
    errorCorrectionLevel: options.errorCorrectionLevel || 'M',
    margin: options.margin ?? 3,
    width: options.width ?? 900,
    type: 'png',
    color: {
      dark: '#0f172a',
      light: '#ffffff'
    }
  });
}

export async function generateQrSvg(text, options = {}) {
  return QRCode.toString(text, {
    type: 'svg',
    errorCorrectionLevel: options.errorCorrectionLevel || 'M',
    margin: options.margin ?? 3,
    width: options.width ?? 400
  });
}

export async function generateProfileQrBundle(profile, origin) {
  const payloads = buildQrPayloads(profile, origin);
  const [
    smartDataUrl,
    offlineDataUrl,
    jsonDataUrl,
    vcardDataUrl,
    smsDataUrl,
    primaryDataUrl,
    hybridDataUrl
  ] = await Promise.all([
    generateQrDataUrl(payloads.smart_dual_text, { width: 640, errorCorrectionLevel: 'M' }),
    generateQrDataUrl(payloads.offline_plain_text, { width: 640, errorCorrectionLevel: 'M' }),
    generateQrDataUrl(payloads.offline_json, { width: 640, errorCorrectionLevel: 'M' }),
    generateQrDataUrl(payloads.offline_vcard, { width: 640, errorCorrectionLevel: 'M' }),
    generateQrDataUrl(payloads.offline_sms_qr, { width: 640, errorCorrectionLevel: 'M' }),
    generateQrDataUrl(payloads.primary_url, { width: 640, errorCorrectionLevel: 'H' }),
    generateQrDataUrl(payloads.hybrid_offline_url, { width: 640, errorCorrectionLevel: 'M' })
  ]);

  return {
    profile_id: profile.id,
    resolved_origin: origin,
    error_correction: 'M (Offline/Dual) / H (URL)',
    payloads,
    qr_images: {
      smart_data_url: smartDataUrl,
      offline_data_url: offlineDataUrl,
      json_data_url: jsonDataUrl,
      vcard_data_url: vcardDataUrl,
      sms_data_url: smsDataUrl,
      primary_data_url: primaryDataUrl,
      hybrid_data_url: hybridDataUrl
    }
  };
}
