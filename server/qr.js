import QRCode from 'qrcode';

/**
 * Privacy-preserving structured plain text containing ONLY minimal non-sensitive emergency info:
 * Name, Age, Blood Group, and Top 2 Emergency Contacts.
 * Strictly omits allergies, conditions, medications, medical notes, and files.
 */
export function buildOfflineStructuredText(profile) {
  const topContacts = (profile.emergency_contacts || []).slice(0, 2);
  const c1 = topContacts[0];
  const c2 = topContacts[1];

  const c1Name = c1 ? `${c1.name}${c1.relationship ? ` (${c1.relationship})` : ''}` : 'Not set';
  const c1Phone = c1?.phone_number || 'Not set';

  const lines = [
    'SEMS EMERGENCY ID',
    `Patient Name: ${profile.full_name || 'Unknown'}`,
    `Age: ${profile.age ? profile.age : 'Not specified'}`,
    `Blood Group: ${profile.blood_group || 'Unknown'}`,
    `Emergency Contact 1: ${c1Name}`,
    `Emergency Phone 1: ${c1Phone}`
  ];

  if (c2) {
    lines.push(`Emergency Contact 2: ${c2.name}${c2.relationship ? ` (${c2.relationship})` : ''}`);
    lines.push(`Emergency Phone 2: ${c2.phone_number || 'Not set'}`);
  }

  lines.push('Medical Records: Hospital ID Required');
  return lines.join('\n');
}

/**
 * Privacy-preserving structured JSON containing ONLY minimal emergency fields & top 2 contacts.
 */
export function buildOfflineStructuredJson(profile) {
  const topContacts = (profile.emergency_contacts || []).slice(0, 2);
  const primaryContact = topContacts[0];
  return JSON.stringify({
    type: 'SEMS_EMERGENCY_MINIMAL_ID',
    patient_name: profile.full_name || 'Unknown',
    age: profile.age || null,
    blood_group: profile.blood_group || 'Unknown',
    emergency_contact_name: primaryContact?.name || 'Not set',
    emergency_contact_number: primaryContact?.phone_number || 'Not set',
    emergency_contacts: topContacts.map((c) => ({
      name: c.name,
      relationship: c.relationship,
      phone_number: c.phone_number
    }))
  });
}

/**
 * Privacy-preserving vCard 3.0 offline contact card (no medical history) for native dialer import.
 */
export function buildOfflineVcard(profile) {
  const topContacts = (profile.emergency_contacts || []).slice(0, 2);
  const primaryContact = topContacts[0];
  const secondaryContact = topContacts[1];
  const contactSummary = topContacts
    .map((c, idx) => `#${idx + 1} ${c.name} (${c.relationship || 'ICE'}): ${c.phone_number}`)
    .join(' | ') || 'Not set';

  return [
    'BEGIN:VCARD',
    'VERSION:3.0',
    `FN:ICE - ${profile.full_name || 'Patient'} (${profile.blood_group || 'N/A'})`,
    primaryContact?.phone_number ? `TEL;TYPE=CELL:${primaryContact.phone_number}` : '',
    secondaryContact?.phone_number ? `TEL;TYPE=HOME:${secondaryContact.phone_number}` : '',
    `NOTE:Age: ${profile.age || 'N/A'} | Blood: ${profile.blood_group || 'Unknown'} | ICE: ${contactSummary} | Full records require Hospital ID`,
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
    ...(profile.gender ? { g: profile.gender } : {}),
    ...(profile.blood_group ? { b: profile.blood_group } : {}),
    as: profile.auto_sos_on_scan === false ? 0 : 1,
    ec: (profile.emergency_contacts || []).slice(0, 2).map((c) => ({
      n: c.name,
      r: c.relationship,
      p: c.phone_number
    }))
  };

  const encodedFragment = Buffer.from(JSON.stringify(compactOfflineObj), 'utf8').toString('base64url');
  const hybridUrl = `${primaryUrl}#d=${encodedFragment}`;

  const primaryPhone = primaryContact?.phone_number || '';
  const offlineSmsBody = `[SEMS SOS] ${profile.full_name} needs urgent help! Blood: ${profile.blood_group || 'Unknown'}`;
  const offlineSmsQr = primaryPhone ? `SMSTO:${primaryPhone}:${offlineSmsBody}` : offlinePlainText;
  const allNumbers = (profile.emergency_contacts || []).slice(0, 2).map((c) => c.phone_number).filter(Boolean).join(',');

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
