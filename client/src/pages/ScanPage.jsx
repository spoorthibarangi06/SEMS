import React, { useEffect, useRef, useState } from 'react';
import jsQR from 'jsqr';
import {
  Camera,
  Upload,
  QrCode,
  ArrowRight,
  AlertCircle,
  PhoneCall,
  MessageSquare,
  MapPin,
  ExternalLink,
  ShieldCheck,
  WifiOff
} from 'lucide-react';
import { captureCurrentPosition, buildClientSosMessage, buildSmsUri } from '../utils/sosDispatcher.js';

function parseOfflinePayloadLocally(rawText) {
  const trimmed = String(rawText || '').trim();
  if (!trimmed) return null;

  // 1) Structured JSON payload (strictly minimal non-sensitive fields + top 2 contacts)
  if (trimmed.startsWith('{')) {
    try {
      const obj = JSON.parse(trimmed);
      if (obj.type === 'SEMS_EMERGENCY_MINIMAL_ID' || obj.type === 'SEMS_EMERGENCY_MEDICAL_ID' || obj.patient_name) {
        const contacts = Array.isArray(obj.emergency_contacts)
          ? obj.emergency_contacts.slice(0, 2)
          : obj.emergency_contact_number
            ? [{ name: obj.emergency_contact_name || 'Emergency Contact', relationship: 'ICE', phone_number: obj.emergency_contact_number }]
            : [];
        return {
          patient_name: obj.patient_name || 'Unknown',
          age: obj.age || 'Not specified',
          blood_group: obj.blood_group || 'Unknown',
          contacts
        };
      }
    } catch {
      // fall through
    }
  }

  // 2) Structured Text payload (privacy-preserving: ignores any sensitive medical lines)
  if (trimmed.includes('SEMS EMERGENCY')) {
    const getField = (prefixes) => {
      for (const prefix of prefixes) {
        const line = trimmed.split('\n').find((l) => l.startsWith(`${prefix}:`));
        if (line) return line.slice(prefix.length + 1).trim();
      }
      return '';
    };
    const contacts = [];
    const c1Name = getField(['Emergency Contact 1', 'Emergency Contact Name', 'ICE Call', 'ICE']);
    const c1Phone = getField(['Emergency Phone 1', 'Emergency Contact Number']);
    if (c1Name || c1Phone) {
      contacts.push({ name: c1Name || 'Emergency Contact 1', relationship: 'Priority 1', phone_number: c1Phone });
    }
    const c2Name = getField(['Emergency Contact 2']);
    const c2Phone = getField(['Emergency Phone 2']);
    if (c2Name || c2Phone) {
      contacts.push({ name: c2Name || 'Emergency Contact 2', relationship: 'Priority 2', phone_number: c2Phone });
    }
    return {
      patient_name: getField(['Patient Name', 'Name']) || 'Unknown',
      age: getField(['Age']) || 'Not specified',
      blood_group: getField(['Blood Group', 'Blood']) || 'Unknown',
      contacts: contacts.slice(0, 2)
    };
  }

  // 3) vCard 3.0 payload (only contact + blood group)
  if (trimmed.includes('BEGIN:VCARD')) {
    const lines = trimmed.split(/\r?\n/);
    const fnLine = lines.find((l) => l.startsWith('FN:'))?.slice(3) || 'Emergency Contact';
    const telLines = lines.filter((l) => l.startsWith('TEL')).slice(0, 2);
    return {
      patient_name: fnLine.replace(/^ICE\s*-\s*/i, ''),
      age: 'See ID',
      blood_group: (fnLine.match(/\(([^)]+)\)/) || [])[1] || 'Unknown',
      contacts: telLines.map((t, idx) => ({
        name: `Emergency Contact ${idx + 1}`,
        relationship: 'ICE',
        phone_number: t.split(':')[1] || ''
      }))
    };
  }

  return null;
}

