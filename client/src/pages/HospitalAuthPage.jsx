import React, { useState } from 'react';
import { Building2, Lock, ShieldCheck, ArrowRight, BadgeCheck } from 'lucide-react';

export default function HospitalAuthPage({ onHospitalAuthSuccess, navigate }) {
  const [mode, setMode] = useState('login'); // 'login' | 'register'
  const [hospitalId, setHospitalId] = useState('');
  const [hospitalName, setHospitalName] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [licenseNumber, setLicenseNumber] = useState('');
  const [password, setPassword] = useState('');

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  async function handleSubmit(e) {
    e.preventDefault();
    setError('');
    setLoading(true);
    try {
      const endpoint = mode === 'register' ? '/api/hospital/register' : '/api/hospital/login';
      const body =
        mode === 'register'
          ? {
              hospital_id: hospitalId.trim() || undefined,
              hospital_name: hospitalName,
              email,
              phone,
              license_number: licenseNumber,
              password
            }
          : {
              hospital_id: hospitalId.trim().toUpperCase(),
              password
            };

      const resp = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body)
      });
      const data = await resp.json();
      if (!resp.ok) throw new Error(data.error || 'Hospital authentication failed');
      onHospitalAuthSuccess(data.token, data.hospital);
      navigate('/hospital/dashboard');
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }

  function fillDemoHospital() {
    setMode('login');
    setHospitalId('HOSP-1001');
    setPassword('Hospital123!');
  }

  return (
    <div className="container-narrow" style={{ paddingTop: '2rem' }}>
      <div className="card">
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', marginBottom: '0.35rem' }}>
          <Building2 size={24} color="#1d4ed8" />
          <h2 style={{ margin: 0 }}>Hospital Staff &amp; ER Portal</h2>
        </div>
        <p style={{ margin: '0 0 1.25rem', color: 'var(--text-muted)', fontSize: '0.92rem' }}>
          Sign in with your verified Hospital ID or register a hospital to unlock encrypted patient records,
          medical files, and scan audit logs.
        </p>

        <div className="tabs" style={{ marginBottom: '1.25rem' }}>
          <button
            type="button"
            className={`tab ${mode === 'login' ? 'active' : ''}`}
            onClick={() => {
              setMode('login');
              setError('');
            }}
          >
            <Lock size={16} /> Hospital Login
          </button>
          <button
            type="button"
            className={`tab ${mode === 'register' ? 'active' : ''}`}
            onClick={() => {
              setMode('register');
              setError('');
            }}
          >
            <BadgeCheck size={16} /> Register Hospital
          </button>
        </div>

        {error && (
          <div className="alert-box alert-error" style={{ marginBottom: '1rem' }}>
            {error}
          </div>
        )}

        <form onSubmit={handleSubmit} style={{ display: 'grid', gap: '0.95rem' }}>
          <div className="field">
            <label>
              {mode === 'register'
                ? 'Preferred Hospital ID (Optional — Auto-generated if blank)'
                : 'Hospital ID'}
            </label>
            <input
              className="input"
              required={mode === 'login'}
              placeholder="e.g. HOSP-1001"
              value={hospitalId}
              onChange={(e) => setHospitalId(e.target.value)}
            />
          </div>

          {mode === 'register' && (
            <>
              <div className="field">
                <label>Hospital / Clinic Name</label>
                <input
                  className="input"
                  required
                  placeholder="e.g. St. Martha's Emergency Hospital"
                  value={hospitalName}
                  onChange={(e) => setHospitalName(e.target.value)}
                />
              </div>

              <div className="form-grid">
                <div className="field">
                  <label>Official Email</label>
                  <input
                    className="input"
                    type="email"
                    required
                    placeholder="er@hospital.org"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                  />
                </div>
                <div className="field">
                  <label>Emergency Desk Phone</label>
                  <input
                    className="input"
                    placeholder="+918040001001"
                    value={phone}
                    onChange={(e) => setPhone(e.target.value)}
                  />
                </div>
              </div>

              <div className="field">
                <label>Registration / Medical License Number</label>
                <input
                  className="input"
                  placeholder="e.g. KA-BLR-MED-2026-009"
                  value={licenseNumber}
                  onChange={(e) => setLicenseNumber(e.target.value)}
                />
              </div>
            </>
          )}

          <div className="field">
            <label>Hospital Password / Access PIN</label>
            <input
              className="input"
              type="password"
              required
              minLength={6}
              placeholder="Minimum 6 characters"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
          </div>

          <button className="btn btn-primary btn-full" style={{ background: '#1d4ed8' }} disabled={loading}>
            <ShieldCheck size={18} />
            {loading
              ? 'Authenticating...'
              : mode === 'register'
                ? 'Register Hospital & Issue Hospital ID'
                : 'Sign In to Hospital Dashboard'}
            <ArrowRight size={17} />
          </button>

          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.5rem' }}>
            <span style={{ fontSize: '0.84rem', color: 'var(--text-muted)' }}>
              Demo ER Login: <code>HOSP-1001</code> / <code>Hospital123!</code>
            </span>
            <button type="button" className="btn btn-outline btn-sm" onClick={fillDemoHospital}>
              Use Demo Hospital
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
