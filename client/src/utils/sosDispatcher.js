import { queueOfflineSos, getQueuedOfflineSos, removeQueuedOfflineSos } from './offlineDb.js';

function getPositionOnce(options, timeoutMs) {
  return new Promise((resolve) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        resolve({ latitude: null, longitude: null, accuracy: null, status: 'timeout' });
      }
    }, timeoutMs);

    navigator.geolocation.getCurrentPosition(
      (pos) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve({
          latitude: pos.coords.latitude,
          longitude: pos.coords.longitude,
          accuracy: pos.coords.accuracy,
          status: 'ok'
        });
      },
      (err) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve({
          latitude: null,
          longitude: null,
          accuracy: null,
          status: err.code === 1 ? 'denied' : 'unavailable'
        });
      },
      options
    );
  });
}

const LAST_LOC_KEY = 'sems_last_known_location';

export function saveLastKnownLocation(loc) {
  if (!loc || typeof loc.latitude !== 'number' || typeof loc.longitude !== 'number') return;
  // Never store coarse ISP/IP locations (>= 1000m) as exact GPS
  if (typeof loc.accuracy === 'number' && loc.accuracy >= 1000) return;
  try {
    localStorage.setItem(
      LAST_LOC_KEY,
      JSON.stringify({
        latitude: loc.latitude,
        longitude: loc.longitude,
        accuracy: loc.accuracy ?? null,
        saved_at: new Date().toISOString()
      })
    );
  } catch {
    // ignore
  }
}

