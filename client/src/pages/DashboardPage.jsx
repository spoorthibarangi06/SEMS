import React, { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import {
  User,
  Users,
  QrCode,
  BellRing,
  Save,
  Plus,
  Trash2,
  ArrowUp,
  ArrowDown,
  Download,
  ExternalLink,
  CheckCircle2,
  CreditCard,
  KeyRound,
  Smartphone,
  ShieldCheck,
  Edit3,
  FileText,
  Upload,
  History
} from 'lucide-react';
import {
  exportStandardQrPng,
  exportStandardQrPdf,
  exportDualQrPng,
  exportDualQrPdf,
  exportWalletCardPng,
  exportWalletCardPdf,
  exportKeychainTagPng,
  exportLockscreenWallpaperPng,
  renderWalletCardCanvas,
  renderKeychainTagCanvas
} from '../utils/qrExports.js';
import { cacheEmergencyProfile } from '../utils/offlineDb.js';
import { openProtectedMedicalFile, formatBytes } from '../utils/fileHelper.js';

const BLOOD_GROUPS = ['A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-'];

export default function DashboardPage({ token, profile, setProfile, onLogout, navigate }) {
  const [tab, setTab] = useState('profile'); // 'profile' | 'contacts' | 'files' | 'qr' | 'alerts'
  const [statusMsg, setStatusMsg] = useState('');
  const [errorMsg, setErrorMsg] = useState('');
  const [saving, setSaving] = useState(false);

  // Profile form state
  const [fullName, setFullName] = useState(profile?.full_name || '');
  const [age, setAge] = useState(profile?.age || '');
  const [gender, setGender] = useState(profile?.gender || '');
  const [phone, setPhone] = useState(profile?.phone || '');
  const [photoUrl, setPhotoUrl] = useState(profile?.photo_url || '');
  const [bloodGroup, setBloodGroup] = useState(profile?.blood_group || 'O+');
  const [allergiesText, setAllergiesText] = useState((profile?.allergies || []).join(', '));
  const [conditionsText, setConditionsText] = useState((profile?.chronic_conditions || []).join(', '));
  const [medsText, setMedsText] = useState((profile?.medications || []).join('\n'));
  const [medicalNotes, setMedicalNotes] = useState(profile?.medical_notes || '');
  const [autoSos, setAutoSos] = useState(profile?.auto_sos_on_scan !== false);

  // Contacts form state
  const [contactName, setContactName] = useState('');
  const [contactRel, setContactRel] = useState('');
  const [contactPhone, setContactPhone] = useState('');
  const [editingContactId, setEditingContactId] = useState(null);

  // QR state (default to 'smart' so one QR works BOTH offline AND online)
  const [qrData, setQrData] = useState(null);
  const [qrPayloadType, setQrPayloadType] = useState('smart'); // 'smart' | 'primary' | 'offline' | 'json' | 'vcard' | 'sms' | 'hybrid'
  const [customOrigin, setCustomOrigin] = useState('');
  const [fallbackQrImg, setFallbackQrImg] = useState('');
  const [walletPreview, setWalletPreview] = useState('');
  const [keychainPreview, setKeychainPreview] = useState('');

  // Alerts history, encrypted files & hospital access logs
  const [alerts, setAlerts] = useState([]);
  const [medicalFiles, setMedicalFiles] = useState([]);
  const [accessLogs, setAccessLogs] = useState([]);
  const [uploadingFile, setUploadingFile] = useState(false);

  useEffect(() => {
    if (!profile) return;
    setFullName(profile.full_name || '');
    setAge(profile.age || '');
    setGender(profile.gender || '');
    setPhone(profile.phone || '');
    setPhotoUrl(profile.photo_url || '');
    setBloodGroup(profile.blood_group || '');
    setAllergiesText((profile.allergies || []).join(', '));
    setConditionsText((profile.chronic_conditions || []).join(', '));
    setMedsText((profile.medications || []).join('\n'));
    setMedicalNotes(profile.medical_notes || '');
    setAutoSos(profile.auto_sos_on_scan !== false);
    cacheEmergencyProfile(profile);
  }, [profile]);

  useEffect(() => {
    if (tab === 'qr') fetchQrData();
    if (tab === 'alerts') fetchAlerts();
    if (tab === 'files') {
      fetchMedicalFiles();
      fetchAccessLogs();
    }
  }, [tab, profile?.updated_at]);

  async function apiFetch(url, options = {}) {
    const resp = await fetch(url, {
      ...options,
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
        ...(options.headers || {})
      }
    });
    const data = await resp.json();
    if (!resp.ok) {
      if (resp.status === 401) onLogout();
      throw new Error(data.error || 'Request failed');
    }
    return data;
  }

  async function fetchQrData(originOverride = customOrigin) {
    try {
      const qs = originOverride.trim()
        ? `?origin=${encodeURIComponent(originOverride.trim().replace(/\/+$/, ''))}`
        : '';
      const data = await apiFetch(`/api/qr${qs}`);
      setQrData(data);
      if (!originOverride && data.resolved_origin) {
        setCustomOrigin(data.resolved_origin);
      }
    } catch (err) {
      setErrorMsg(err.message);
    }
  }

  async function fetchAlerts() {
    try {
      const data = await apiFetch('/api/sos/history');
      setAlerts(data.alerts || []);
    } catch (err) {
      setErrorMsg(err.message);
    }
  }

  async function fetchMedicalFiles() {
    try {
      const data = await apiFetch('/api/files');
      setMedicalFiles(data.files || []);
    } catch (err) {
      setErrorMsg(err.message);
    }
  }

  async function fetchAccessLogs() {
    try {
      const data = await apiFetch('/api/profile/access-logs');
      setAccessLogs(data.logs || []);
    } catch (err) {
      setErrorMsg(err.message);
    }
  }

  async function handleMedicalFileUpload(e) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (file.size > 5 * 1024 * 1024) {
      setErrorMsg('File exceeds 5 MB limit.');
      return;
    }
    setErrorMsg('');
    setStatusMsg('');
    setUploadingFile(true);
    try {
      const base64DataUrl = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = () => reject(new Error('Failed to read file'));
        reader.readAsDataURL(file);
      });
      await apiFetch('/api/files', {
        method: 'POST',
        body: JSON.stringify({
          file_name: file.name,
          mime_type: file.type || 'application/pdf',
          content_base64: base64DataUrl
        })
      });
      await fetchMedicalFiles();
      setStatusMsg(`Encrypted "${file.name}" with AES-256-GCM (Hospital-ID protected).`);
    } catch (err) {
      setErrorMsg(err.message);
    } finally {
      setUploadingFile(false);
    }
  }

  async function handleDeleteMedicalFile(fileId) {
    try {
      await apiFetch(`/api/files/${fileId}`, { method: 'DELETE' });
      setMedicalFiles((prev) => prev.filter((f) => f.file_id !== fileId));
    } catch (err) {
      setErrorMsg(err.message);
    }
  }

  const activeQrText = qrData
    ? qrPayloadType === 'smart'
      ? qrData.payloads.smart_dual_text ||
        (qrData.payloads.offline_plain_text && qrData.payloads.primary_url
          ? `${qrData.payloads.primary_url}#\n${qrData.payloads.offline_plain_text}`
          : qrData.payloads.primary_url || '')
      : qrPayloadType === 'primary'
        ? qrData.payloads.primary_url
        : qrPayloadType === 'offline'
          ? qrData.payloads.offline_plain_text
          : qrPayloadType === 'json'
            ? qrData.payloads.offline_json
            : qrPayloadType === 'vcard'
              ? qrData.payloads.offline_vcard
              : qrPayloadType === 'sms'
                ? qrData.payloads.offline_sms_qr
                : qrData.payloads.hybrid_offline_url
    : '';

  const serverQrImg = qrData
    ? qrPayloadType === 'smart'
      ? qrData.qr_images.smart_data_url
      : qrPayloadType === 'primary'
        ? qrData.qr_images.primary_data_url
        : qrPayloadType === 'offline'
          ? qrData.qr_images.offline_data_url
          : qrPayloadType === 'json'
            ? qrData.qr_images.json_data_url
            : qrPayloadType === 'vcard'
              ? qrData.qr_images.vcard_data_url
              : qrPayloadType === 'sms'
                ? qrData.qr_images.sms_data_url
                : qrData.qr_images.hybrid_data_url
    : '';

  const activeQrImg = serverQrImg || fallbackQrImg;

  useEffect(() => {
    if (!activeQrText || serverQrImg) {
      setFallbackQrImg('');
      return;
    }
    QRCode.toDataURL(activeQrText, {
      errorCorrectionLevel: activeQrText.length > 140 ? 'M' : 'H',
      margin: 3,
      width: 640
    })
      .then(setFallbackQrImg)
      .catch(() => {});
  }, [activeQrText, serverQrImg]);

  useEffect(() => {
    if (!activeQrText || !profile || tab !== 'qr') return;
    renderWalletCardCanvas(activeQrText, profile).then((c) => setWalletPreview(c.toDataURL('image/png')));
    renderKeychainTagCanvas(activeQrText, profile).then((c) => setKeychainPreview(c.toDataURL('image/png')));
  }, [activeQrText, profile, tab]);

  async function handleSaveProfile(e) {
    e.preventDefault();
    setSaving(true);
    setStatusMsg('');
    setErrorMsg('');
    try {
      const data = await apiFetch('/api/profile', {
        method: 'PUT',
        body: JSON.stringify({
          full_name: fullName,
          age: Number(age || 0),
          gender,
          phone,
          photo_url: photoUrl,
          blood_group: bloodGroup,
          allergies: allergiesText,
          chronic_conditions: conditionsText,
          medications: medsText,
          medical_notes: medicalNotes,
          auto_sos_on_scan: autoSos
        })
      });
      setProfile(data.profile);
      if (data.qr) setQrData(data.qr);
      await cacheEmergencyProfile(data.profile);
      setStatusMsg('Medical profile saved and offline QR regenerated immediately.');
    } catch (err) {
      setErrorMsg(err.message);
    } finally {
      setSaving(false);
    }
  }

  function handlePhotoUpload(e) {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        const canvas = document.createElement('canvas');
        const maxSide = 320;
        const scale = Math.min(1, maxSide / Math.max(img.width, img.height));
        canvas.width = Math.round(img.width * scale);
        canvas.height = Math.round(img.height * scale);
        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        setPhotoUrl(canvas.toDataURL('image/jpeg', 0.82));
      };
      img.src = String(reader.result);
    };
    reader.readAsDataURL(file);
  }

  async function handleSaveContact(e) {
    e.preventDefault();
    setErrorMsg('');
    setStatusMsg('');
    try {
      const data = editingContactId
        ? await apiFetch(`/api/contacts/${editingContactId}`, {
            method: 'PUT',
            body: JSON.stringify({
              name: contactName,
              relationship: contactRel,
              phone_number: contactPhone
            })
          })
        : await apiFetch('/api/contacts', {
            method: 'POST',
            body: JSON.stringify({
              name: contactName,
              relationship: contactRel,
              phone_number: contactPhone
            })
          });
      setProfile(data.profile);
      if (data.qr) setQrData(data.qr);
      setContactName('');
      setContactRel('');
      setContactPhone('');
      setEditingContactId(null);
      setStatusMsg(editingContactId ? 'Emergency contact updated.' : 'Emergency contact added.');
    } catch (err) {
      setErrorMsg(err.message);
    }
  }

  async function handleDeleteContact(contactId) {
    try {
      const data = await apiFetch(`/api/contacts/${contactId}`, { method: 'DELETE' });
      setProfile(data.profile);
      if (data.qr) setQrData(data.qr);
    } catch (err) {
      setErrorMsg(err.message);
    }
  }

  async function handleMoveContact(index, direction) {
    const list = [...(profile?.emergency_contacts || [])];
    const target = index + direction;
    if (target < 0 || target >= list.length) return;
    [list[index], list[target]] = [list[target], list[index]];
    try {
      const data = await apiFetch('/api/contacts/reorder', {
        method: 'PUT',
        body: JSON.stringify({ contact_ids: list.map((c) => c.contact_id) })
      });
      setProfile(data.profile);
      if (data.qr) setQrData(data.qr);
    } catch (err) {
      setErrorMsg(err.message);
    }
  }

  if (!profile) return null;

  return (
    <div className="container">
      {/* Header summary */}
      <div
        className="card"
        style={{
          marginBottom: '1.25rem',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          flexWrap: 'wrap',
          gap: '1rem'
        }}
      >
        <div>
          <div style={{ fontSize: '0.78rem', fontWeight: 800, color: 'var(--emergency)', textTransform: 'uppercase' }}>
            Patient Medical QR Portal
          </div>
          <h2 style={{ margin: '0.15rem 0' }}>{profile.full_name}</h2>
          <div style={{ fontSize: '0.86rem', color: 'var(--text-muted)' }}>
            UUID: <code>{profile.id}</code> &bull; Blood Group: <strong>{profile.blood_group || 'Not set'}</strong>
          </div>
        </div>

        <div style={{ display: 'flex', gap: '0.6rem', flexWrap: 'wrap' }}>
          <button className="btn btn-emergency btn-sm" onClick={() => navigate(`/sos/${profile.id}`)}>
            <ExternalLink size={16} /> Open Live Emergency Page
          </button>
          <button
            className="btn btn-outline btn-sm"
            onClick={async () => {
              await cacheEmergencyProfile(profile);
              setStatusMsg('Profile cached in device IndexedDB for offline emergency access.');
            }}
          >
            <ShieldCheck size={16} /> Cache Offline
          </button>
        </div>
      </div>

      {/* Navigation Tabs */}
      <div className="tabs" style={{ marginBottom: '1.25rem' }}>
        <button className={`tab ${tab === 'profile' ? 'active' : ''}`} onClick={() => setTab('profile')}>
          <User size={16} /> Medical Profile
        </button>
        <button className={`tab ${tab === 'contacts' ? 'active' : ''}`} onClick={() => setTab('contacts')}>
          <Users size={16} /> Contacts ({profile.emergency_contacts?.length || 0})
        </button>
        <button className={`tab ${tab === 'files' ? 'active' : ''}`} onClick={() => setTab('files')}>
          <FileText size={16} /> Files &amp; Audit
        </button>
        <button className={`tab ${tab === 'qr' ? 'active' : ''}`} onClick={() => setTab('qr')}>
          <QrCode size={16} /> QR Code &amp; Exports
        </button>
        <button className={`tab ${tab === 'alerts' ? 'active' : ''}`} onClick={() => setTab('alerts')}>
          <BellRing size={16} /> SOS &amp; SMS Log
        </button>
      </div>

      {statusMsg && (
        <div className="alert-box alert-success" style={{ marginBottom: '1rem' }}>
          <CheckCircle2 size={18} />
          <span>{statusMsg}</span>
        </div>
      )}
      {errorMsg && (
        <div className="alert-box alert-error" style={{ marginBottom: '1rem' }}>
          <span>{errorMsg}</span>
        </div>
      )}

      {/* TAB 1: MEDICAL PROFILE */}
      {tab === 'profile' && (
        <form className="card" onSubmit={handleSaveProfile} style={{ display: 'grid', gap: '1.1rem' }}>
          <div className="form-grid">
            <div className="field">
              <label>Full Name</label>
              <input className="input" required value={fullName} onChange={(e) => setFullName(e.target.value)} />
            </div>
            <div className="field">
              <label>Age</label>
              <input className="input" type="number" min={0} max={130} value={age} onChange={(e) => setAge(e.target.value)} />
            </div>
            <div className="field">
              <label>Gender</label>
              <select className="select" value={gender} onChange={(e) => setGender(e.target.value)}>
                <option value="">Select</option>
                <option value="Female">Female</option>
                <option value="Male">Male</option>
                <option value="Non-binary">Non-binary</option>
                <option value="Prefer not to say">Prefer not to say</option>
              </select>
            </div>
            <div className="field">
              <label>Blood Group</label>
              <select className="select" value={bloodGroup} onChange={(e) => setBloodGroup(e.target.value)}>
                <option value="">Select Blood Group</option>
                {BLOOD_GROUPS.map((bg) => (
                  <option key={bg} value={bg}>
                    {bg}
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label>Primary Phone (Private Account)</label>
              <input className="input" value={phone} onChange={(e) => setPhone(e.target.value)} />
            </div>
            <div className="field">
              <label>Optional Profile Photo</label>
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem' }}>
                <input type="file" accept="image/*" onChange={handlePhotoUpload} />
                {photoUrl && (
                  <img
                    src={photoUrl}
                    alt="Preview"
                    style={{ width: '42px', height: '42px', borderRadius: '8px', objectFit: 'cover' }}
                  />
                )}
              </div>
            </div>
          </div>

          <div className="field">
            <label>Known Allergies (comma or newline separated)</label>
            <input
              className="input"
              placeholder="e.g. Penicillin (Anaphylaxis), Peanuts, Latex"
              value={allergiesText}
              onChange={(e) => setAllergiesText(e.target.value)}
            />
          </div>

          <div className="field">
            <label>Chronic Conditions (comma or newline separated)</label>
            <input
              className="input"
              placeholder="e.g. Type 1 Diabetes, Asthma, Hypertension"
              value={conditionsText}
              onChange={(e) => setConditionsText(e.target.value)}
            />
          </div>

          <div className="field">
            <label>Current Medications &amp; Dosage Notes (one per line)</label>
            <textarea
              className="textarea"
              placeholder="e.g. Insulin Glargine 18 units nightly&#10;Albuterol Inhaler (PRN)"
              value={medsText}
              onChange={(e) => setMedsText(e.target.value)}
            />
          </div>

          <div className="field">
            <label>General Medical / Emergency Instructions</label>
            <textarea
              className="textarea"
              placeholder="e.g. Carries EpiPen in left pocket. Check blood sugar if unresponsive."
              value={medicalNotes}
              onChange={(e) => setMedicalNotes(e.target.value)}
            />
          </div>

          <label
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: '0.65rem',
              padding: '0.85rem',
              background: 'var(--emergency-soft)',
              borderRadius: '12px',
              border: '1px solid #fecaca',
              fontWeight: 700,
              cursor: 'pointer'
            }}
          >
            <input type="checkbox" checked={autoSos} onChange={(e) => setAutoSos(e.target.checked)} />
            Automatically dispatch SOS SMS &amp; emergency call immediately when QR is scanned (zero manual clicks)
          </label>

          <button className="btn btn-emergency" disabled={saving}>
            <Save size={18} /> {saving ? 'Saving Profile...' : 'Save Medical Profile'}
          </button>
        </form>
      )}

      {/* TAB 2: EMERGENCY CONTACTS */}
      {tab === 'contacts' && (
        <div style={{ display: 'grid', gap: '1.25rem' }}>
          <form className="card" onSubmit={handleSaveContact}>
            <h3 style={{ marginTop: 0 }}>
              {editingContactId ? 'Edit Emergency Contact' : 'Add Emergency Contact (Recommended: 3 to 5)'}
            </h3>
            <div className="form-grid" style={{ marginBottom: '1rem' }}>
              <div className="field">
                <label>Contact Name</label>
                <input
                  className="input"
                  required
                  placeholder="e.g. Priya Sharma"
                  value={contactName}
                  onChange={(e) => setContactName(e.target.value)}
                />
              </div>
              <div className="field">
                <label>Relationship</label>
                <input
                  className="input"
                  required
                  placeholder="e.g. Spouse, Parent, Doctor"
                  value={contactRel}
                  onChange={(e) => setContactRel(e.target.value)}
                />
              </div>
              <div className="field">
                <label>Phone Number (with country code)</label>
                <input
                  className="input"
                  required
                  placeholder="+919876500001"
                  value={contactPhone}
                  onChange={(e) => setContactPhone(e.target.value)}
                />
              </div>
            </div>
            <div style={{ display: 'flex', gap: '0.6rem' }}>
              <button className="btn btn-emergency">
                <Plus size={18} /> {editingContactId ? 'Update Contact' : 'Add Contact'}
              </button>
              {editingContactId && (
                <button
                  type="button"
                  className="btn btn-outline"
                  onClick={() => {
                    setEditingContactId(null);
                    setContactName('');
                    setContactRel('');
                    setContactPhone('');
                  }}
                >
                  Cancel
                </button>
              )}
            </div>
          </form>

          <div className="card">
            <h3 style={{ marginTop: 0 }}>Priority Emergency Contact List</h3>
            {profile.emergency_contacts?.length === 0 ? (
              <p style={{ color: 'var(--text-muted)' }}>No emergency contacts added yet.</p>
            ) : (
              <div style={{ display: 'grid', gap: '0.65rem' }}>
                {profile.emergency_contacts.map((c, idx) => (
                  <div
                    key={c.contact_id}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      flexWrap: 'wrap',
                      gap: '0.75rem',
                      padding: '0.85rem',
                      borderRadius: '12px',
                      border: '1px solid var(--border)',
                      background: 'var(--bg)'
                    }}
                  >
                    <div>
                      <div style={{ fontWeight: 800 }}>
                        #{idx + 1} {c.name}{' '}
                        <span className="chip chip-info" style={{ fontSize: '0.75rem', marginLeft: '0.35rem' }}>
                          {c.relationship}
                        </span>
                      </div>
                      <div style={{ color: 'var(--text-muted)', fontSize: '0.9rem', marginTop: '0.2rem' }}>
                        {c.phone_number}
                      </div>
                    </div>

                    <div style={{ display: 'flex', gap: '0.4rem' }}>
                      <button
                        type="button"
                        className="btn btn-outline btn-sm"
                        disabled={idx === 0}
                        onClick={() => handleMoveContact(idx, -1)}
                        title="Move Up"
                      >
                        <ArrowUp size={15} />
                      </button>
                      <button
                        type="button"
                        className="btn btn-outline btn-sm"
                        disabled={idx === profile.emergency_contacts.length - 1}
                        onClick={() => handleMoveContact(idx, 1)}
                        title="Move Down"
                      >
                        <ArrowDown size={15} />
                      </button>
                      <button
                        type="button"
                        className="btn btn-outline btn-sm"
                        onClick={() => {
                          setEditingContactId(c.contact_id);
                          setContactName(c.name);
                          setContactRel(c.relationship);
                          setContactPhone(c.phone_number);
                        }}
                      >
                        <Edit3 size={15} />
                      </button>
                      <button
                        type="button"
                        className="btn btn-outline btn-sm"
                        style={{ color: 'var(--emergency)' }}
                        onClick={() => handleDeleteContact(c.contact_id)}
                      >
                        <Trash2 size={15} />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 3: ENCRYPTED MEDICAL FILES & HOSPITAL ACCESS AUDIT LOG */}
      {tab === 'files' && (
        <div style={{ display: 'grid', gap: '1.25rem' }}>
          <div className="card">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.75rem', marginBottom: '0.75rem' }}>
              <div>
                <h3 style={{ margin: 0 }}>Encrypted Medical Files (Hospital-Only)</h3>
                <p style={{ margin: '0.2rem 0 0', color: 'var(--text-muted)', fontSize: '0.88rem' }}>
                  Upload prescriptions, lab reports, or discharge summaries (PDF, PNG, JPG &mdash; max 5 MB). Encrypted
                  with AES-256-GCM; hidden from public QR scans and accessible only with verified Hospital ID.
                </p>
              </div>
              <label className="btn btn-primary btn-sm" style={{ cursor: 'pointer', background: '#1d4ed8' }}>
                <Upload size={16} /> {uploadingFile ? 'Encrypting...' : 'Upload Medical File'}
                <input
                  type="file"
                  accept="application/pdf,image/png,image/jpeg"
                  hidden
                  disabled={uploadingFile}
                  onChange={handleMedicalFileUpload}
                />
              </label>
            </div>

            {medicalFiles.length === 0 ? (
              <p style={{ color: 'var(--text-muted)', margin: 0 }}>No medical files uploaded yet.</p>
            ) : (
              <div style={{ display: 'grid', gap: '0.6rem' }}>
                {medicalFiles.map((f) => (
                  <div
                    key={f.file_id}
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      flexWrap: 'wrap',
                      gap: '0.6rem',
                      padding: '0.8rem 0.9rem',
                      border: '1px solid var(--border)',
                      borderRadius: '12px',
                      background: 'var(--bg)'
                    }}
                  >
                    <div>
                      <strong>{f.file_name}</strong>
                      <div style={{ fontSize: '0.82rem', color: 'var(--text-muted)' }}>
                        {f.mime_type} &bull; {formatBytes(f.size_bytes)} &bull;{' '}
                        {new Date(f.uploaded_at).toLocaleString()}
                      </div>
                    </div>
                    <div style={{ display: 'flex', gap: '0.45rem' }}>
                      <button
                        type="button"
                        className="btn btn-outline btn-sm"
                        onClick={() => openProtectedMedicalFile(`/api/files/${f.file_id}`, token, f.file_name)}
                      >
                        <Download size={15} /> View
                      </button>
                      <button
                        type="button"
                        className="btn btn-outline btn-sm"
                        style={{ color: 'var(--emergency)' }}
                        onClick={() => handleDeleteMedicalFile(f.file_id)}
                      >
                        <Trash2 size={15} />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="card">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.9rem' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem' }}>
                <History size={19} color="#1d4ed8" />
                <h3 style={{ margin: 0 }}>Hospital Access Audit Log</h3>
              </div>
              <button type="button" className="btn btn-outline btn-sm" onClick={fetchAccessLogs}>
                Refresh
              </button>
            </div>
            {accessLogs.length === 0 ? (
              <p style={{ color: 'var(--text-muted)', margin: 0 }}>
                No hospital has unlocked your encrypted medical record yet.
              </p>
            ) : (
              <div style={{ display: 'grid', gap: '0.65rem' }}>
                {accessLogs.map((l) => (
                  <div
                    key={l.log_id}
                    style={{
                      padding: '0.8rem 0.9rem',
                      border: '1px solid var(--border)',
                      borderRadius: '12px',
                      background: 'var(--bg)'
                    }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: '0.5rem' }}>
                      <strong>
                        {l.hospital_name} (<code>{l.hospital_id}</code>)
                      </strong>
                      <span className="chip chip-info">{l.access_method}</span>
                    </div>
                    <div style={{ fontSize: '0.84rem', color: 'var(--text-muted)', marginTop: '0.25rem' }}>
                      {new Date(l.accessed_at).toLocaleString()} &bull; Scan Location:{' '}
                      {l.latitude !== null && l.longitude !== null ? (
                        <a
                          href={l.maps_url}
                          target="_blank"
                          rel="noreferrer"
                          style={{ color: 'var(--primary)', textDecoration: 'underline' }}
                        >
                          {l.latitude.toFixed(5)}, {l.longitude.toFixed(5)}
                        </a>
                      ) : (
                        'location_unavailable'
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 4: QR CODE & EXPORT TEMPLATES */}
      {tab === 'qr' && (
        <div style={{ display: 'grid', gap: '1.25rem' }}>
          <div className="card">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.75rem', marginBottom: '1rem' }}>
              <div>
                <h3 style={{ margin: 0 }}>Privacy-Protected Dual-Payload Medical QR</h3>
                <p style={{ margin: '0.2rem 0 0', color: 'var(--text-muted)', fontSize: '0.88rem' }}>
                  Public QR exposes only Name, Age, Blood Group &amp; Top 2 Contacts &bull; Allergies/Meds/Files require Hospital ID
                </p>
              </div>

              <div className="tabs" style={{ flex: 'none' }}>
                <button
                  type="button"
                  className={`tab ${qrPayloadType === 'smart' ? 'active' : ''}`}
                  onClick={() => setQrPayloadType('smart')}
                >
                  Offline + Online (Both)
                </button>
                <button
                  type="button"
                  className={`tab ${qrPayloadType === 'primary' ? 'active' : ''}`}
                  onClick={() => setQrPayloadType('primary')}
                >
                  Online Auto-SOS URL
                </button>
                <button
                  type="button"
                  className={`tab ${qrPayloadType === 'offline' ? 'active' : ''}`}
                  onClick={() => setQrPayloadType('offline')}
                >
                  Pure Offline Text
                </button>
                <button
                  type="button"
                  className={`tab ${qrPayloadType === 'json' ? 'active' : ''}`}
                  onClick={() => setQrPayloadType('json')}
                >
                  Offline JSON
                </button>
                <button
                  type="button"
                  className={`tab ${qrPayloadType === 'vcard' ? 'active' : ''}`}
                  onClick={() => setQrPayloadType('vcard')}
                >
                  Offline Contact (vCard)
                </button>
                <button
                  type="button"
                  className={`tab ${qrPayloadType === 'sms' ? 'active' : ''}`}
                  onClick={() => setQrPayloadType('sms')}
                >
                  Offline SMS QR
                </button>
              </div>
            </div>

            {qrData && (
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: '1.25rem', alignItems: 'start' }}>
                <div className="qr-preview-box">
                  <img
                    src={activeQrImg}
                    alt="SEMS Emergency Medical QR"
                    style={{
                      width: '280px',
                      height: '280px',
                      padding: '12px',
                      background: '#ffffff',
                      borderRadius: '12px',
                      border: '1px solid var(--border)'
                    }}
                  />
                  <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', justifyContent: 'center' }}>
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      onClick={() => exportStandardQrPng(activeQrText, profile)}
                    >
                      <Download size={15} /> High-Res PNG
                    </button>
                    <button
                      type="button"
                      className="btn btn-outline btn-sm"
                      onClick={() => exportStandardQrPdf(activeQrText, profile)}
                    >
                      <Download size={15} /> PDF Sheet
                    </button>
                    <button
                      type="button"
                      className="btn btn-emergency btn-sm"
                      onClick={() => navigate(`/sos/${profile.id}`)}
                    >
                      <ExternalLink size={15} /> Open Emergency Preview
                    </button>
                  </div>
                  {qrData?.payloads?.primary_url && qrData?.payloads?.offline_plain_text && (
                    <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', justifyContent: 'center' }}>
                      <button
                        type="button"
                        className="btn btn-outline btn-sm"
                        onClick={() =>
                          exportDualQrPng(
                            qrData.payloads.primary_url,
                            qrData.payloads.offline_plain_text,
                            profile
                          )
                        }
                      >
                        <Download size={15} /> Dual QR PNG (Online + Offline)
                      </button>
                      <button
                        type="button"
                        className="btn btn-outline btn-sm"
                        onClick={() =>
                          exportDualQrPdf(
                            qrData.payloads.primary_url,
                            qrData.payloads.offline_plain_text,
                            profile
                          )
                        }
                      >
                        <Download size={15} /> Dual QR PDF
                      </button>
                    </div>
                  )}
                </div>

                <div style={{ display: 'grid', gap: '0.75rem' }}>
                  <div className="field">
                    <label>QR Base URL (Auto-resolved to LAN IP for Phone Scanning — Not localhost)</label>
                    <div style={{ display: 'flex', gap: '0.5rem' }}>
                      <input
                        className="input"
                        placeholder="http://192.168.x.x:3000 or https://your-domain.com"
                        value={customOrigin}
                        onChange={(e) => setCustomOrigin(e.target.value)}
                      />
                      <button
                        type="button"
                        className="btn btn-primary btn-sm"
                        onClick={() => fetchQrData(customOrigin)}
                      >
                        Apply
                      </button>
                    </div>
                  </div>
                  <div>
                    <div style={{ fontWeight: 800, fontSize: '0.85rem', color: 'var(--text-muted)', marginBottom: '0.25rem' }}>
                      ACTIVE QR PAYLOAD PREVIEW
                    </div>
                    <pre
                      style={{
                        background: 'var(--surface-muted)',
                        padding: '0.8rem',
                        borderRadius: '10px',
                        fontSize: '0.8rem',
                        whiteSpace: 'pre-wrap',
                        wordBreak: 'break-all',
                        margin: 0
                      }}
                    >
                      {activeQrText}
                    </pre>
                  </div>
                  <div className="alert-box alert-warn" style={{ fontSize: '0.85rem' }}>
                    <span>
                      <strong>Phone Scanning Note:</strong> Your QR automatically uses{' '}
                      <code>{qrData.resolved_origin}</code> instead of <code>localhost</code> so any phone on the same
                      Wi-Fi (or your public HTTPS domain) opens the Emergency View directly and auto-dispatches SMS &amp;
                      call.
                    </span>
                  </div>
                </div>
              </div>
            )}
          </div>

          {/* 3 Printable / Device Asset Templates */}
          {activeQrText && (
            <div className="feature-grid">
              <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', fontWeight: 800 }}>
                  <CreditCard size={18} color="#dc2626" /> Printable Wallet Card
                </div>
                {walletPreview && (
                  <img
                    src={walletPreview}
                    alt="Wallet Card Preview"
                    style={{ width: '100%', borderRadius: '10px', border: '1px solid var(--border)' }}
                  />
                )}
                <div style={{ display: 'flex', gap: '0.5rem', marginTop: 'auto' }}>
                  <button className="btn btn-primary btn-sm" style={{ flex: 1 }} onClick={() => exportWalletCardPng(activeQrText, profile)}>
                    <Download size={15} /> PNG
                  </button>
                  <button className="btn btn-outline btn-sm" style={{ flex: 1 }} onClick={() => exportWalletCardPdf(activeQrText, profile)}>
                    <Download size={15} /> PDF (CR80)
                  </button>
                </div>
              </div>

              <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', fontWeight: 800 }}>
                  <KeyRound size={18} color="#1d4ed8" /> Keychain Tag Template
                </div>
                {keychainPreview && (
                  <img
                    src={keychainPreview}
                    alt="Keychain Tag Preview"
                    style={{ maxHeight: '210px', objectFit: 'contain', margin: '0 auto', borderRadius: '10px' }}
                  />
                )}
                <button className="btn btn-primary btn-sm btn-full" style={{ marginTop: 'auto' }} onClick={() => exportKeychainTagPng(activeQrText, profile)}>
                  <Download size={15} /> Download Keychain PNG
                </button>
              </div>

              <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', fontWeight: 800 }}>
                  <Smartphone size={18} color="#059669" /> Mobile Lockscreen Wallpaper
                </div>
                <div
                  style={{
                    background: '#0f172a',
                    color: '#fff',
                    borderRadius: '14px',
                    padding: '1rem',
                    textAlign: 'center',
                    fontSize: '0.84rem'
                  }}
                >
                  <div style={{ background: '#dc2626', padding: '0.4rem', borderRadius: '8px', fontWeight: 800, marginBottom: '0.6rem' }}>
                    IN CASE OF EMERGENCY — SCAN QR
                  </div>
                  <div style={{ color: '#cbd5e1' }}>1080×1920 High-Contrast Wallpaper with Blood Group, Allergies &amp; Level-H QR</div>
                </div>
                <button className="btn btn-emergency btn-sm btn-full" style={{ marginTop: 'auto' }} onClick={() => exportLockscreenWallpaperPng(activeQrText, profile)}>
                  <Download size={15} /> Download Lockscreen (1080×1920)
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* TAB 4: SOS ALERT & SMS LOG */}
      {tab === 'alerts' && (
        <div className="card">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '1rem' }}>
            <h3 style={{ margin: 0 }}>SOS Alert &amp; SMS Dispatch Log</h3>
            <button className="btn btn-outline btn-sm" onClick={fetchAlerts}>
              Refresh
            </button>
          </div>

          {alerts.length === 0 ? (
            <p style={{ color: 'var(--text-muted)' }}>
              No SOS alerts recorded yet. Open your Live Emergency Page to test Auto-SOS &amp; SMS dispatch.
            </p>
          ) : (
            <div style={{ display: 'grid', gap: '0.8rem' }}>
              {alerts.map((a) => (
                <div
                  key={a.alert_id}
                  style={{
                    border: '1px solid var(--border)',
                    borderRadius: '12px',
                    padding: '0.9rem',
                    background: 'var(--bg)'
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: '0.5rem' }}>
                    <strong>{new Date(a.triggered_at).toLocaleString()}</strong>
                    <div style={{ display: 'flex', gap: '0.4rem' }}>
                      <span className="chip chip-neutral">{a.scanner_role || 'bystander'}</span>
                      <span className="chip chip-danger">{a.mode}</span>
                      <span className="chip chip-info">SMS: {a.sms_status}</span>
                    </div>
                  </div>
                  <div style={{ fontSize: '0.88rem', color: 'var(--text-muted)', marginTop: '0.35rem' }}>
                    Trigger: <code>{a.triggered_by}</code> &bull;{' '}
                    {a.latitude !== null && a.longitude !== null ? (
                      <a
                        href={`https://maps.google.com/?q=${a.latitude},${a.longitude}`}
                        target="_blank"
                        rel="noreferrer"
                        style={{ color: 'var(--primary)', textDecoration: 'underline' }}
                      >
                        {a.latitude.toFixed(5)}, {a.longitude.toFixed(5)}
                      </a>
                    ) : (
                      'Location unavailable'
                    )}
                  </div>
                  {a.sms_recipients?.length > 0 && (
                    <div style={{ fontSize: '0.86rem', marginTop: '0.4rem' }}>
                      <strong>Sent To:</strong>{' '}
                      {a.sms_recipients.map((r) => `${r.name} (${r.phone_masked || r.phone_number})`).join(', ')}
                    </div>
                  )}
                  <pre
                    style={{
                      background: '#fff',
                      border: '1px solid var(--border)',
                      padding: '0.6rem',
                      borderRadius: '8px',
                      fontSize: '0.8rem',
                      whiteSpace: 'pre-wrap',
                      margin: '0.5rem 0 0'
                    }}
                  >
                    {a.message_body}
                  </pre>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
