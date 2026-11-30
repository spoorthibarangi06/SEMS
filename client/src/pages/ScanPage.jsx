import React, { useEffect, useRef, useState } from 'react';
import jsQR from 'jsqr';
import {
  Camera,
  Upload,
  QrCode,
  ArrowRight,
  AlertCircle,
  PhoneCall,
  AlertTriangle,
  WifiOff
} from 'lucide-react';

function parseOfflinePayloadLocally(rawText) {
  const trimmed = String(rawText || '').trim();
  if (!trimmed) return null;

  // 1) Structured JSON payload
  if (trimmed.startsWith('{')) {
    try {
      const obj = JSON.parse(trimmed);
      if (obj.type === 'SEMS_EMERGENCY_MEDICAL_ID' || obj.patient_name) {
        return {
          patient_name: obj.patient_name || 'Unknown',
          age: obj.age || 'Not specified',
          blood_group: obj.blood_group || 'Unknown',
          allergies: Array.isArray(obj.allergies) ? obj.allergies.join(', ') : obj.allergies || 'None listed',
          medical_conditions: Array.isArray(obj.medical_conditions)
            ? obj.medical_conditions.join(', ')
            : obj.medical_conditions || 'None listed',
          current_medications: Array.isArray(obj.current_medications)
            ? obj.current_medications.join(', ')
            : obj.current_medications || 'None listed',
          emergency_contact_name: obj.emergency_contact_name || 'Not set',
          emergency_contact_number: obj.emergency_contact_number || '',
          emergency_instructions: obj.emergency_instructions || 'None listed'
        };
      }
    } catch {
      // fall through
    }
  }

  // 2) Structured Text payload
  if (trimmed.includes('EMERGENCY MEDICAL ID')) {
    const getField = (prefixes) => {
      for (const prefix of prefixes) {
        const line = trimmed.split('\n').find((l) => l.startsWith(`${prefix}:`));
        if (line) return line.slice(prefix.length + 1).trim();
      }
      return '';
    };
    return {
      patient_name: getField(['Patient Name', 'Name']) || 'Unknown',
      age: getField(['Age']) || 'Not specified',
      blood_group: getField(['Blood Group', 'Blood']) || 'Unknown',
      allergies: getField(['Allergies']) || 'None listed',
      medical_conditions: getField(['Medical Conditions', 'Conditions']) || 'None listed',
      current_medications: getField(['Current Medications', 'Meds']) || 'None listed',
      emergency_contact_name: getField(['Emergency Contact Name', 'ICE Call', 'ICE']) || 'Not set',
      emergency_contact_number:
        getField(['Emergency Contact Number']) ||
        ((getField(['ICE Call', 'ICE']).match(/([+\d][\d\s-]{6,})/) || [])[1] || '').replace(/\s+/g, ''),
      emergency_instructions: getField(['Emergency Instructions', 'Notes']) || 'None listed'
    };
  }

  // 3) vCard 3.0 payload
  if (trimmed.includes('BEGIN:VCARD')) {
    const lines = trimmed.split(/\r?\n/);
    const fnLine = lines.find((l) => l.startsWith('FN:'))?.slice(3) || 'Emergency Contact';
    const telLine = lines.find((l) => l.startsWith('TEL'))?.split(':')[1] || '';
    const noteLine = lines.find((l) => l.startsWith('NOTE:'))?.slice(5) || '';
    return {
      patient_name: fnLine.replace(/^ICE\s*-\s*/i, ''),
      age: 'See notes',
      blood_group: (fnLine.match(/\(([^)]+)\)/) || [])[1] || 'See notes',
      allergies: noteLine,
      medical_conditions: 'Included in offline vCard details',
      current_medications: 'Included in offline vCard details',
      emergency_contact_name: fnLine,
      emergency_contact_number: telLine,
      emergency_instructions: noteLine
    };
  }

  return null;
}

