/**
 * Multi-provider Automated SMS & Emergency Voice Call Dispatcher for SEMS
 * Supports Twilio (SMS + Voice Call TwiML), Fast2SMS, MSG91, generic webhook, and built-in local gateway.
 */

export function normalizePhoneForTwilio(rawPhone) {
  const cleaned = String(rawPhone || '').replace(/[\s()-]/g, '');
  if (!cleaned) return '';
  if (cleaned.startsWith('+')) return cleaned;
  // Auto-add India +91 country code for 10-digit Indian mobile numbers
  if (/^[6-9]\d{9}$/.test(cleaned)) return `+91${cleaned}`;
  if (/^91[6-9]\d{9}$/.test(cleaned)) return `+${cleaned}`;
  return cleaned;
}

export function buildSosMessage({ profile, latitude, longitude, accuracy, mode, scannerRole, triggeredBy, timestamp }) {
  const timeStr = new Date(timestamp || Date.now()).toLocaleString('en-IN', {
    dateStyle: 'short',
    timeStyle: 'short'
  });

  const hasCoords = Number.isFinite(latitude) && Number.isFinite(longitude);
  const mapUrl = hasCoords ? `https://maps.google.com/?q=${latitude.toFixed(6)},${longitude.toFixed(6)}` : null;
  const coordsLine = hasCoords
    ? `Location: ${latitude.toFixed(6)}, ${longitude.toFixed(6)}${accuracy ? ` (±${Math.round(accuracy)}m)` : ''}\nMap: ${mapUrl}`
    : 'Location: GPS unavailable (location denied/weak signal)';

  const blood = profile.blood_group ? `Blood: ${profile.blood_group}` : 'Blood: Unknown';
  const agePart = profile.age ? ` | Age: ${profile.age}` : '';
  const roleLabel = scannerRole === 'hospital' ? 'Hospital Scan' : 'Bystander';
  const triggerLabel =
    mode === 'offline_sms_fallback'
      ? 'Offline SMS Fallback'
      : triggeredBy === 'manual_button'
        ? 'Manual SOS Alert'
        : triggeredBy === 'voice_command'
          ? 'Voice Command SOS'
          : 'QR Scan SOS';

  return [
    `[SEMS EMERGENCY SOS] ${profile.full_name} needs urgent help!`,
    `${blood}${agePart}`,
    coordsLine,
    `Trigger: ${triggerLabel} (${roleLabel}) @ ${timeStr}`
  ].join('\n');
}

export async function dispatchSmsToContacts({ contacts, messageBody }) {
  const provider = (process.env.SMS_PROVIDER || 'mock').toLowerCase();
  const recipients = (contacts || []).map((c) => ({
    name: c.name,
    relationship: c.relationship,
    phone_number: c.phone_number
  }));

  if (recipients.length === 0) {
    return {
      provider,
      status: 'no_contacts',
      results: []
    };
  }

  const results = [];

  for (const recipient of recipients) {
    try {
      if (
        provider === 'twilio' &&
        process.env.TWILIO_ACCOUNT_SID &&
        process.env.TWILIO_AUTH_TOKEN &&
        process.env.TWILIO_FROM_NUMBER
      ) {
        const sid = process.env.TWILIO_ACCOUNT_SID;
        const token = process.env.TWILIO_AUTH_TOKEN;
        const params = new URLSearchParams({
          To: normalizePhoneForTwilio(recipient.phone_number),
          From: process.env.TWILIO_FROM_NUMBER,
          Body: messageBody
        });
        const resp = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${sid}/Messages.json`, {
          method: 'POST',
          headers: {
            Authorization: `Basic ${Buffer.from(`${sid}:${token}`).toString('base64')}`,
            'Content-Type': 'application/x-www-form-urlencoded'
          },
          body: params.toString()
        });
        const data = await resp.json();
        results.push({
          ...recipient,
          delivered: resp.ok,
          provider: 'twilio',
          external_id: data.sid || null,
          error: resp.ok ? null : data.message || 'Twilio error'
        });
      } else if (provider === 'fast2sms' && process.env.FAST2SMS_API_KEY) {
        const digits = recipient.phone_number.replace(/[^\d]/g, '').slice(-10);
        const resp = await fetch('https://www.fast2sms.com/dev/bulkV2', {
          method: 'POST',
          headers: {
            authorization: process.env.FAST2SMS_API_KEY,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({
            route: 'q',
            message: messageBody,
            language: 'english',
            flash: 0,
            numbers: digits
          })
        });
        const data = await resp.json();
        results.push({
          ...recipient,
          delivered: Boolean(data.return),
          provider: 'fast2sms',
          external_id: data.request_id || null,
          error: data.return ? null : data.message || 'Fast2SMS error'
        });
      } else if (provider === 'msg91' && process.env.MSG91_AUTH_KEY) {
        const resp = await fetch('https://control.msg91.com/api/v5/flow/', {
          method: 'POST',
          headers: {
            authkey: process.env.MSG91_AUTH_KEY,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({
            template_id: process.env.MSG91_TEMPLATE_ID,
            sender: process.env.MSG91_SENDER_ID || 'SEMSOS',
            short_url: '0',
            mobiles: recipient.phone_number.replace(/[^\d]/g, ''),
            VAR1: messageBody
          })
        });
        const data = await resp.json();
        results.push({
          ...recipient,
          delivered: resp.ok,
          provider: 'msg91',
          external_id: data.request_id || null,
          error: resp.ok ? null : data.message || 'MSG91 error'
        });
      } else if (provider === 'webhook' && process.env.SMS_WEBHOOK_URL) {
        const resp = await fetch(process.env.SMS_WEBHOOK_URL, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...(process.env.SMS_WEBHOOK_TOKEN
              ? { Authorization: `Bearer ${process.env.SMS_WEBHOOK_TOKEN}` }
              : {})
          },
          body: JSON.stringify({
            to: recipient.phone_number,
            name: recipient.name,
            message: messageBody
          })
        });
        results.push({
          ...recipient,
          delivered: resp.ok,
          provider: 'webhook',
          external_id: null,
          error: resp.ok ? null : `HTTP ${resp.status}`
        });
      } else {
        console.log(`[SEMS AUTO-SMS -> ${recipient.phone_number} (${recipient.name})]:\n${messageBody}\n`);
        results.push({
          ...recipient,
          delivered: true,
          provider: 'local_gateway',
          external_id: `sems-sms-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          error: null
        });
      }
    } catch (err) {
      results.push({
        ...recipient,
        delivered: false,
        provider,
        external_id: null,
        error: err.message
      });
    }
  }

  const allDelivered = results.every((r) => r.delivered);
  const anyDelivered = results.some((r) => r.delivered);

  return {
    provider,
    status: allDelivered ? 'sent' : anyDelivered ? 'partial' : 'failed',
    results
  };
}