export function getLastKnownLocation() {
  try {
    const raw = localStorage.getItem(LAST_LOC_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (typeof parsed.accuracy === 'number' && parsed.accuracy >= 1000) {
      localStorage.removeItem(LAST_LOC_KEY);
      return null;
    }
    if (typeof parsed.latitude === 'number' && typeof parsed.longitude === 'number') {
      return { ...parsed, status: 'cached_last_known' };
    }
  } catch {
    // ignore
  }
  return null;
}

export async function captureCurrentPosition(timeoutMs = 5000) {
  if (typeof window !== 'undefined' && window.isSecureContext === false) {
    return { latitude: null, longitude: null, accuracy: null, status: 'insecure_http' };
  }
  if (typeof navigator === 'undefined' || !navigator.geolocation) {
    return { latitude: null, longitude: null, accuracy: null, status: 'unsupported' };
  }

  // Try exact high-accuracy GPS first
  const gpsPos = await getPositionOnce(
    { enableHighAccuracy: true, timeout: timeoutMs, maximumAge: 60000 },
    timeoutMs + 300
  );
  if (gpsPos.status === 'ok') {
    saveLastKnownLocation(gpsPos);
    return gpsPos;
  }
  if (gpsPos.status === 'denied') {
    return gpsPos;
  }

  // Fallback to Wi-Fi/network-assisted browser geolocation (still exact device location, not ISP city center)
  const networkPos = await getPositionOnce(
    { enableHighAccuracy: false, timeout: timeoutMs, maximumAge: 120000 },
    timeoutMs + 300
  );
  if (networkPos.status === 'ok') {
    saveLastKnownLocation(networkPos);
  }
  return networkPos;
}

export function buildClientSosMessage({ profile, latitude, longitude, accuracy, mode, scannerRole, timestamp }) {
  const timeStr = new Date(timestamp || Date.now()).toLocaleString([], {
    dateStyle: 'short',
    timeStyle: 'short'
  });
  const hasCoords = typeof latitude === 'number' && typeof longitude === 'number';
  const mapUrl = hasCoords ? `https://maps.google.com/?q=${latitude.toFixed(6)},${longitude.toFixed(6)}` : null;
  const coordsLine = hasCoords
    ? `GPS: ${latitude.toFixed(6)}, ${longitude.toFixed(6)}${accuracy ? ` (±${Math.round(accuracy)}m)` : ''}\nMap: ${mapUrl}`
    : 'GPS: Location permission denied or signal unavailable';

  const agePart = profile.age ? ` | Age: ${profile.age}` : '';
  const roleLabel = scannerRole === 'hospital' ? 'Hospital Scan' : 'Bystander Scan';

  return [
    `[SEMS EMERGENCY SOS] ${profile.full_name} needs urgent medical help!`,
    `Blood: ${profile.blood_group || 'Unknown'}${agePart}`,
    coordsLine,
    `Mode: ${mode === 'offline_sms_fallback' ? 'Offline Cellular SMS' : 'QR Scan SOS'} (${roleLabel}) @ ${timeStr}`
  ].join('\n');
}

export function buildSmsUri(contacts, messageBody) {
  const numbers = (contacts || [])
    .map((c) => String(c.phone_number || '').trim())
    .filter(Boolean);
  if (numbers.length === 0) return null;
  const isApple = typeof navigator !== 'undefined' && /iPad|iPhone|iPod/.test(navigator.userAgent);
  const sep = isApple ? '&' : '?';
  // iOS supports comma-separated recipients in sms:/open?addresses=... or single primary; comma-joined works across Android/iOS
  return `sms:${numbers.join(',')}${sep}body=${encodeURIComponent(messageBody)}`;
}

export function attemptSmsIntentLaunch(smsUri) {
  if (!smsUri || typeof document === 'undefined') return false;
  try {
    const anchor = document.createElement('a');
    anchor.href = smsUri;
    anchor.style.display = 'none';
    document.body.appendChild(anchor);
    anchor.click();
    document.body.removeChild(anchor);
    return true;
  } catch {
    return false;
  }
}

function generateId() {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) return crypto.randomUUID();
  return `sos-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
}

/**
 * Hybrid Online + Offline SOS Dispatcher.
 * Immediately captures GPS, dispatches online API SMS when connected,
 * and falls back to offline cellular SMS URI + IndexedDB outbox when offline.
 */
export async function triggerSosAlert({
  profile,
  forceOffline = false,
  triggeredBy = 'scan_auto',
  scannerRole = 'bystander',
  autoLaunchNativeSms = true,
  prefetchedPosition = null
}) {
  let pos = prefetchedPosition || (await captureCurrentPosition(4500));
  const timestamp = new Date().toISOString();
  const alertId = generateId();
  const isOffline = forceOffline || (typeof navigator !== 'undefined' && !navigator.onLine);

  // Only fall back to genuinely cached exact device GPS if live GPS is unavailable
  if (pos.latitude === null || pos.longitude === null) {
    const cached = getLastKnownLocation();
    if (cached) pos = cached;
  }

  const contacts = (profile.emergency_contacts || []).slice(0, 2);
  const mapsUrl =
    pos.latitude !== null && pos.longitude !== null
      ? `https://maps.google.com/?q=${pos.latitude},${pos.longitude}`
      : null;

  if (!isOffline) {
    try {
      const resp = await fetch(`/api/sos/${profile.id}/trigger`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          alert_id: alertId,
          latitude: pos.latitude,
          longitude: pos.longitude,
          accuracy: pos.accuracy,
          mode: pos.latitude !== null ? 'online_api' : 'location_unavailable',
          triggered_by: triggeredBy,
          scanner_role: scannerRole,
          triggered_at: timestamp
        })
      });

      if (resp.ok) {
        const data = await resp.json();
        const alertObj = { ...data.alert };
        if (typeof alertObj.latitude === 'number' && typeof alertObj.longitude === 'number') {
          saveLastKnownLocation({
            latitude: alertObj.latitude,
            longitude: alertObj.longitude,
            accuracy: alertObj.accuracy
          });
        }
        const smsUri = data.sms_uri || buildSmsUri(contacts, alertObj.message_body);
        const telUri = data.tel_uri || (contacts[0]?.phone_number ? `tel:${contacts[0].phone_number}` : null);

        // If cloud SMS failed (e.g. India DLT/trial restrictions), hand off to device's native SMS app
        // and confirm device handoff so SOS log records sent_via_device instead of failed.
        if (
          (alertObj.sms_status === 'failed' || alertObj.sms_status === 'partial') &&
          autoLaunchNativeSms &&
          smsUri
        ) {
          const launched = attemptSmsIntentLaunch(smsUri);
          if (launched) {
            try {
              const fbResp = await fetch(`/api/sos/${profile.id}/alert/${alertObj.alert_id}/device-fallback`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ action: 'device_sms_launched' })
              });
              if (fbResp.ok) {
                alertObj.sms_status = 'sent_via_device';
                alertObj.sms_recipients = (alertObj.sms_recipients || []).map((r) => ({
                  ...r,
                  delivered: true,
                  provider: r.delivered ? r.provider : 'device_cellular_sms',
                  error: null
                }));
              }
            } catch {
              // ignore network errors during device fallback confirmation
            }
          }
        }

        if (alertObj.call_status !== 'initiated' && telUri) {
          alertObj.call_status = 'awaiting_permission';
        }

        return {
          ...alertObj,
          maps_url: data.maps_url || mapsUrl,
          sms_uri: smsUri,
          tel_uri: telUri,
          location_status: pos.status,
          offline_queued: false
        };
      }
    } catch {
      // Network failed despite navigator.onLine -> seamlessly fall through to offline mode
    }
  }

  // OFFLINE / LOW-CONNECTIVITY FALLBACK MODE
  const mode = 'offline_sms_fallback';
  const messageBody = buildClientSosMessage({
    profile,
    latitude: pos.latitude,
    longitude: pos.longitude,
    accuracy: pos.accuracy,
    mode,
    scannerRole,
    timestamp
  });

  const smsUri = buildSmsUri(contacts, messageBody);
  const primaryPhone = contacts[0]?.phone_number || null;
  const telUri = primaryPhone ? `tel:${primaryPhone}` : null;
  const offlineAlert = {
    alert_id: alertId,
    user_id: profile.id,
    latitude: pos.latitude,
    longitude: pos.longitude,
    accuracy: pos.accuracy,
    mode,
    sms_status: smsUri ? 'offline_sms_ready' : 'no_contacts',
    sms_recipients: contacts.map((c) => ({
      name: c.name,
      relationship: c.relationship,
      phone_number: c.phone_number,
      delivered: false,
      provider: 'cellular_sms_intent'
    })),
    call_status: telUri ? 'offline_call_ready' : 'no_contacts',
    call_target: contacts[0] || null,
    message_body: messageBody,
    triggered_by: triggeredBy,
    triggered_at: timestamp,
    maps_url: mapsUrl,
    sms_uri: smsUri,
    tel_uri: telUri,
    location_status: pos.status,
    offline_queued: true
  };

  await queueOfflineSos(offlineAlert);

  if (autoLaunchNativeSms && smsUri) {
    attemptSmsIntentLaunch(smsUri);
  } else if (autoLaunchNativeSms && telUri) {
    attemptSmsIntentLaunch(telUri);
  }

  return offlineAlert;
}

export async function syncPendingOfflineSos() {
  if (typeof navigator !== 'undefined' && !navigator.onLine) return 0;
  const pending = await getQueuedOfflineSos();
  let syncedCount = 0;

  for (const item of pending) {
    try {
      const resp = await fetch(`/api/sos/${item.user_id}/trigger`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          alert_id: item.alert_id,
          latitude: item.latitude,
          longitude: item.longitude,
          accuracy: item.accuracy,
          mode: item.mode,
          triggered_by: `${item.triggered_by}_synced`,
          triggered_at: item.triggered_at
        })
      });
      if (resp.ok) {
        await removeQueuedOfflineSos(item.alert_id);
        syncedCount += 1;
      }
    } catch {
      // keep queued until next online event
    }
  }
  return syncedCount;
}
