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
  ExternalLink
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

export default function EmergencyViewPage({ profileId, navigate }) {
  const [profile, setProfile] = useState(null);
  const [dataSource, setDataSource] = useState('loading'); // 'live' | 'cached' | 'embedded' | 'error'
  const [error, setError] = useState('');

  const [isOnline, setIsOnline] = useState(typeof navigator !== 'undefined' ? navigator.onLine : true);
  const [simulateOffline, setSimulateOffline] = useState(false);

  const [sosState, setSosState] = useState('idle'); // 'idle' | 'sending' | 'sent' | 'error'
  const [lastAlert, setLastAlert] = useState(null);
  const [syncedNotice, setSyncedNotice] = useState('');

  const [speaking, setSpeaking] = useState(false);
  const [listening, setListening] = useState(false);
  const [voiceFeedback, setVoiceFeedback] = useState('');

  const autoTriggeredForIdRef = useRef(null);
  const recognitionRef = useRef(null);

  const effectiveOffline = !isOnline || simulateOffline;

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
      autoTriggeredForIdRef.current = null;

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

  // AUTO-SOS ON QR SCAN: Dispatch online SMS & location in background (never blocks viewing medical info)
  useEffect(() => {
    if (!profile || profile.auto_sos_on_scan === false) return;
    if (autoTriggeredForIdRef.current === profile.id) return;
    autoTriggeredForIdRef.current = profile.id;

    runSosDispatch('scan_auto', false);
  }, [profile]);

  async function runSosDispatch(triggeredBy = 'manual_button', autoLaunchNativeSms = true) {
    if (!profile) return;
    setSosState('sending');
    try {
      const result = await triggerSosAlert({
        profile,
        forceOffline: effectiveOffline,
        triggeredBy,
        autoLaunchNativeSms
      });
      setLastAlert(result);
      setSosState('sent');

      // If GPS prompt took longer than 1.5s (e.g. user tapping "Allow"), keep listening up to 15s and auto-send live location once locked
      if (
        result.latitude === null &&
        result.location_status !== 'insecure_http' &&
        result.location_status !== 'denied' &&
        result.location_status !== 'unsupported'
      ) {
        const delayedPos = await captureCurrentPosition(15000);
        if (delayedPos.latitude !== null && delayedPos.longitude !== null) {
          const updatedResult = await triggerSosAlert({
            profile,
            forceOffline: effectiveOffline,
            triggeredBy: `${triggeredBy}_gps_locked`,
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

  function handleSpeakFull() {
    if (!profile) return;
    const script = buildMedicalSpeechScript(profile, 'full');
    speakText(script, {
      onStart: () => setSpeaking(true),
      onEnd: () => setSpeaking(false),
      onError: (msg) => {
        setSpeaking(false);
        setVoiceFeedback(msg);
      }
    });
  }

  function handleSpeakAllergies() {
    if (!profile) return;
    const script = buildMedicalSpeechScript(profile, 'allergies');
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
      contacts: profile?.emergency_contacts || [],
      onStateChange: (state) => setListening(state === 'listening'),
      onTranscript: (text) => setVoiceFeedback(`Heard: "${text}"`),
      onError: (errMsg) => setVoiceFeedback(errMsg),
      onCommand: (cmd) => {
        if (cmd.action === 'read_details') {
          handleSpeakFull();
        } else if (cmd.action === 'read_allergies') {
          handleSpeakAllergies();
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
            `Heard "${cmd.raw}". Try: "Read medical details", "Repeat allergies", "Send SOS", or "Call [Name]".`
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
  const fallbackLat = lastAlert?.latitude ?? cachedLoc?.latitude ?? null;
  const fallbackLng = lastAlert?.longitude ?? cachedLoc?.longitude ?? null;
  const fallbackAcc = lastAlert?.accuracy ?? cachedLoc?.accuracy ?? null;

  const fallbackSmsBody =
    lastAlert?.message_body ||
    buildClientSosMessage({
      profile,
      latitude: fallbackLat,
      longitude: fallbackLng,
      accuracy: fallbackAcc,
      mode: effectiveOffline ? 'offline_sms_fallback' : 'online_api',
      timestamp: new Date().toISOString()
    });
  const fallbackSmsUri = lastAlert?.sms_uri || buildSmsUri(profile.emergency_contacts, fallbackSmsBody);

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

        {/* AUTO-SOS & SMS DISPATCH STATUS CARD */}
        <section
          className="sos-card"
          style={{
            background: sosState === 'sent' && !lastAlert?.offline_queued ? '#052e16' : '#2a1215',
            border: `2px solid ${sosState === 'sent' && !lastAlert?.offline_queued ? '#22c55e' : '#ef4444'}`
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.75rem', flexWrap: 'wrap' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.55rem', fontWeight: 800, fontSize: '1.02rem' }}>
              <span className={`pulse-dot ${lastAlert?.offline_queued ? 'pulse-dot-red' : ''}`} />
              {sosState === 'sending' && 'Automatically Dispatching SOS SMS & Emergency Call...'}
              {sosState === 'sent' && !lastAlert?.offline_queued && 'AUTO-SMS SENT & AUTO-CALL INITIATED ON SCAN'}
              {sosState === 'sent' && lastAlert?.offline_queued && 'OFFLINE AUTO-SOS TRIGGERED — CELLULAR SMS READY'}
              {sosState === 'idle' && 'SOS Alert Ready'}
              {sosState === 'error' && 'SOS Dispatch Needs Manual Retry'}
            </div>

            {lastAlert && (
              <span className="chip" style={{ background: 'rgba(255,255,255,0.14)', color: '#fff', fontSize: '0.76rem' }}>
                {lastAlert.mode.toUpperCase()}
              </span>
            )}
          </div>

          {lastAlert && (
            <div style={{ marginTop: '0.75rem', fontSize: '0.9rem', color: '#e2e8f0', display: 'grid', gap: '0.45rem' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', flexWrap: 'wrap' }}>
                <MapPin size={16} color="#fca5a5" />
                {lastAlert.latitude !== null && lastAlert.longitude !== null ? (
                  <>
                    <span>
                      GPS: <strong>{lastAlert.latitude.toFixed(5)}, {lastAlert.longitude.toFixed(5)}</strong>
                      {lastAlert.accuracy ? ` (±${Math.round(lastAlert.accuracy)}m)` : ''}
                    </span>
                    {lastAlert.maps_url && (
                      <a
                        href={lastAlert.maps_url}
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
                      ? 'GPS blocked by mobile browser on plain HTTP LAN URL — works automatically once deployed on HTTPS (or tested via localhost / HTTPS tunnel).'
                      : `GPS unavailable (${lastAlert.location_status || 'permission denied / weak signal'}) — Alert still dispatched without coordinates.`}
                  </span>
                )}
              </div>

              {lastAlert.sms_recipients?.length > 0 && (
                <div>
                  <strong>Auto-SMS Targets:</strong>{' '}
                  {lastAlert.sms_recipients
                    .map((r) => `${r.name} (${r.phone_number})${r.delivered ? ' ✓' : ''}`)
                    .join(' • ')}
                </div>
              )}

              {lastAlert.call_target && (
                <div>
                  <strong>Auto-Call Dispatch:</strong>{' '}
                  {lastAlert.call_target.name} ({lastAlert.call_target.phone_number}) —{' '}
                  <span style={{ textTransform: 'uppercase', fontWeight: 700 }}>{lastAlert.call_status}</span>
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
          )}

          {/* Action buttons >= 48x48px */}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))', gap: '0.65rem', marginTop: '0.9rem' }}>
            {fallbackSmsUri && (
              <a
                href={fallbackSmsUri}
                className="btn btn-emergency"
                style={{ minHeight: '56px', fontSize: '1rem' }}
              >
                <MessageSquare size={20} />
                {effectiveOffline ? 'SEND OFFLINE CELLULAR SMS' : 'OPEN PHONE SMS APP'}
              </a>
            )}
            <button
              type="button"
              className="btn btn-outline"
              style={{ minHeight: '56px', background: '#1e293b', color: '#fff', borderColor: '#475569' }}
              onClick={() => runSosDispatch('manual_button', true)}
              disabled={sosState === 'sending'}
            >
              <RefreshCw size={18} />
              {sosState === 'sending' ? 'Dispatching...' : 'Re-Send SOS Alert'}
            </button>
          </div>
        </section>

        {/* INTEGRATED VOICE ASSISTANT (SPEC 3.5) */}
        <section className="sos-card">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.7rem', flexWrap: 'wrap', gap: '0.5rem' }}>
            <strong style={{ fontSize: '0.95rem', color: '#93c5fd' }}>
              VOICE ASSISTANT (HANDS-FREE &amp; TTS)
            </strong>
            <span style={{ fontSize: '0.78rem', color: '#94a3b8' }}>
              Say: &quot;Read medical details&quot;, &quot;Repeat allergies&quot;, &quot;Send SOS&quot;, &quot;Call [Name]&quot;
            </span>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))', gap: '0.6rem' }}>
            <button
              type="button"
              className="btn btn-primary"
              style={{ background: '#1d4ed8', minHeight: '52px' }}
              onClick={handleSpeakFull}
              disabled={!isTtsSupported()}
            >
              <Volume2 size={18} /> Read Details
            </button>

            <button
              type="button"
              className="btn btn-outline"
              style={{ background: '#1e293b', color: '#fde68a', borderColor: '#d97706', minHeight: '52px' }}
              onClick={handleSpeakAllergies}
              disabled={!isTtsSupported()}
            >
              <AlertTriangle size={18} /> Allergies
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

        {/* IMMEDIATE LIFE-SAVING DATA (CRITICAL SEPARATION) */}
        <section className="sos-card sos-card-critical">
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', color: '#fca5a5', fontWeight: 800, marginBottom: '0.75rem' }}>
            <AlertTriangle size={20} /> CRITICAL ALLERGIES &amp; CHRONIC CONDITIONS
          </div>

          <div style={{ marginBottom: '0.9rem' }}>
            <div style={{ fontSize: '0.78rem', textTransform: 'uppercase', color: '#fca5a5', fontWeight: 700, marginBottom: '0.4rem' }}>
              Known Allergies
            </div>
            {profile.allergies?.length > 0 ? (
              <div className="chip-list">
                {profile.allergies.map((a, i) => (
                  <span key={i} className="chip chip-danger" style={{ fontSize: '0.95rem', padding: '0.45rem 0.85rem' }}>
                    {a}
                  </span>
                ))}
              </div>
            ) : (
              <span style={{ color: '#94a3b8' }}>No allergies recorded</span>
            )}
          </div>

          <div>
            <div style={{ fontSize: '0.78rem', textTransform: 'uppercase', color: '#fde68a', fontWeight: 700, marginBottom: '0.4rem' }}>
              Chronic Conditions
            </div>
            {profile.chronic_conditions?.length > 0 ? (
              <div className="chip-list">
                {profile.chronic_conditions.map((c, i) => (
                  <span key={i} className="chip chip-warn" style={{ fontSize: '0.95rem', padding: '0.45rem 0.85rem' }}>
                    {c}
                  </span>
                ))}
              </div>
            ) : (
              <span style={{ color: '#94a3b8' }}>No chronic conditions recorded</span>
            )}
          </div>
        </section>

        {/* EMERGENCY CONTACTS — LARGE TAP-TO-CALL & SMS */}
        <section className="sos-card">
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', color: '#86efac', fontWeight: 800, marginBottom: '0.8rem' }}>
            <PhoneCall size={20} /> EMERGENCY CONTACTS (TAP TO CALL OR SMS)
          </div>

          {profile.emergency_contacts?.length > 0 ? (
            profile.emergency_contacts.map((contact) => {
              const singleSmsUri = buildSmsUri([contact], fallbackSmsBody);
              return (
                <div key={contact.contact_id} className="contact-call-row">
                  <div>
                    <div style={{ fontWeight: 800, fontSize: '1.08rem' }}>{contact.name}</div>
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

        {/* SECONDARY MEDICAL DETAILS (MEDICATIONS & INSTRUCTIONS) */}
        <section className="sos-card">
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', color: '#93c5fd', fontWeight: 800, marginBottom: '0.75rem' }}>
            <Pill size={19} /> CURRENT MEDICATIONS &amp; EMERGENCY INSTRUCTIONS
          </div>

          <div style={{ marginBottom: '0.85rem' }}>
            <div style={{ fontSize: '0.78rem', textTransform: 'uppercase', color: '#94a3b8', fontWeight: 700, marginBottom: '0.4rem' }}>
              Medications &amp; Dosage
            </div>
            {profile.medications?.length > 0 ? (
              <ul style={{ margin: 0, paddingLeft: '1.2rem', color: '#f8fafc', lineHeight: 1.6 }}>
                {profile.medications.map((m, idx) => (
                  <li key={idx}>{m}</li>
                ))}
              </ul>
            ) : (
              <span style={{ color: '#94a3b8' }}>No medications listed</span>
            )}
          </div>

          <div>
            <div style={{ fontSize: '0.78rem', textTransform: 'uppercase', color: '#94a3b8', fontWeight: 700, marginBottom: '0.35rem', display: 'flex', alignItems: 'center', gap: '0.35rem' }}>
              <FileText size={14} /> Emergency Instructions
            </div>
            <p style={{ margin: 0, color: '#e2e8f0', lineHeight: 1.55 }}>
              {profile.medical_notes || 'No additional emergency instructions provided.'}
            </p>
          </div>
        </section>
      </main>
    </div>
  );
}
