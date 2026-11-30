const DB_NAME = 'sems_offline_db';
const DB_VERSION = 1;
const PROFILE_STORE = 'profiles';
const OUTBOX_STORE = 'sos_outbox';

function openDb() {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB unavailable'));
      return;
    }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(PROFILE_STORE)) {
        db.createObjectStore(PROFILE_STORE, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(OUTBOX_STORE)) {
        db.createObjectStore(OUTBOX_STORE, { keyPath: 'alert_id' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function cacheEmergencyProfile(profile) {
  if (!profile?.id) return;
  try {
    localStorage.setItem(`emrs_profile_${profile.id}`, JSON.stringify(profile));
  } catch {
    // ignore storage quota errors
  }
  try {
    const db = await openDb();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(PROFILE_STORE, 'readwrite');
      tx.objectStore(PROFILE_STORE).put({ ...profile, cached_at: new Date().toISOString() });
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    // fallback already saved to localStorage
  }
}

export async function getCachedEmergencyProfile(id) {
  if (!id) return null;
  try {
    const db = await openDb();
    const record = await new Promise((resolve, reject) => {
      const tx = db.transaction(PROFILE_STORE, 'readonly');
      const req = tx.objectStore(PROFILE_STORE).get(id);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => reject(req.error);
    });
    if (record) return record;
  } catch {
    // fallback to localStorage
  }
  try {
    const raw = localStorage.getItem(`emrs_profile_${id}`);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

/**
 * Decodes compact offline payload embedded in QR URL hash (#d=...)
 * so even a first-time offline PWA load displays critical life-saving data.
 */
export function decodeHashProfile(hashString) {
  if (!hashString) return null;
  const match = hashString.match(/#d=([A-Za-z0-9\-_]+)/);
  if (!match) return null;
  try {
    const b64 = match[1].replace(/-/g, '+').replace(/_/g, '/');
    const pad = b64.length % 4 ? '='.repeat(4 - (b64.length % 4)) : '';
    const binary = atob(b64 + pad);
    const bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0));
    const jsonStr = new TextDecoder().decode(bytes);
    const compact = JSON.parse(jsonStr);
    return {
      id: compact.id,
      full_name: compact.n || 'Emergency Patient',
      age: compact.a || 0,
      gender: compact.g || '',
      photo_url: '',
      blood_group: compact.b || '',
      allergies: Array.isArray(compact.al) ? compact.al : [],
      chronic_conditions: Array.isArray(compact.cc) ? compact.cc : [],
      medications: Array.isArray(compact.m) ? compact.m : [],
      medical_notes: compact.mn || '',
      auto_sos_on_scan: compact.as !== 0,
      emergency_contacts: Array.isArray(compact.ec)
        ? compact.ec.map((c, idx) => ({
            contact_id: c.i || `offline-${idx}`,
            name: c.n,
            relationship: c.r || 'Emergency Contact',
            phone_number: c.p,
            priority_order: c.o || idx + 1
          }))
        : [],
      source: 'qr_embedded_offline'
    };
  } catch {
    return null;
  }
}

export async function queueOfflineSos(alertRecord) {
  try {
    const db = await openDb();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(OUTBOX_STORE, 'readwrite');
      tx.objectStore(OUTBOX_STORE).put(alertRecord);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    const key = 'emrs_sos_outbox';
    const current = JSON.parse(localStorage.getItem(key) || '[]');
    current.push(alertRecord);
    localStorage.setItem(key, JSON.stringify(current));
  }
}

export async function getQueuedOfflineSos() {
  try {
    const db = await openDb();
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(OUTBOX_STORE, 'readonly');
      const req = tx.objectStore(OUTBOX_STORE).getAll();
      req.onsuccess = () => resolve(req.result || []);
      req.onerror = () => reject(req.error);
    });
  } catch {
    return JSON.parse(localStorage.getItem('emrs_sos_outbox') || '[]');
  }
}

export async function removeQueuedOfflineSos(alertId) {
  try {
    const db = await openDb();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(OUTBOX_STORE, 'readwrite');
      tx.objectStore(OUTBOX_STORE).delete(alertId);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    const key = 'emrs_sos_outbox';
    const current = JSON.parse(localStorage.getItem(key) || '[]').filter((a) => a.alert_id !== alertId);
    localStorage.setItem(key, JSON.stringify(current));
  }
}