export default function ScanPage({ navigate, demoProfileId, hospitalToken = '' }) {
  const videoRef = useRef(null);
  const canvasRef = useRef(null);
  const streamRef = useRef(null);
  const rafRef = useRef(null);

  const [scanning, setScanning] = useState(false);
  const [error, setError] = useState('');
  const [decodedText, setDecodedText] = useState('');
  const [offlineCard, setOfflineCard] = useState(null);
  const [manualInput, setManualInput] = useState('');
  const [scanLocation, setScanLocation] = useState({
    latitude: null,
    longitude: null,
    accuracy: null,
    status: 'capturing'
  });

  useEffect(() => {
    captureCurrentPosition(4500).then(setScanLocation);
    return () => stopCamera();
  }, []);

  function stopCamera() {
    if (rafRef.current) cancelAnimationFrame(rafRef.current);
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    setScanning(false);
  }

  async function handleQrPayload(rawText) {
    if (!rawText) return;
    setDecodedText(rawText);
    stopCamera();

    // Always capture/refresh scan GPS coordinates when any QR is scanned
    const pos = await captureCurrentPosition(3500);
    setScanLocation(pos);

    const urlMatch = rawText.match(/\/sos\/([a-f0-9-]{8,})(#d=[A-Za-z0-9\-_]+)?/i);

    if (navigator.onLine && urlMatch) {
      navigate(`/sos/${urlMatch[1]}${urlMatch[2] || ''}`);
      return;
    }

    const parsedOffline = parseOfflinePayloadLocally(rawText);
    if (parsedOffline) {
      setOfflineCard(parsedOffline);
      return;
    }

    if (rawText.startsWith('SMSTO:')) {
      const parts = rawText.slice(6).split(':');
      const phone = parts.shift();
      setOfflineCard({
        patient_name: 'Emergency SMS Alert',
        age: '-',
        blood_group: 'SOS',
        contacts: [{ name: 'Emergency Contact', relationship: 'ICE', phone_number: phone }]
      });
      return;
    }

    if (urlMatch) {
      navigate(`/sos/${urlMatch[1]}${urlMatch[2] || ''}`);
    }
  }

  async function startCamera() {
    setError('');
    setDecodedText('');
    setOfflineCard(null);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: 'environment' } }
      });
      streamRef.current = stream;
      setScanning(true);
      setTimeout(() => {
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          videoRef.current.play().catch(() => {});
          scanFrame();
        }
      }, 100);
    } catch (err) {
      setError(`Camera access failed (${err.message}). You can upload a QR image or paste the QR payload below.`);
    }
  }

  function scanFrame() {
    const video = videoRef.current;
    const canvas = canvasRef.current;
    if (!video || !canvas || !streamRef.current) return;

    if (video.readyState === video.HAVE_ENOUGH_DATA) {
      canvas.width = video.videoWidth;
      canvas.height = video.videoHeight;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
      const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
      const code = jsQR(imageData.data, imageData.width, imageData.height);
      if (code && code.data) {
        handleQrPayload(code.data);
        return;
      }
    }
    rafRef.current = requestAnimationFrame(scanFrame);
  }

  function handleImageUpload(e) {
    setError('');
    setOfflineCard(null);
    const file = e.target.files?.[0];
    if (!file) return;
    const img = new Image();
    img.onload = () => {
      const canvas = document.createElement('canvas');
      canvas.width = img.width;
      canvas.height = img.height;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(img, 0, 0);
      const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
      const code = jsQR(imageData.data, imageData.width, imageData.height);
      if (code && code.data) {
        handleQrPayload(code.data);
      } else {
        setError('Could not detect a readable QR code in that image.');
      }
    };
    img.src = URL.createObjectURL(file);
  }

  const hasCoords = scanLocation.latitude !== null && scanLocation.longitude !== null;
  const mapsUrl = hasCoords ? `https://maps.google.com/?q=${scanLocation.latitude},${scanLocation.longitude}` : null;

  const offlineSmsHref = offlineCard?.contacts?.length
    ? buildSmsUri(
        offlineCard.contacts,
        buildClientSosMessage({
          profile: {
            full_name: offlineCard.patient_name,
            age: offlineCard.age,
            blood_group: offlineCard.blood_group
          },
          latitude: scanLocation.latitude,
          longitude: scanLocation.longitude,
          accuracy: scanLocation.accuracy,
          mode: 'offline_sms_fallback',
          scannerRole: hospitalToken ? 'hospital' : 'bystander',
          timestamp: new Date().toISOString()
        })
      )
    : null;

  return (
    <div className="container-narrow" style={{ paddingTop: '1.5rem' }}>
      <div className="card">
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', marginBottom: '0.5rem' }}>
          <QrCode size={24} color="#dc2626" />
          <h2 style={{ margin: 0 }}>Scan Emergency QR Code</h2>
        </div>
        <p style={{ margin: '0 0 1rem', color: 'var(--text-muted)', fontSize: '0.92rem' }}>
          Captures live GPS location on every scan and reveals only minimal emergency identity &amp; top 2 contacts.
          Full medical records require a verified Hospital ID.
        </p>

        {/* Live Scan GPS Location Banner */}
        <div className="alert-box alert-warn" style={{ marginBottom: '1rem' }}>
          <MapPin size={17} />
          {hasCoords ? (
            <span>
              <strong>Scan GPS Captured:</strong> {scanLocation.latitude.toFixed(5)},{' '}
              {scanLocation.longitude.toFixed(5)}{' '}
              {mapsUrl && (
                <a href={mapsUrl} target="_blank" rel="noreferrer" style={{ textDecoration: 'underline', color: '#1d4ed8' }}>
                  Open Maps <ExternalLink size={12} />
                </a>
              )}
            </span>
          ) : (
            <span>
              <strong>Scan GPS Status:</strong>{' '}
              {scanLocation.status === 'capturing' ? 'Capturing device location...' : `location_unavailable (${scanLocation.status})`}
            </span>
          )}
        </div>

        {error && (
          <div className="alert-box alert-error" style={{ marginBottom: '1rem' }}>
            <AlertCircle size={18} />
            <span>{error}</span>
          </div>
        )}

        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.75rem', marginBottom: '1rem' }}>
          {!scanning ? (
            <button className="btn btn-emergency" onClick={startCamera}>
              <Camera size={18} /> Start Camera Scanner
            </button>
          ) : (
            <button className="btn btn-outline" onClick={stopCamera}>
              Stop Camera
            </button>
          )}

          <label className="btn btn-outline" style={{ cursor: 'pointer' }}>
            <Upload size={18} /> Upload QR Image
            <input type="file" accept="image/*" hidden onChange={handleImageUpload} />
          </label>

          <button className="btn btn-primary" onClick={() => navigate(`/sos/${demoProfileId}`)}>
            Demo Emergency View <ArrowRight size={17} />
          </button>

          {hospitalToken && (
            <button className="btn btn-outline" onClick={() => navigate('/hospital/dashboard')}>
              Hospital Scanner
            </button>
          )}
        </div>

        {scanning && (
          <div style={{ position: 'relative', borderRadius: '14px', overflow: 'hidden', background: '#000', marginBottom: '1rem' }}>
            <video ref={videoRef} playsInline muted style={{ width: '100%', display: 'block', maxHeight: '360px', objectFit: 'cover' }} />
            <canvas ref={canvasRef} style={{ display: 'none' }} />
          </div>
        )}

        {offlineCard && (
          <div
            style={{
              background: '#0f172a',
              color: '#f8fafc',
              borderRadius: '16px',
              padding: '1.2rem',
              border: '2px solid #ef4444',
              marginBottom: '1rem'
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.75rem', gap: '0.75rem' }}>
              <div>
                <div style={{ fontSize: '0.75rem', fontWeight: 800, color: '#fca5a5', display: 'flex', alignItems: 'center', gap: '0.35rem' }}>
                  <WifiOff size={14} /> MINIMAL OFFLINE EMERGENCY ID
                </div>
                <h3 style={{ margin: '0.2rem 0 0', fontSize: '1.45rem' }}>{offlineCard.patient_name}</h3>
                <div style={{ color: '#cbd5e1', fontSize: '0.9rem' }}>Age: {offlineCard.age}</div>
              </div>
              <div className="blood-badge" style={{ minWidth: '72px', minHeight: '72px' }}>
                <span className="blood-badge-label">BLOOD</span>
                <span className="blood-badge-val" style={{ fontSize: '1.65rem' }}>{offlineCard.blood_group}</span>
              </div>
            </div>

            <div style={{ background: '#1e293b', padding: '0.7rem 0.85rem', borderRadius: '10px', marginBottom: '0.7rem', fontSize: '0.88rem', color: '#93c5fd', display: 'flex', alignItems: 'center', gap: '0.45rem' }}>
              <ShieldCheck size={16} /> Sensitive allergies, medications &amp; medical files are locked (Hospital ID required online).
            </div>

            {offlineSmsHref && (
              <a href={offlineSmsHref} className="btn btn-emergency btn-full" style={{ marginBottom: '0.75rem' }}>
                <MessageSquare size={18} /> Send Offline SOS SMS with Scan Location
              </a>
            )}

            <div style={{ display: 'grid', gap: '0.55rem' }}>
              {(offlineCard.contacts || []).map((c, idx) => (
                <div
                  key={idx}
                  style={{
                    background: '#052e16',
                    padding: '0.75rem 0.85rem',
                    borderRadius: '10px',
                    border: '1px solid #22c55e',
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    flexWrap: 'wrap',
                    gap: '0.6rem'
                  }}
                >
                  <div>
                    <div style={{ fontSize: '0.74rem', color: '#86efac', fontWeight: 700 }}>
                      PRIORITY CONTACT #{idx + 1}
                    </div>
                    <strong>{c.name}</strong>
                    {c.phone_number ? ` — ${c.phone_number}` : ''}
                  </div>
                  {c.phone_number && (
                    <a href={`tel:${c.phone_number}`} className="btn btn-success btn-sm">
                      <PhoneCall size={15} /> Call Now
                    </a>
                  )}
                </div>
              ))}
            </div>
          </div>
        )}

        {decodedText && !offlineCard && (
          <div className="alert-box alert-warn" style={{ marginBottom: '1rem', flexDirection: 'column' }}>
            <strong>Decoded QR Payload:</strong>
            <pre style={{ margin: 0, whiteSpace: 'pre-wrap', fontSize: '0.85rem' }}>{decodedText}</pre>
          </div>
        )}

        <div className="field" style={{ marginTop: '0.75rem' }}>
          <label>Or Paste QR Text / JSON / URL Manually</label>
          <div style={{ display: 'flex', gap: '0.5rem' }}>
            <input
              className="input"
              placeholder="Paste QR text, JSON, or URL"
              value={manualInput}
              onChange={(e) => setManualInput(e.target.value)}
            />
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => handleQrPayload(manualInput.trim())}
              disabled={!manualInput.trim()}
            >
              Decode
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