export default function ScanPage({ navigate, demoProfileId }) {
  const videoRef = useRef(null);
  const canvasRef = useRef(null);
  const streamRef = useRef(null);
  const rafRef = useRef(null);

  const [scanning, setScanning] = useState(false);
  const [error, setError] = useState('');
  const [decodedText, setDecodedText] = useState('');
  const [offlineCard, setOfflineCard] = useState(null);
  const [manualInput, setManualInput] = useState('');

  useEffect(() => {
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

  function handleQrPayload(rawText) {
    if (!rawText) return;
    setDecodedText(rawText);
    stopCamera();

    const urlMatch = rawText.match(/\/sos\/([a-f0-9-]{8,})(#d=[A-Za-z0-9\-_]+)?/i);

    // If online and the QR includes a /sos/<uuid> link (including Dual-Mode Offline+Online QR),
    // automatically open the full interactive Emergency View (Auto-SOS, Location, Call, SMS, Voice Assistant)
    if (navigator.onLine && urlMatch) {
      navigate(`/sos/${urlMatch[1]}${urlMatch[2] || ''}`);
      return;
    }

    // If offline (or no URL in QR): decode structured Text / JSON / vCard locally with ZERO network calls
    const parsedOffline = parseOfflinePayloadLocally(rawText);
    if (parsedOffline) {
      setOfflineCard(parsedOffline);
      return;
    }

    // Offline SMSTO QR
    if (rawText.startsWith('SMSTO:')) {
      const parts = rawText.slice(6).split(':');
      const phone = parts.shift();
      const body = parts.join(':');
      setOfflineCard({
        patient_name: 'Emergency SMS Alert',
        age: '-',
        blood_group: 'SOS',
        allergies: body,
        medical_conditions: '-',
        current_medications: '-',
        emergency_contact_name: 'Emergency Contact',
        emergency_contact_number: phone,
        emergency_instructions: body
      });
      return;
    }

    // Fallback URL navigation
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

  return (
    <div className="container-narrow" style={{ paddingTop: '1.5rem' }}>
      <div className="card">
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', marginBottom: '0.5rem' }}>
          <QrCode size={24} color="#dc2626" />
          <h2 style={{ margin: 0 }}>Scan Emergency QR Code (Works Offline)</h2>
        </div>
        <p style={{ margin: '0 0 1.1rem', color: 'var(--text-muted)', fontSize: '0.92rem' }}>
          Decodes Offline Structured Text, JSON, vCard, and SEMS URL QR codes locally with zero internet or backend
          dependency.
        </p>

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
            Open Demo Emergency View <ArrowRight size={17} />
          </button>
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
                  <WifiOff size={14} /> OFFLINE QR MEDICAL DATA (ZERO NETWORK)
                </div>
                <h3 style={{ margin: '0.2rem 0 0', fontSize: '1.45rem' }}>{offlineCard.patient_name}</h3>
                <div style={{ color: '#cbd5e1', fontSize: '0.9rem' }}>Age: {offlineCard.age}</div>
              </div>
              <div className="blood-badge" style={{ minWidth: '72px', minHeight: '72px' }}>
                <span className="blood-badge-label">BLOOD</span>
                <span className="blood-badge-val" style={{ fontSize: '1.65rem' }}>{offlineCard.blood_group}</span>
              </div>
            </div>

            <div style={{ display: 'grid', gap: '0.55rem', fontSize: '0.94rem' }}>
              <div style={{ background: '#2a1215', padding: '0.65rem 0.8rem', borderRadius: '10px', border: '1px solid #ef4444' }}>
                <strong style={{ color: '#fca5a5', display: 'flex', alignItems: 'center', gap: '0.35rem' }}>
                  <AlertTriangle size={15} /> Allergies:
                </strong>{' '}
                {offlineCard.allergies}
              </div>
              <div style={{ background: '#1e293b', padding: '0.65rem 0.8rem', borderRadius: '10px' }}>
                <strong style={{ color: '#fde68a' }}>Medical Conditions:</strong> {offlineCard.medical_conditions}
              </div>
              <div style={{ background: '#1e293b', padding: '0.65rem 0.8rem', borderRadius: '10px' }}>
                <strong style={{ color: '#93c5fd' }}>Current Medications:</strong> {offlineCard.current_medications}
              </div>
              <div style={{ background: '#1e293b', padding: '0.65rem 0.8rem', borderRadius: '10px' }}>
                <strong style={{ color: '#e2e8f0' }}>Emergency Instructions:</strong> {offlineCard.emergency_instructions}
              </div>
              <div style={{ background: '#052e16', padding: '0.75rem 0.85rem', borderRadius: '10px', border: '1px solid #22c55e', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.6rem' }}>
                <div>
                  <div style={{ fontSize: '0.76rem', color: '#86efac', fontWeight: 700 }}>EMERGENCY CONTACT</div>
                  <strong>{offlineCard.emergency_contact_name}</strong>
                  {offlineCard.emergency_contact_number ? ` — ${offlineCard.emergency_contact_number}` : ''}
                </div>
                {offlineCard.emergency_contact_number && (
                  <a href={`tel:${offlineCard.emergency_contact_number}`} className="btn btn-success btn-sm">
                    <PhoneCall size={15} /> Call Now
                  </a>
                )}
              </div>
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
