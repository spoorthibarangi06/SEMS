import React, { useEffect, useRef, useState } from 'react';
import {
  PhoneCall,
  MessageSquare,
  ShieldAlert,
  Volume2,
  VolumeX,
  Mic,
  MicOff,
  MapPin,
  Wifi,
  WifiOff,
  AlertTriangle,
  Pill,
  FileText,
  CheckCircle2,
  RefreshCw,
  ExternalLink,
  Building2,
  Lock,
  Download,
  ShieldCheck
} from 'lucide-react';
import {
  cacheEmergencyProfile,
  decodeHashProfile,
  getCachedEmergencyProfile
} from '../utils/offlineDb.js';
import {
  triggerSosAlert,
  syncPendingOfflineSos,
  buildClientSosMessage,
  buildSmsUri,
  captureCurrentPosition,
  getLastKnownLocation
} from '../utils/sosDispatcher.js';
import {
  buildMedicalSpeechScript,
  createVoiceCommandListener,
  isSttSupported,
  isTtsSupported,
  speakText,
  stopSpeaking
} from '../utils/voiceAssistant.js';
import { openProtectedMedicalFile, formatBytes } from '../utils/fileHelper.js';

export default function EmergencyViewPage({
  profileId,
  navigate,
  hospitalToken = '',
  hospitalSession = null,
  onHospitalAuthSuccess
}) {
  const [profile, setProfile] = useState(null);
  const [dataSource, setDataSource] = useState('loading'); // 'live' | 'cached' | 'embedded' | 'error'
  const [error, setError] = useState('');

  const [isOnline, setIsOnline] = useState(typeof navigator !== 'undefined' ? navigator.onLine : true);
  const [simulateOffline, setSimulateOffline] = useState(false);

  const [scanLocation, setScanLocation] = useState({
    latitude: null,
    longitude: null,
    accuracy: null,
    status: 'capturing'
  });

  const [sosState, setSosState] = useState('idle'); // 'idle' | 'sending' | 'sent' | 'error'
  const [lastAlert, setLastAlert] = useState(null);
  const [callPermissionPending, setCallPermissionPending] = useState(false);
  const [syncedNotice, setSyncedNotice] = useState('');

  const [speaking, setSpeaking] = useState(false);
  const [listening, setListening] = useState(false);
  const [voiceFeedback, setVoiceFeedback] = useState('');

  // Hospital Unlock state
  const [unlockHospitalId, setUnlockHospitalId] = useState(hospitalSession?.hospital_id || '');
  const [unlockPassword, setUnlockPassword] = useState('');
  const [unlockLoading, setUnlockLoading] = useState(false);
  const [unlockError, setUnlockError] = useState('');
  const [hospitalUnlocked, setHospitalUnlocked] = useState(null);

  const recognitionRef = useRef(null);

  const effectiveOffline = !isOnline || simulateOffline;
  const activeHospitalToken = hospitalUnlocked?.hospital_token || hospitalToken;
  const topTwoContacts = (profile?.emergency_contacts || []).slice(0, 2);

  // Listen to browser online/offline transitions and sync queued offline SOS alerts
  useEffect(() => {
    const onOnline = async () => {
      setIsOnline(true);
      const count = await syncPendingOfflineSos();
      if (count > 0) {
        setSyncedNotice(`Back online: synced ${count} queued offline SOS alert(s) to server.`);
      }
    };
    const onOffline = () => setIsOnline(false);

    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
      stopSpeaking();
      recognitionRef.current?.abort();
    };
  }, []);

  // Load emergency profile (Network -> IndexedDB/Cache -> QR #d= hash)
  useEffect(() => {
    let cancelled = false;

    async function loadProfile() {
      setError('');
      setProfile(null);
      setLastAlert(null);

      // 1) Try embedded QR hash first for instant zero-latency render while network fetches
      const hashProfile = decodeHashProfile(window.location.hash);
      if (hashProfile && !cancelled) {
        setProfile(hashProfile);
        setDataSource('embedded');
        cacheEmergencyProfile(hashProfile);
      }

      // 2) Try live backend if online and not simulating offline
      if (navigator.onLine && !simulateOffline && !profileId.startsWith('offline-')) {
        try {
          const resp = await fetch(`/api/sos/${profileId}`);
          if (resp.ok) {
            const data = await resp.json();
            if (!cancelled && data.profile) {
              setProfile(data.profile);
              setDataSource('live');
              await cacheEmergencyProfile(data.profile);
              await syncPendingOfflineSos();
              return;
            }
          } else if (resp.status === 404 && !hashProfile) {
            throw new Error('Emergency profile not found for this QR code.');
          }
        } catch (err) {
          if (!hashProfile) {
            // Fall through to IndexedDB cache
            const cached = await getCachedEmergencyProfile(profileId);
            if (!cancelled && cached) {
              setProfile(cached);
              setDataSource('cached');
              return;
            }
            if (!cancelled) {
              setError(err.message || 'Unable to load emergency profile offline.');
              setDataSource('error');
            }
            return;
          }
        }
      }

      // 3) Offline fallback: IndexedDB / localStorage cache
      const cached = await getCachedEmergencyProfile(profileId);
      if (!cancelled && cached) {
        setProfile(cached);
        setDataSource('cached');
        return;
      }

      if (!cancelled && !hashProfile) {
        setError('Offline and no cached profile found on this device. Scan a Hybrid or Offline Plain-Text QR.');
        setDataSource('error');
      }
    }

    loadProfile();
    return () => {
      cancelled = true;
    };
  }, [profileId]);

  // Capture live GPS on every emergency page load (SOS itself is triggered manually by click or voice)
  useEffect(() => {
    let active = true;
    captureCurrentPosition(4500).then((pos) => {
      if (active) setScanLocation(pos);
    });
    return () => {
      active = false;
    };
  }, [profileId]);

  async function runSosDispatch(triggeredBy = 'manual_button', autoLaunchNativeSms = true) {
    if (!profile) return;
    setSosState('sending');
    const scannerRole = hospitalSession ? 'hospital' : 'bystander';
    try {
      const result = await triggerSosAlert({
        profile,
        forceOffline: effectiveOffline,
        triggeredBy,
        scannerRole,
        autoLaunchNativeSms
      });
      setLastAlert(result);
      setCallPermissionPending(Boolean(result.tel_uri && result.call_status !== 'initiated'));
      if (result.latitude !== null && result.longitude !== null) {
        setScanLocation({
          latitude: result.latitude,
          longitude: result.longitude,
          accuracy: result.accuracy,
          status: result.location_status || 'ok'
        });
      }
      setSosState('sent');

      // If GPS prompt took longer than 4.5s (e.g. user tapping "Allow"), keep listening up to 15s and auto-send live location once locked
      if (
        result.latitude === null &&
        result.location_status !== 'insecure_http' &&
        result.location_status !== 'denied' &&
        result.location_status !== 'unsupported'
      ) {
        const delayedPos = await captureCurrentPosition(15000);
        if (delayedPos.latitude !== null && delayedPos.longitude !== null) {
          setScanLocation(delayedPos);
          const updatedResult = await triggerSosAlert({
            profile,
            forceOffline: effectiveOffline,
            triggeredBy: `${triggeredBy}_gps_locked`,
            scannerRole,
            autoLaunchNativeSms: false,
            prefetchedPosition: delayedPos
          });
          setLastAlert(updatedResult);
        }
      }
    } catch {
      setSosState('error');
    }
  }

  async function handleAllowEmergencyCall() {
    if (!lastAlert?.tel_uri) return;
    setCallPermissionPending(false);
    setLastAlert((prev) => (prev ? { ...prev, call_status: 'initiated_via_device' } : prev));
    if (lastAlert.alert_id && navigator.onLine && !effectiveOffline) {
      fetch(`/api/sos/${profileId}/alert/${lastAlert.alert_id}/device-fallback`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'call_permission_granted' })
      }).catch(() => {});
    }
    window.location.href = lastAlert.tel_uri;
  }

  function handleDeclineEmergencyCall() {
    setCallPermissionPending(false);
    setLastAlert((prev) => (prev ? { ...prev, call_status: 'declined_by_user' } : prev));
  }

  function handlePhoneSmsClick() {
    if (
      lastAlert?.alert_id &&
      lastAlert.sms_status !== 'sent' &&
      lastAlert.sms_status !== 'sent_via_device' &&
      navigator.onLine &&
      !effectiveOffline
    ) {
      fetch(`/api/sos/${profileId}/alert/${lastAlert.alert_id}/device-fallback`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'device_sms_launched' })
      })
        .then((r) => {
          if (r.ok) {
            setLastAlert((prev) =>
              prev
                ? {
                    ...prev,
                    sms_status: 'sent_via_device',
                    sms_recipients: (prev.sms_recipients || []).map((rec) => ({
                      ...rec,
                      delivered: true,
                      provider: rec.delivered ? rec.provider : 'device_cellular_sms'
                    }))
                  }
                : prev
            );
          }
        })
        .catch(() => {});
    }
  }

  async function handleHospitalUnlock(e, useActiveSession = false) {
    if (e) e.preventDefault();
    setUnlockError('');
    setUnlockLoading(true);
    try {
      let latestPos = scanLocation;
      if (latestPos.latitude === null || latestPos.longitude === null) {
        latestPos = await captureCurrentPosition(3500);
        setScanLocation(latestPos);
      }
      const headers = { 'Content-Type': 'application/json' };
      if (useActiveSession && hospitalToken) {
        headers.Authorization = `Bearer ${hospitalToken}`;
      }
      const resp = await fetch(`/api/hospital/patient/${profileId}/unlock`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          ...(useActiveSession && hospitalToken
            ? {}
            : { hospital_id: unlockHospitalId.trim().toUpperCase(), password: unlockPassword }),
          latitude: latestPos.latitude,
          longitude: latestPos.longitude,
          accuracy: latestPos.accuracy,
          access_method: 'sos_unlock'
        })
      });
      const data = await resp.json();
      if (!resp.ok) throw new Error(data.error || 'Hospital unlock failed');
      setHospitalUnlocked(data);
      if (data.hospital_token && data.hospital && onHospitalAuthSuccess) {
        onHospitalAuthSuccess(data.hospital_token, data.hospital);
      }
    } catch (err) {
      setUnlockError(err.message);
    } finally {
      setUnlockLoading(false);
    }
  }

  function handleSpeakPublic() {
    if (!profile) return;
    const script = buildMedicalSpeechScript(profile, 'public', { includeSensitive: false });
    speakText(script, {
      onStart: () => setSpeaking(true),
      onEnd: () => setSpeaking(false),
      onError: (msg) => {
        setSpeaking(false);
        setVoiceFeedback(msg);
      }
    });
  }

  function handleSpeakHospitalFull() {
    if (!hospitalUnlocked?.patient) return;
    const script = buildMedicalSpeechScript(hospitalUnlocked.patient, 'full', { includeSensitive: true });
    speakText(script, {
      onStart: () => setSpeaking(true),
      onEnd: () => setSpeaking(false),
      onError: (msg) => {
        setSpeaking(false);
        setVoiceFeedback(msg);
      }
    });
  }

  function handleStopSpeech() {
    stopSpeaking();
    setSpeaking(false);
  }

  function toggleVoiceCommands() {
    if (listening) {
      recognitionRef.current?.stop();
      setListening(false);
      return;
    }

    setVoiceFeedback('');
    const rec = createVoiceCommandListener({
      contacts: topTwoContacts,
      onStateChange: (state) => setListening(state === 'listening'),
      onTranscript: (text) => setVoiceFeedback(`Heard: "${text}"`),
      onError: (errMsg) => setVoiceFeedback(errMsg),
      onCommand: (cmd) => {
        if (cmd.action === 'read_details') {
          if (hospitalUnlocked?.patient) {
            handleSpeakHospitalFull();
          } else {
            handleSpeakPublic();
          }
        } else if (cmd.action === 'read_allergies') {
          if (hospitalUnlocked?.patient) {
            const script = buildMedicalSpeechScript(hospitalUnlocked.patient, 'allergies', { includeSensitive: true });
            speakText(script, {
              onStart: () => setSpeaking(true),
              onEnd: () => setSpeaking(false)
            });
          } else {
            setVoiceFeedback('Allergies & full medical details require Hospital ID unlock below.');
          }
        } else if (cmd.action === 'stop') {
          handleStopSpeech();
        } else if (cmd.action === 'send_sos') {
          setVoiceFeedback(`Command recognized: Sending SOS alert now...`);
          runSosDispatch('voice_command', true);
        } else if (cmd.action === 'call_contact' && cmd.contact) {
          setVoiceFeedback(`Dialing ${cmd.contact.name} (${cmd.contact.phone_number})...`);
          window.location.href = `tel:${cmd.contact.phone_number}`;
        } else {
          setVoiceFeedback(
            `Heard "${cmd.raw}". Try: "Read medical details", "Send SOS", or "Call [Name]".`
          );
        }
      }
    });

    if (rec) {
      recognitionRef.current = rec;
      rec.start();
    }
  }

  if (dataSource === 'error' && !profile) {
    return (
      <div className="sos-page">
        <div className="container-narrow" style={{ paddingTop: '2rem' }}>
          <div className="sos-card sos-card-critical">
            <h2 style={{ marginTop: 0, color: '#fca5a5' }}>Unable to Load Medical Profile</h2>
            <p style={{ color: '#e2e8f0' }}>{error}</p>
            <div style={{ display: 'flex', gap: '0.75rem', flexWrap: 'wrap', marginTop: '1rem' }}>
              <button className="btn btn-emergency" onClick={() => navigate('/scan')}>
                Open QR Scanner
              </button>
              <button className="btn btn-outline" onClick={() => navigate('/')}>
                Home
              </button>
            </div>
          </div>
        </div>
      </div>
    );
  }

  if (!profile) {
    return (
      <div className="sos-page">
        <div className="container-narrow" style={{ paddingTop: '3rem', textAlign: 'center' }}>
          <ShieldAlert size={44} color="#ef4444" />
          <h2>Loading Emergency Medical Profile...</h2>
        </div>
      </div>
    );
  }

  const cachedLoc = getLastKnownLocation();
  const fallbackLat = lastAlert?.latitude ?? scanLocation.latitude ?? cachedLoc?.latitude ?? null;
  const fallbackLng = lastAlert?.longitude ?? scanLocation.longitude ?? cachedLoc?.longitude ?? null;
  const fallbackAcc = lastAlert?.accuracy ?? scanLocation.accuracy ?? cachedLoc?.accuracy ?? null;
  const currentMapUrl =
    fallbackLat !== null && fallbackLng !== null
      ? `https://maps.google.com/?q=${fallbackLat},${fallbackLng}`
      : null;

  const fallbackSmsBody =
    lastAlert?.message_body ||
    buildClientSosMessage({
      profile,
      latitude: fallbackLat,
      longitude: fallbackLng,
      accuracy: fallbackAcc,
      mode: effectiveOffline ? 'offline_sms_fallback' : 'online_api',
      scannerRole: hospitalSession ? 'hospital' : 'bystander',
      timestamp: new Date().toISOString()
    });
  const fallbackSmsUri = lastAlert?.sms_uri || buildSmsUri(topTwoContacts, fallbackSmsBody);

  return (
    <div className="sos-page">
      {/* Top Connectivity & Offline Test Bar */}
      <div
        style={{
          background: effectiveOffline ? '#78350f' : '#064e3b',
          color: '#fff',
          padding: '0.55rem 1rem',
          fontSize: '0.84rem',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          flexWrap: 'wrap',
          gap: '0.5rem'
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', fontWeight: 700 }}>
          {effectiveOffline ? <WifiOff size={16} /> : <Wifi size={16} />}
          <span>
            {effectiveOffline
              ? 'OFFLINE / CELLULAR FALLBACK ACTIVE — Using cached PWA & SMS intent'
              : `ONLINE MODE (${dataSource === 'live' ? 'Live Profile' : 'Cached + Live Sync'})`}
          </span>
        </div>

        <label style={{ display: 'inline-flex', alignItems: 'center', gap: '0.4rem', cursor: 'pointer', fontWeight: 700 }}>
          <input
            type="checkbox"
            checked={simulateOffline}
            onChange={(e) => setSimulateOffline(e.target.checked)}
          />
          Simulate Offline Mode
        </label>
      </div>

      {/* Prominent Patient Identity & Blood Group Banner */}
      <header className="sos-banner">
        <div className="container-narrow" style={{ padding: 0 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '1rem' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.9rem' }}>
              {profile.photo_url && (
                <img
                  src={profile.photo_url}
                  alt={profile.full_name}
                  style={{
                    width: '68px',
                    height: '68px',
                    borderRadius: '14px',
                    objectFit: 'cover',
                    border: '2px solid rgba(255,255,255,0.75)'
                  }}
                />
              )}
              <div>
                <div style={{ fontSize: '0.75rem', fontWeight: 800, letterSpacing: '0.09em', opacity: 0.9 }}>
                  SEMS EMERGENCY MEDICAL ID — FIRST RESPONDER VIEW
                </div>
                <h1 style={{ margin: '0.15rem 0', fontSize: 'clamp(1.5rem, 4vw, 2rem)', lineHeight: 1.1 }}>
                  {profile.full_name}
                </h1>
                <div style={{ fontSize: '0.95rem', fontWeight: 600, opacity: 0.95 }}>
                  {profile.age ? `Age ${profile.age}` : 'Age N/A'}
                  {profile.gender ? ` • ${profile.gender}` : ''}
                </div>
              </div>
            </div>

            <div className="blood-badge" aria-label={`Blood Group ${profile.blood_group || 'Unknown'}`}>
              <span className="blood-badge-label">BLOOD</span>
              <span className="blood-badge-val">{profile.blood_group || '?'}</span>
            </div>
          </div>
        </div>
      </header>

      <main className="container-narrow" style={{ paddingTop: '1rem' }}>
        {syncedNotice && (
          <div className="alert-box alert-success" style={{ marginBottom: '0.9rem' }}>
            <CheckCircle2 size={18} />
            <span>{syncedNotice}</span>
          </div>
        )}

        {/* MANUAL SOS & SMS DISPATCH CARD */}
        {(() => {
          const smsSucceeded =
            lastAlert && ['sent', 'sent_via_device'].includes(lastAlert.sms_status) && !lastAlert.offline_queued;
          const cardBg = smsSucceeded ? '#052e16' : '#2a1215';
          const cardBorder = smsSucceeded ? '#22c55e' : '#ef4444';
          return (
        <section
          className="sos-card"
          style={{
            background: cardBg,
            border: `2px solid ${cardBorder}`
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.75rem', flexWrap: 'wrap' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.55rem', fontWeight: 800, fontSize: '1.02rem' }}>
              <span className={`pulse-dot ${!smsSucceeded ? 'pulse-dot-red' : ''}`} />
              {sosState === 'sending' && 'Dispatching SOS Alert & Capturing Location...'}
              {sosState === 'sent' && lastAlert?.sms_status === 'sent' && 'SOS SMS SENT & LOGGED'}
              {sosState === 'sent' &&
                lastAlert?.sms_status === 'sent_via_device' &&
                'SOS SMS LAUNCHED ON PHONE — CONFIRM CALL BELOW'}
              {sosState === 'sent' &&
                lastAlert?.sms_status === 'failed' &&
                'SERVER SMS BLOCKED — TAP PHONE SMS BELOW'}
              {sosState === 'sent' && lastAlert?.offline_queued && 'OFFLINE SOS READY — SEND CELLULAR SMS'}
              {sosState === 'idle' && 'SOS Alert Ready — Tap Button to Alert Contacts'}
              {sosState === 'error' && 'SOS Dispatch Needs Manual Retry'}
            </div>

            {lastAlert && (
              <span className="chip" style={{ background: 'rgba(255,255,255,0.14)', color: '#fff', fontSize: '0.76rem' }}>
                {(lastAlert.sms_status || lastAlert.mode).toUpperCase()}
              </span>
            )}
          </div>

          {lastAlert ? (
            <div style={{ marginTop: '0.75rem', fontSize: '0.9rem', color: '#e2e8f0', display: 'grid', gap: '0.45rem' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', flexWrap: 'wrap' }}>
                <MapPin size={16} color="#fca5a5" />
                {fallbackLat !== null && fallbackLng !== null ? (
                  <>
                    <span>
                      Scan GPS: <strong>{fallbackLat.toFixed(5)}, {fallbackLng.toFixed(5)}</strong>
                      {fallbackAcc ? ` (±${Math.round(fallbackAcc)}m)` : ''}
                    </span>
                    {currentMapUrl && (
                      <a
                        href={currentMapUrl}
                        target="_blank"
                        rel="noreferrer"
                        style={{ color: '#93c5fd', textDecoration: 'underline', display: 'inline-flex', alignItems: 'center', gap: '0.2rem' }}
                      >
                        Open Maps <ExternalLink size={13} />
                      </a>
                    )}
                  </>
                ) : (
                  <span style={{ color: '#fde68a' }}>
                    {lastAlert.location_status === 'insecure_http'
                      ? 'GPS blocked by mobile browser on plain HTTP LAN URL — works automatically once deployed on HTTPS.'
                      : `GPS unavailable (${lastAlert.location_status || scanLocation.status || 'location_unavailable'}) — Alert dispatched without coordinates.`}
                  </span>
                )}
              </div>

              {lastAlert.sms_recipients?.length > 0 && (
                <div>
                  <strong>SOS SMS Targets:</strong>{' '}
                  {lastAlert.sms_recipients
                    .map((r) => `${r.name} (${r.phone_number})${r.delivered ? ' ✓' : ''}`)
                    .join(' • ')}
                </div>
              )}

              {lastAlert.call_target && (
                <div>
                  <strong>Emergency Call Status:</strong>{' '}
                  {lastAlert.call_target.name} ({lastAlert.call_target.phone_number}) —{' '}
                  <span style={{ textTransform: 'uppercase', fontWeight: 700 }}>
                    {lastAlert.call_status === 'awaiting_permission'
                      ? 'PERMISSION REQUIRED'
                      : lastAlert.call_status === 'initiated_via_device'
                        ? 'DIALER OPENED'
                        : lastAlert.call_status}
                  </span>
                </div>
              )}

              {/* Call Permission Prompt (asks permission before dialing!) */}
              {callPermissionPending && lastAlert.call_target && lastAlert.tel_uri && (
                <div
                  style={{
                    marginTop: '0.35rem',
                    padding: '0.85rem',
                    borderRadius: '12px',
                    background: 'rgba(30, 58, 138, 0.55)',
                    border: '1px solid #60a5fa',
                    display: 'grid',
                    gap: '0.55rem'
                  }}
                >
                  <div style={{ fontWeight: 800, color: '#bfdbfe' }}>
                    Permission Required: Call {lastAlert.call_target.name} ({lastAlert.call_target.phone_number})?
                  </div>
                  <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
                    <button
                      type="button"
                      className="btn btn-success btn-sm"
                      style={{ minHeight: '48px' }}
                      onClick={handleAllowEmergencyCall}
                    >
                      <PhoneCall size={17} /> Allow &amp; Call Now
                    </button>
                    <button
                      type="button"
                      className="btn btn-outline btn-sm"
                      style={{ minHeight: '48px', background: '#1e293b', color: '#fff', borderColor: '#475569' }}
                      onClick={handleDeclineEmergencyCall}
                    >
                      Not Now
                    </button>
                  </div>
                </div>
              )}

              <details style={{ marginTop: '0.2rem' }}>
                <summary style={{ cursor: 'pointer', color: '#cbd5e1', fontWeight: 600 }}>
                  View Dispatched SMS Content
                </summary>
                <pre
                  style={{
                    background: 'rgba(0,0,0,0.35)',
                    padding: '0.65rem',
                    borderRadius: '10px',
                    whiteSpace: 'pre-wrap',
                    fontSize: '0.82rem',
                    marginTop: '0.4rem'
                  }}
                >
                  {lastAlert.message_body}
                </pre>
              </details>
            </div>
          ) : (
            <div style={{ marginTop: '0.75rem', fontSize: '0.9rem', color: '#e2e8f0', display: 'flex', alignItems: 'center', gap: '0.45rem', flexWrap: 'wrap' }}>
              <MapPin size={16} color="#fca5a5" />
              {fallbackLat !== null && fallbackLng !== null ? (
                <>
                  <span>
                    Scan GPS: <strong>{fallbackLat.toFixed(5)}, {fallbackLng.toFixed(5)}</strong>
                    {fallbackAcc ? ` (±${Math.round(fallbackAcc)}m)` : ''}
                  </span>
                  {currentMapUrl && (
                    <a
                      href={currentMapUrl}
                      target="_blank"
                      rel="noreferrer"
                      style={{ color: '#93c5fd', textDecoration: 'underline', display: 'inline-flex', alignItems: 'center', gap: '0.2rem' }}
                    >
                      Open Maps <ExternalLink size={13} />
                    </a>
                  )}
                </>
              ) : (
                <span style={{ color: '#fde68a' }}>
                  Scan Location: {scanLocation.status === 'capturing' ? 'Capturing GPS...' : `location_unavailable (${scanLocation.status})`}
                </span>
              )}
            </div>
          )}

          {/* Action buttons >= 48x48px */}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))', gap: '0.65rem', marginTop: '0.9rem' }}>
            <button
              type="button"
              className="btn btn-emergency"
              style={{ minHeight: '56px', fontSize: '1rem' }}
              onClick={() => runSosDispatch('manual_button', true)}
              disabled={sosState === 'sending'}
            >
              {lastAlert ? <RefreshCw size={18} /> : <ShieldAlert size={20} />}
              {sosState === 'sending'
                ? 'Dispatching SOS...'
                : lastAlert
                  ? 'Re-Send SOS Alert'
                  : 'Send SOS Alert'}
            </button>
            {fallbackSmsUri && (
              <a
                href={fallbackSmsUri}
                onClick={handlePhoneSmsClick}
                className="btn btn-outline"
                style={{ minHeight: '56px', background: '#1e293b', color: '#fff', borderColor: '#475569' }}
              >
                <MessageSquare size={20} />
                {effectiveOffline ? 'SEND OFFLINE CELLULAR SMS' : 'OPEN PHONE SMS APP'}
              </a>
            )}
          </div>
        </section>
          );
        })()}

        {/* INTEGRATED VOICE ASSISTANT (MINIMAL PUBLIC VIEW) */}
        <section className="sos-card">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.7rem', flexWrap: 'wrap', gap: '0.5rem' }}>
            <strong style={{ fontSize: '0.95rem', color: '#93c5fd' }}>
              VOICE ASSISTANT (HANDS-FREE &amp; TTS)
            </strong>
            <span style={{ fontSize: '0.78rem', color: '#94a3b8' }}>
              Say: &quot;Read details&quot;, &quot;Send SOS&quot;, &quot;Call [Name]&quot;
            </span>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))', gap: '0.6rem' }}>
            <button
              type="button"
              className="btn btn-primary"
              style={{ background: '#1d4ed8', minHeight: '52px' }}
              onClick={handleSpeakPublic}
              disabled={!isTtsSupported()}
            >
              <Volume2 size={18} /> Read Emergency ID
            </button>

            <button
              type="button"
              className="btn"
              style={{
                background: listening ? '#dc2626' : '#059669',
                color: '#fff',
                minHeight: '52px'
              }}
              onClick={toggleVoiceCommands}
              disabled={!isSttSupported()}
            >
              {listening ? <MicOff size={18} /> : <Mic size={18} />}
              {listening ? 'Listening...' : 'Voice Cmd'}
            </button>

            {speaking && (
              <button
                type="button"
                className="btn btn-outline"
                style={{ background: '#334155', color: '#fff', minHeight: '52px' }}
                onClick={handleStopSpeech}
              >
                <VolumeX size={18} /> Stop
              </button>
            )}
          </div>

          {voiceFeedback && (
            <div style={{ marginTop: '0.65rem', padding: '0.6rem 0.8rem', borderRadius: '10px', background: '#1e293b', color: '#e2e8f0', fontSize: '0.88rem' }}>
              {voiceFeedback}
            </div>
          )}
        </section>

        {/* TOP 2 PRIORITY EMERGENCY CONTACTS — LARGE TAP-TO-CALL & SMS */}
        <section className="sos-card">
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '0.5rem', marginBottom: '0.8rem' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', color: '#86efac', fontWeight: 800 }}>
              <PhoneCall size={20} /> PRIORITY EMERGENCY CONTACTS (TOP 2)
            </div>
            <span style={{ fontSize: '0.78rem', color: '#94a3b8' }}>Privacy-protected bystander view</span>
          </div>

          {topTwoContacts.length > 0 ? (
            topTwoContacts.map((contact, idx) => {
              const singleSmsUri = buildSmsUri([contact], fallbackSmsBody);
              return (
                <div key={contact.contact_id} className="contact-call-row">
                  <div>
                    <div style={{ fontWeight: 800, fontSize: '1.08rem' }}>
                      #{idx + 1} {contact.name}
                    </div>
                    <div style={{ color: '#94a3b8', fontSize: '0.88rem' }}>
                      {contact.relationship} &bull; {contact.phone_number}
                    </div>
                  </div>
                  <div style={{ display: 'flex', gap: '0.55rem' }}>
                    <a
                      href={`tel:${contact.phone_number}`}
                      className="btn btn-success"
                      style={{ minHeight: '52px', minWidth: '115px' }}
                    >
                      <PhoneCall size={18} /> Call
                    </a>
                    {singleSmsUri && (
                      <a
                        href={singleSmsUri}
                        className="btn btn-outline"
                        style={{ minHeight: '52px', background: '#0f172a', color: '#fff', borderColor: '#475569' }}
                      >
                        <MessageSquare size={18} /> SMS
                      </a>
                    )}
                  </div>
                </div>
              );
            })
          ) : (
            <p style={{ color: '#94a3b8', margin: 0 }}>No emergency contacts configured.</p>
          )}
        </section>

        {/* HOSPITAL / AUTHORIZED MEDICAL ACCESS SECTION */}
        <section
          className="sos-card"
          style={{
            background: '#0f172a',
            border: '2px solid #2563eb'
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.5rem', marginBottom: '0.75rem' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', color: '#93c5fd', fontWeight: 800 }}>
              <Building2 size={20} /> HOSPITAL / AUTHORIZED MEDICAL ACCESS
            </div>
            <span className="chip" style={{ background: 'rgba(37, 99, 235, 0.25)', color: '#bfdbfe', fontSize: '0.75rem' }}>
              ENCRYPTED RECORDS
            </span>
          </div>

          {!hospitalUnlocked ? (
            <>
              <p style={{ margin: '0 0 0.9rem', color: '#cbd5e1', fontSize: '0.9rem', lineHeight: 1.5 }}>
                To protect patient privacy, allergies, chronic conditions, medications, medical instructions, and
                uploaded medical files are locked. Verified hospital staff can unlock them below (access + GPS
                coordinates are recorded in the patient&apos;s audit log).
              </p>

              {unlockError && (
                <div className="alert-box alert-error" style={{ marginBottom: '0.85rem' }}>
                  <span>{unlockError}</span>
                </div>
              )}

              {hospitalToken && hospitalSession ? (
                <div style={{ display: 'grid', gap: '0.75rem' }}>
                  <div style={{ background: '#1e293b', padding: '0.75rem 0.9rem', borderRadius: '10px', fontSize: '0.9rem' }}>
                    Active Hospital Session: <strong>{hospitalSession.hospital_name}</strong> (
                    <code>{hospitalSession.hospital_id}</code>)
                  </div>
                  <button
                    type="button"
                    className="btn btn-primary"
                    style={{ background: '#2563eb', minHeight: '52px' }}
                    onClick={() => handleHospitalUnlock(null, true)}
                    disabled={unlockLoading || effectiveOffline}
                  >
                    <ShieldCheck size={18} />
                    {unlockLoading
                      ? 'Decrypting Medical Records...'
                      : `Unlock Full Record as ${hospitalSession.hospital_id}`}
                  </button>
                </div>
              ) : (
                <form onSubmit={(e) => handleHospitalUnlock(e, false)} style={{ display: 'grid', gap: '0.75rem' }}>
                  <div className="form-grid">
                    <div className="field">
                      <label style={{ color: '#93c5fd' }}>Hospital ID</label>
                      <input
                        className="input"
                        required
                        placeholder="e.g. HOSP-1001"
                        value={unlockHospitalId}
                        onChange={(e) => setUnlockHospitalId(e.target.value)}
                      />
                    </div>
                    <div className="field">
                      <label style={{ color: '#93c5fd' }}>Hospital Password / PIN</label>
                      <input
                        className="input"
                        type="password"
                        required
                        placeholder="Enter hospital PIN"
                        value={unlockPassword}
                        onChange={(e) => setUnlockPassword(e.target.value)}
                      />
                    </div>
                  </div>
                  <div style={{ display: 'flex', gap: '0.6rem', flexWrap: 'wrap' }}>
                    <button
                      type="submit"
                      className="btn btn-primary"
                      style={{ background: '#2563eb', flex: 1, minHeight: '52px' }}
                      disabled={unlockLoading || effectiveOffline}
                    >
                      <Lock size={17} />
                      {unlockLoading ? 'Verifying Hospital ID...' : 'Unlock Encrypted Medical Records'}
                    </button>
                    <button
                      type="button"
                      className="btn btn-outline"
                      style={{ background: '#1e293b', color: '#fff', borderColor: '#475569' }}
                      onClick={() => navigate('/hospital/login')}
                    >
                      Hospital Portal Login
                    </button>
                  </div>
                </form>
              )}
            </>
          ) : (
            <div style={{ display: 'grid', gap: '1rem' }}>
              <div
                style={{
                  background: '#052e16',
                  border: '1px solid #22c55e',
                  borderRadius: '12px',
                  padding: '0.8rem',
                  fontSize: '0.88rem',
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  flexWrap: 'wrap',
                  gap: '0.5rem'
                }}
              >
                <div>
                  <strong>Unlocked for {hospitalUnlocked.hospital?.hospital_name}</strong> (
                  <code>{hospitalUnlocked.hospital?.hospital_id}</code>)
                  <div style={{ color: '#bbf7d0', marginTop: '0.2rem' }}>
                    Audit GPS:{' '}
                    {hospitalUnlocked.access_log?.latitude !== null &&
                    hospitalUnlocked.access_log?.longitude !== null
                      ? `${hospitalUnlocked.access_log.latitude.toFixed(5)}, ${hospitalUnlocked.access_log.longitude.toFixed(5)}`
                      : 'location_unavailable'}
                  </div>
                </div>
                {isTtsSupported() && (
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    style={{ background: '#1d4ed8' }}
                    onClick={handleSpeakHospitalFull}
                  >
                    <Volume2 size={15} /> Read Full Medical Record
                  </button>
                )}
              </div>

              {/* Allergies & Chronic Conditions */}
              <div className="sos-card-critical" style={{ padding: '1rem', borderRadius: '12px' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', color: '#fca5a5', fontWeight: 800, marginBottom: '0.65rem' }}>
                  <AlertTriangle size={18} /> ALLERGIES &amp; CHRONIC CONDITIONS
                </div>
                <div style={{ marginBottom: '0.75rem' }}>
                  <div style={{ fontSize: '0.76rem', color: '#fca5a5', fontWeight: 700, marginBottom: '0.35rem' }}>
                    KNOWN ALLERGIES
                  </div>
                  {hospitalUnlocked.patient.allergies?.length > 0 ? (
                    <div className="chip-list">
                      {hospitalUnlocked.patient.allergies.map((a, i) => (
                        <span key={i} className="chip chip-danger">{a}</span>
                      ))}
                    </div>
                  ) : (
                    <span style={{ color: '#94a3b8' }}>No allergies recorded</span>
                  )}
                </div>
                <div>
                  <div style={{ fontSize: '0.76rem', color: '#fde68a', fontWeight: 700, marginBottom: '0.35rem' }}>
                    CHRONIC CONDITIONS
                  </div>
                  {hospitalUnlocked.patient.chronic_conditions?.length > 0 ? (
                    <div className="chip-list">
                      {hospitalUnlocked.patient.chronic_conditions.map((c, i) => (
                        <span key={i} className="chip chip-warn">{c}</span>
                      ))}
                    </div>
                  ) : (
                    <span style={{ color: '#94a3b8' }}>No chronic conditions recorded</span>
                  )}
                </div>
              </div>

              {/* Medications & Notes */}
              <div style={{ background: '#1e293b', padding: '1rem', borderRadius: '12px' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', color: '#93c5fd', fontWeight: 800, marginBottom: '0.5rem' }}>
                  <Pill size={18} /> MEDICATIONS &amp; EMERGENCY INSTRUCTIONS
                </div>
                {hospitalUnlocked.patient.medications?.length > 0 ? (
                  <ul style={{ margin: '0 0 0.6rem', paddingLeft: '1.2rem', color: '#f8fafc', lineHeight: 1.55 }}>
                    {hospitalUnlocked.patient.medications.map((m, idx) => (
                      <li key={idx}>{m}</li>
                    ))}
                  </ul>
                ) : (
                  <p style={{ margin: '0 0 0.6rem', color: '#94a3b8' }}>No medications listed</p>
                )}
                <div style={{ fontSize: '0.88rem', color: '#e2e8f0' }}>
                  <strong>Instructions:</strong>{' '}
                  {hospitalUnlocked.patient.medical_notes || 'No additional emergency instructions provided.'}
                </div>
              </div>

              {/* Encrypted Medical Files */}
              <div style={{ background: '#1e293b', padding: '1rem', borderRadius: '12px' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', color: '#93c5fd', fontWeight: 800, marginBottom: '0.5rem' }}>
                  <FileText size={18} /> ENCRYPTED MEDICAL FILES ({hospitalUnlocked.medical_files?.length || 0})
                </div>
                {hospitalUnlocked.medical_files?.length > 0 ? (
                  <div style={{ display: 'grid', gap: '0.5rem' }}>
                    {hospitalUnlocked.medical_files.map((f) => (
                      <div
                        key={f.file_id}
                        style={{
                          display: 'flex',
                          justifyContent: 'space-between',
                          alignItems: 'center',
                          flexWrap: 'wrap',
                          gap: '0.5rem',
                          background: '#0f172a',
                          padding: '0.65rem 0.8rem',
                          borderRadius: '10px',
                          border: '1px solid #334155'
                        }}
                      >
                        <div>
                          <div style={{ fontWeight: 700 }}>{f.file_name}</div>
                          <div style={{ fontSize: '0.78rem', color: '#94a3b8' }}>
                            {f.mime_type} &bull; {formatBytes(f.size_bytes)}
                          </div>
                        </div>
                        <button
                          type="button"
                          className="btn btn-primary btn-sm"
                          style={{ background: '#2563eb' }}
                          onClick={() =>
                            openProtectedMedicalFile(
                              `/api/hospital/patient/${hospitalUnlocked.patient.id}/files/${f.file_id}`,
                              activeHospitalToken,
                              f.file_name
                            )
                          }
                        >
                          <Download size={15} /> Open File
                        </button>
                      </div>
                    ))}
                  </div>
                ) : (
                  <span style={{ color: '#94a3b8', fontSize: '0.9rem' }}>No medical files uploaded.</span>
                )}
              </div>

              {/* Additional Emergency Contacts beyond top 2 */}
              {hospitalUnlocked.patient.emergency_contacts?.length > 2 && (
                <div style={{ background: '#1e293b', padding: '1rem', borderRadius: '12px' }}>
                  <div style={{ color: '#86efac', fontWeight: 800, marginBottom: '0.55rem' }}>
                    ADDITIONAL EMERGENCY CONTACTS
                  </div>
                  {hospitalUnlocked.patient.emergency_contacts.slice(2).map((c, idx) => (
                    <div key={c.contact_id} className="contact-call-row" style={{ background: '#0f172a' }}>
                      <div>
                        <strong>#{idx + 3} {c.name}</strong>
                        <div style={{ color: '#94a3b8', fontSize: '0.85rem' }}>
                          {c.relationship} &bull; {c.phone_number}
                        </div>
                      </div>
                      <a href={`tel:${c.phone_number}`} className="btn btn-success btn-sm">
                        <PhoneCall size={15} /> Call
                      </a>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </section>
      </main>
    </div>
  );
}