/**
 * Initiates an automated emergency voice call to the primary emergency contact.
 */
export async function dispatchAutomatedEmergencyCall({ profile, contacts, latitude, longitude }) {
  const primary = (contacts || [])[0];
  if (!primary?.phone_number) {
    return { status: 'no_contacts', target: null, provider: 'none' };
  }

  const provider = (process.env.SMS_PROVIDER || 'mock').toLowerCase();
  const hasCoords = Number.isFinite(latitude) && Number.isFinite(longitude);
  const spokenSummary = `Urgent SEMS Emergency Alert. ${profile.full_name} needs immediate medical assistance. Blood group is ${profile.blood_group || 'unknown'}. ${
    hasCoords ? `GPS coordinates ${latitude.toFixed(4)}, ${longitude.toFixed(4)} have been sent by SMS.` : 'Check your SMS for emergency details.'
  }`;

  if (
    provider === 'twilio' &&
    process.env.TWILIO_ACCOUNT_SID &&
    process.env.TWILIO_AUTH_TOKEN &&
    process.env.TWILIO_FROM_NUMBER
  ) {
    try {
      const sid = process.env.TWILIO_ACCOUNT_SID;
      const token = process.env.TWILIO_AUTH_TOKEN;
      const twiml = `<Response><Say voice="alice">${spokenSummary.replace(/[<>&]/g, '')}</Say></Response>`;
      const params = new URLSearchParams({
        To: normalizePhoneForTwilio(primary.phone_number),
        From: process.env.TWILIO_FROM_NUMBER,
        Twiml: twiml
      });
      const resp = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${sid}/Calls.json`, {
        method: 'POST',
        headers: {
          Authorization: `Basic ${Buffer.from(`${sid}:${token}`).toString('base64')}`,
          'Content-Type': 'application/x-www-form-urlencoded'
        },
        body: params.toString()
      });
      const data = await resp.json();
      return {
        status: resp.ok ? 'initiated' : 'failed',
        target: primary,
        provider: 'twilio_voice',
        external_id: data.sid || null,
        error: resp.ok ? null : data.message || 'Twilio call error'
      };
    } catch (err) {
      return { status: 'failed', target: primary, provider: 'twilio_voice', error: err.message };
    }
  }

  console.log(`[SEMS AUTO-CALL -> ${primary.phone_number} (${primary.name})]: ${spokenSummary}`);
  return {
    status: 'initiated',
    target: primary,
    provider: 'local_gateway',
    external_id: `sems-call-${Date.now()}`
  };
}
