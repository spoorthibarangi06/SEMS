import React, { useEffect, useRef, useState } from 'react';
import jsQR from 'jsqr';
import {
  Building2,
  Camera,
  Upload,
  Search,
  MapPin,
  ExternalLink,
  AlertTriangle,
  Pill,
  FileText,
  PhoneCall,
  MessageSquare,
  Download,
  History,
  ShieldCheck,
  RefreshCw,
  LogOut
} from 'lucide-react';
import { captureCurrentPosition, buildSmsUri, buildClientSosMessage } from '../utils/sosDispatcher.js';
import { openProtectedMedicalFile, formatBytes } from '../utils/fileHelper.js';

function extractUuidFromInput(raw) {
  const str = String(raw || '').trim();
  const match = str.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i);
  return match ? match[0] : str;
}

export default function HospitalDashboardPage({
  hospitalToken,
  hospital,
  onHospitalLogout,
  demoProfileId
}) {
  const [tab, setTab] = useState('lookup'); // 'lookup' | 'logs'
  const [lookupInput, setLookupInput] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const [scanLocation, setScanLocation] = useState({
    latitude: null,
    longitude: null,
    accuracy: null,
    status: 'capturing'
  });

  const [unlockedRecord, setUnlockedRecord] = useState(null);
  const [logs, setLogs] = useState([]);

  const videoRef = useRef(null);
  const canvasRef = useRef(null);
  const streamRef = useRef(null);
  const rafRef = useRef(null);
  const [scanning, setScanning] = useState(false);

  async function refreshLocation() {
    const pos = await captureCurrentPosition(5000);
    setScanLocation(pos);
    return pos;
  }

  useEffect(() => {
    refreshLocation();
    return () => stopCamera();
  }, []);

  useEffect(() => {
    if (tab === 'logs') fetchAuditLogs();
  }, [tab]);

  function stopCamera() {
    if (rafRef.current) cancelAnimationFrame(rafRef.current);
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    setScanning(false);
  }

  async function fetchAuditLogs() {
    try {
      const resp = await fetch('/api/hospital/logs', {
        headers: { Authorization: `Bearer ${hospitalToken}` }
      });
      if (resp.status === 401) {
        onHospitalLogout();
        return;
      }
      const data = await resp.json();
      setLogs(data.logs || []);
    } catch (err) {
      setError(err.message);
    }
  }

  async function unlockPatientRecord(rawIdOrQr, accessMethod = 'hospital_dashboard_lookup') {
    const patientUuid = extractUuidFromInput(rawIdOrQr);
    if (!patientUuid) {
      setError('Enter a valid Patient UUID or scan a SEMS QR code.');
      return;
    }
    setError('');
    setLoading(true);
    try {
      // Mandatory live GPS capture on every hospital scan or lookup
      const pos = await refreshLocation();

      const resp = await fetch(`/api/hospital/patient/${encodeURIComponent(patientUuid)}/unlock`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${hospitalToken}`
        },
        body: JSON.stringify({
          latitude: pos.latitude,
          longitude: pos.longitude,
          accuracy: pos.accuracy,
          access_method: accessMethod,
          trigger_sos: true
        })
      });

      if (resp.status === 401) {
        onHospitalLogout();
        return;
      }
      const data = await resp.json();
      if (!resp.ok) throw new Error(data.error || 'Failed to unlock patient record');

      setUnlockedRecord(data);
      setLookupInput(patientUuid);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }

  async function startCamera() {
    setError('');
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
      setError(`Camera access failed (${err.message}). Upload a QR image or enter Patient UUID.`);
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
        stopCamera();
        unlockPatientRecord(code.data, 'hospital_qr_scan');
        return;
      }
    }
    rafRef.current = requestAnimationFrame(scanFrame);
  }

  function handleQrImageUpload(e) {
    const file = e.target.files?.[0];
    if (!file) return;
    setError('');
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
        unlockPatientRecord(code.data, 'hospital_qr_scan');
      } else {
        setError('No readable QR code found in the uploaded image.');
      }
    };
    img.src = URL.createObjectURL(file);
  }

  async function handleOpenMedicalFile(file) {
    try {
      await openProtectedMedicalFile(
        `/api/hospital/patient/${unlockedRecord.patient.id}/files/${file.file_id}`,
        hospitalToken,
        file.file_name
      );
    } catch (err) {
      setError(err.message);
    }
  }

  if (!hospital) return null;

  const hasScanCoords = scanLocation.latitude !== null && scanLocation.longitude !== null;
  const scanMapUrl = hasScanCoords
    ? `https://maps.google.com/?q=${scanLocation.latitude},${scanLocation.longitude}`
    : null;

  return (
    <div className="container">
      {/* Hospital Header */}
      <div
        className="card"
        style={{
          marginBottom: '1.25rem',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          flexWrap: 'wrap',
          gap: '1rem',
          borderLeft: '6px solid #1d4ed8'
        }}
      >
        <div>
          <div style={{ fontSize: '0.78rem', fontWeight: 800, color: '#1d4ed8', textTransform: 'uppercase', display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
            <Building2 size={15} /> Verified Hospital Dashboard
          </div>
          <h2 style={{ margin: '0.15rem 0' }}>{hospital.hospital_name}</h2>
          <div style={{ fontSize: '0.88rem', color: 'var(--text-muted)' }}>
            Hospital ID: <strong style={{ color: '#1d4ed8' }}><code>{hospital.hospital_id}</code></strong>
            {hospital.license_number ? ` • License: ${hospital.license_number}` : ''}
            {hospital.phone ? ` • ER Phone: ${hospital.phone}` : ''}
          </div>
        </div>

        <button className="btn btn-outline btn-sm" onClick={onHospitalLogout}>
          <LogOut size={16} /> Hospital Sign Out
        </button>
      </div>

      {/* Mandatory Live Scan Location Bar */}
      <div className="alert-box alert-warn" style={{ marginBottom: '1.25rem', justifyContent: 'space-between', flexWrap: 'wrap' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
          <MapPin size={18} />
          {hasScanCoords ? (
            <span>
              <strong>Active Hospital Scan GPS:</strong> {scanLocation.latitude.toFixed(5)},{' '}
              {scanLocation.longitude.toFixed(5)}
              {scanLocation.accuracy ? ` (±${Math.round(scanLocation.accuracy)}m)` : ''} &mdash;{' '}
              <a href={scanMapUrl} target="_blank" rel="noreferrer" style={{ textDecoration: 'underline', color: '#1d4ed8' }}>
                Open Google Maps <ExternalLink size={12} />
              </a>
            </span>
          ) : (
            <span>
              <strong>Scan Location Status:</strong>{' '}
              {scanLocation.status === 'capturing'
                ? 'Requesting GPS location...'
                : `location_unavailable (${scanLocation.status}) — Access logs will record location_unavailable`}
            </span>
          )}
        </div>
        <button type="button" className="btn btn-outline btn-sm" onClick={refreshLocation}>
          <RefreshCw size={14} /> Refresh GPS
        </button>
      </div>

      <div className="tabs" style={{ marginBottom: '1.25rem' }}>
        <button className={`tab ${tab === 'lookup' ? 'active' : ''}`} onClick={() => setTab('lookup')}>
          <Search size={16} /> Scan QR / Unlock Patient Record
        </button>
        <button className={`tab ${tab === 'logs' ? 'active' : ''}`} onClick={() => setTab('logs')}>
          <History size={16} /> Patient Access Audit Log
        </button>
      </div>

      {error && (
        <div className="alert-box alert-error" style={{ marginBottom: '1rem' }}>
          <span>{error}</span>
        </div>
      )}

      {tab === 'lookup' && (
        <div style={{ display: 'grid', gap: '1.25rem' }}>
          <div className="card">
            <h3 style={{ marginTop: 0 }}>Scan Patient QR or Enter Patient UUID</h3>
            <p style={{ color: 'var(--text-muted)', fontSize: '0.9rem', marginTop: 0 }}>
              Every hospital scan/lookup automatically captures GPS coordinates, triggers SOS notification logs with role{' '}
              <code>hospital</code>, and records an entry in the Patient Access Audit Log.
            </p>

            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.65rem', marginBottom: '1rem' }}>
              {!scanning ? (
                <button type="button" className="btn btn-primary" style={{ background: '#1d4ed8' }} onClick={startCamera}>
                  <Camera size={18} /> Scan Patient QR
                </button>
              ) : (
                <button type="button" className="btn btn-outline" onClick={stopCamera}>
                  Stop Camera
                </button>
              )}

              <label className="btn btn-outline" style={{ cursor: 'pointer' }}>
                <Upload size={18} /> Upload QR Image
                <input type="file" accept="image/*" hidden onChange={handleQrImageUpload} />
              </label>

              {demoProfileId && (
                <button
                  type="button"
                  className="btn btn-outline"
                  onClick={() => unlockPatientRecord(demoProfileId, 'hospital_dashboard_lookup')}
                >
                  Unlock Demo Patient
                </button>
              )}
            </div>

            {scanning && (
              <div style={{ borderRadius: '14px', overflow: 'hidden', background: '#000', marginBottom: '1rem' }}>
                <video ref={videoRef} playsInline muted style={{ width: '100%', maxHeight: '340px', objectFit: 'cover', display: 'block' }} />
                <canvas ref={canvasRef} style={{ display: 'none' }} />
              </div>
            )}

            <form
              onSubmit={(e) => {
                e.preventDefault();
                unlockPatientRecord(lookupInput, 'hospital_dashboard_lookup');
              }}
              style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}
            >
              <input
                className="input"
                style={{ flex: 1, minWidth: '240px' }}
                placeholder="Paste Patient UUID or QR URL (e.g. 9f4c2b8a-3e1d-...)"
                value={lookupInput}
                onChange={(e) => setLookupInput(e.target.value)}
              />
              <button className="btn btn-emergency" disabled={loading || !lookupInput.trim()}>
                <ShieldCheck size={18} />
                {loading ? 'Decrypting...' : 'Unlock Full Medical Record'}
              </button>
            </form>
          </div>

          {unlockedRecord?.patient && (
            <div className="card" style={{ border: '2px solid #1d4ed8' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '1rem', marginBottom: '1rem' }}>
                <div>
                  <span className="chip chip-info" style={{ marginBottom: '0.4rem' }}>
                    DECRYPTED HOSPITAL RECORD • LOGGED BY {unlockedRecord.hospital?.hospital_id}
                  </span>
                  <h2 style={{ margin: '0.15rem 0' }}>{unlockedRecord.patient.full_name}</h2>
                  <div style={{ color: 'var(--text-muted)', fontSize: '0.92rem' }}>
                    Age: {unlockedRecord.patient.age || 'N/A'}
                    {unlockedRecord.patient.gender ? ` • ${unlockedRecord.patient.gender}` : ''}
                    {unlockedRecord.patient.phone ? ` • Patient Phone: ${unlockedRecord.patient.phone}` : ''}
                  </div>
                </div>
                <div className="blood-badge" style={{ border: '2px solid #dc2626' }}>
                  <span className="blood-badge-label">BLOOD</span>
                  <span className="blood-badge-val">{unlockedRecord.patient.blood_group || '?'}</span>
                </div>
              </div>

              {unlockedRecord.access_log && (
                <div className="alert-box alert-success" style={{ marginBottom: '1rem' }}>
                  <MapPin size={18} />
                  <span>
                    Audit Logged ({new Date(unlockedRecord.access_log.accessed_at).toLocaleString()}) &mdash;{' '}
                    {unlockedRecord.access_log.latitude !== null && unlockedRecord.access_log.longitude !== null ? (
                      <>
                        GPS: {unlockedRecord.access_log.latitude.toFixed(5)},{' '}
                        {unlockedRecord.access_log.longitude.toFixed(5)}{' '}
                        {unlockedRecord.access_log.maps_url && (
                          <a href={unlockedRecord.access_log.maps_url} target="_blank" rel="noreferrer" style={{ textDecoration: 'underline' }}>
                            Open Maps
                          </a>
                        )}
                      </>
                    ) : (
                      'location_unavailable'
                    )}
                    {unlockedRecord.sos_alert && ` • Auto-SOS Status: ${unlockedRecord.sos_alert.sms_status}`}
                  </span>
                </div>
              )}

              <div className="form-grid" style={{ marginBottom: '1rem' }}>
                <div style={{ background: '#fef2f2', border: '1px solid #fecaca', borderRadius: '12px', padding: '0.9rem' }}>
                  <div style={{ fontWeight: 800, color: '#991b1b', display: 'flex', alignItems: 'center', gap: '0.4rem', marginBottom: '0.45rem' }}>
                    <AlertTriangle size={17} /> Known Allergies
                  </div>
                  {unlockedRecord.patient.allergies?.length ? (
                    <div className="chip-list">
                      {unlockedRecord.patient.allergies.map((a, i) => (
                        <span key={i} className="chip chip-danger">{a}</span>
                      ))}
                    </div>
                  ) : (
                    <span style={{ color: 'var(--text-muted)' }}>None listed</span>
                  )}
                </div>

                <div style={{ background: '#fffbeb', border: '1px solid #fde68a', borderRadius: '12px', padding: '0.9rem' }}>
                  <div style={{ fontWeight: 800, color: '#92400e', marginBottom: '0.45rem' }}>
                    Chronic Conditions
                  </div>
                  {unlockedRecord.patient.chronic_conditions?.length ? (
                    <div className="chip-list">
                      {unlockedRecord.patient.chronic_conditions.map((c, i) => (
                        <span key={i} className="chip chip-warn">{c}</span>
                      ))}
                    </div>
                  ) : (
                    <span style={{ color: 'var(--text-muted)' }}>None listed</span>
                  )}
                </div>
              </div>

              <div style={{ background: 'var(--surface-muted)', borderRadius: '12px', padding: '0.9rem', marginBottom: '1rem' }}>
                <div style={{ fontWeight: 800, display: 'flex', alignItems: 'center', gap: '0.4rem', marginBottom: '0.4rem' }}>
                  <Pill size={17} color="#1d4ed8" /> Current Medications &amp; Emergency Instructions
                </div>
                {unlockedRecord.patient.medications?.length ? (
                  <ul style={{ margin: '0 0 0.5rem', paddingLeft: '1.2rem' }}>
                    {unlockedRecord.patient.medications.map((m, i) => (
                      <li key={i}>{m}</li>
                    ))}
                  </ul>
                ) : (
                  <p style={{ margin: '0 0 0.5rem', color: 'var(--text-muted)' }}>No medications listed</p>
                )}
                <p style={{ margin: 0 }}>
                  <strong>Notes:</strong> {unlockedRecord.patient.medical_notes || 'No notes provided.'}
                </p>
              </div>

              {/* Encrypted Medical Files */}
              <div style={{ marginBottom: '1rem' }}>
                <h4 style={{ margin: '0 0 0.5rem', display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
                  <FileText size={17} color="#1d4ed8" /> Encrypted Medical Files ({unlockedRecord.medical_files?.length || 0})
                </h4>
                {unlockedRecord.medical_files?.length ? (
                  <div style={{ display: 'grid', gap: '0.5rem' }}>
                    {unlockedRecord.medical_files.map((f) => (
                      <div
                        key={f.file_id}
                        style={{
                          display: 'flex',
                          justifyContent: 'space-between',
                          alignItems: 'center',
                          padding: '0.7rem 0.9rem',
                          border: '1px solid var(--border)',
                          borderRadius: '10px',
                          background: 'var(--bg)'
                        }}
                      >
                        <div>
                          <strong>{f.file_name}</strong>
                          <div style={{ fontSize: '0.8rem', color: 'var(--text-muted)' }}>
                            {f.mime_type} &bull; {formatBytes(f.size_bytes)} &bull; Uploaded {new Date(f.uploaded_at).toLocaleDateString()}
                          </div>
                        </div>
                        <button type="button" className="btn btn-primary btn-sm" onClick={() => handleOpenMedicalFile(f)}>
                          <Download size={15} /> View / Download
                        </button>
                      </div>
                    ))}
                  </div>
                ) : (
                  <p style={{ margin: 0, color: 'var(--text-muted)', fontSize: '0.9rem' }}>
                    No medical files uploaded by this patient.
                  </p>
                )}
              </div>

              {/* All Emergency Contacts */}
              <div>
                <h4 style={{ margin: '0 0 0.5rem' }}>
                  All Emergency Contacts ({unlockedRecord.patient.emergency_contacts?.length || 0})
                </h4>
                <div style={{ display: 'grid', gap: '0.5rem' }}>
                  {(unlockedRecord.patient.emergency_contacts || []).map((c, idx) => {
                    const smsBody = buildClientSosMessage({
                      profile: unlockedRecord.patient,
                      latitude: scanLocation.latitude,
                      longitude: scanLocation.longitude,
                      accuracy: scanLocation.accuracy,
                      mode: 'online_api',
                      scannerRole: 'hospital',
                      timestamp: new Date().toISOString()
                    });
                    const smsHref = buildSmsUri([c], smsBody);
                    return (
                      <div
                        key={c.contact_id}
                        style={{
                          display: 'flex',
                          justifyContent: 'space-between',
                          alignItems: 'center',
                          flexWrap: 'wrap',
                          gap: '0.5rem',
                          padding: '0.75rem 0.9rem',
                          border: '1px solid var(--border)',
                          borderRadius: '10px'
                        }}
                      >
                        <div>
                          <strong>#{idx + 1} {c.name}</strong> ({c.relationship}) &mdash; {c.phone_number}
                        </div>
                        <div style={{ display: 'flex', gap: '0.45rem' }}>
                          <a href={`tel:${c.phone_number}`} className="btn btn-success btn-sm">
                            <PhoneCall size={15} /> Call
                          </a>
                          {smsHref && (
                            <a href={smsHref} className="btn btn-outline btn-sm">
                              <MessageSquare size={15} /> SMS
                            </a>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      {tab === 'logs' && (
        <div className="card">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '1rem' }}>
            <h3 style={{ margin: 0 }}>Patient Access Audit Log</h3>
            <button type="button" className="btn btn-outline btn-sm" onClick={fetchAuditLogs}>
              Refresh
            </button>
          </div>
          {logs.length === 0 ? (
            <p style={{ color: 'var(--text-muted)' }}>No patient records unlocked yet by {hospital.hospital_id}.</p>
          ) : (
            <div style={{ display: 'grid', gap: '0.7rem' }}>
              {logs.map((log) => (
                <div
                  key={log.log_id}
                  style={{
                    border: '1px solid var(--border)',
                    borderRadius: '12px',
                    padding: '0.85rem',
                    background: 'var(--bg)'
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: '0.5rem' }}>
                    <strong>{log.patient_name || log.user_id}</strong>
                    <span className="chip chip-info">{log.access_method}</span>
                  </div>
                  <div style={{ fontSize: '0.85rem', color: 'var(--text-muted)', marginTop: '0.3rem' }}>
                    Patient UUID: <code>{log.user_id}</code> &bull; {new Date(log.accessed_at).toLocaleString()}
                  </div>
                  <div style={{ fontSize: '0.86rem', marginTop: '0.3rem' }}>
                    Location:{' '}
                    {log.latitude !== null && log.longitude !== null ? (
                      <a href={log.maps_url} target="_blank" rel="noreferrer" style={{ color: '#1d4ed8', textDecoration: 'underline' }}>
                        {log.latitude.toFixed(5)}, {log.longitude.toFixed(5)} (Open Maps)
                      </a>
                    ) : (
                      <span style={{ color: '#b45309' }}>location_unavailable</span>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
