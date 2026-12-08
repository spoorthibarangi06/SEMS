import React from 'react';
import {
  QrCode,
  ShieldAlert,
  PhoneCall,
  Mic,
  WifiOff,
  ArrowRight,
  ScanLine,
  FileHeart,
  Smartphone,
  Building2
} from 'lucide-react';

export default function LandingPage({ navigate, demoProfileId, currentUser }) {
  return (
    <div className="container">
      <section className="card" style={{ padding: '2rem 1.5rem', marginBottom: '1.5rem' }}>
        <div className="hero-grid">
          <div>
            <div
              className="chip chip-danger"
              style={{ marginBottom: '0.85rem', fontSize: '0.78rem', textTransform: 'uppercase' }}
            >
              <ShieldAlert size={15} /> Smart Emergency Medical System (SEMS)
            </div>
            <h1 style={{ fontSize: 'clamp(1.75rem, 3.8vw, 2.65rem)', lineHeight: 1.12, margin: '0 0 0.85rem' }}>
              One QR Scan. Automatic Emergency View, SMS &amp; Call Dispatch.
            </h1>
            <p style={{ color: 'var(--text-muted)', fontSize: '1.03rem', lineHeight: 1.55, margin: '0 0 1.4rem' }}>
              Keep your vital blood group, severe allergies, chronic conditions, and emergency contacts on a
              damage-resistant QR keychain, wallet card, or phone lockscreen. When scanned, responders get
              hands-free voice guidance and an automatic online or offline SMS alert is dispatched immediately.
            </p>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.75rem' }}>
              {currentUser ? (
                <button className="btn btn-emergency" onClick={() => navigate('/dashboard')}>
                  Open My Medical Dashboard <ArrowRight size={18} />
                </button>
              ) : (
                <button className="btn btn-emergency" onClick={() => navigate('/auth')}>
                  Create Free Medical QR <ArrowRight size={18} />
                </button>
              )}
              <button className="btn btn-primary" onClick={() => navigate(`/sos/${demoProfileId}`)}>
                <ShieldAlert size={18} /> Demo Emergency View (Auto-SOS)
              </button>
              <button className="btn btn-outline" onClick={() => navigate('/scan')}>
                <ScanLine size={18} /> Scan QR Code
              </button>
              <button
                className="btn btn-outline"
                style={{ borderColor: '#93c5fd', color: '#1d4ed8' }}
                onClick={() => navigate('/hospital/login')}
              >
                <Building2 size={18} /> Hospital Portal
              </button>
            </div>
          </div>

          <div
            style={{
              background: 'linear-gradient(145deg, #0f172a 0%, #1e293b 100%)',
              color: '#fff',
              borderRadius: '20px',
              padding: '1.5rem',
              border: '1px solid #334155'
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '1rem' }}>
              <span style={{ fontWeight: 800, color: '#fca5a5', fontSize: '0.85rem', letterSpacing: '0.06em' }}>
                IN CASE OF EMERGENCY
              </span>
              <span className="chip" style={{ background: '#dc2626', color: '#fff' }}>
                PWA OFFLINE READY
              </span>
            </div>
            <div style={{ display: 'grid', gap: '0.75rem' }}>
              <div style={{ background: 'rgba(255,255,255,0.06)', padding: '0.85rem', borderRadius: '12px' }}>
                <div style={{ fontSize: '0.75rem', color: '#94a3b8' }}>STEP 1 — MINIMAL PUBLIC QR SCAN</div>
                <div style={{ fontWeight: 700, marginTop: '0.2rem' }}>
                  Shows only Name, Age, Blood Group &amp; Top 2 Contacts (anti-blackmail privacy)
                </div>
              </div>
              <div style={{ background: 'rgba(220,38,38,0.2)', padding: '0.85rem', borderRadius: '12px', border: '1px solid rgba(248,113,113,0.4)' }}>
                <div style={{ fontSize: '0.75rem', color: '#fca5a5' }}>STEP 2 — MANDATORY GPS &amp; AUTO-SOS</div>
                <div style={{ fontWeight: 700, marginTop: '0.2rem' }}>
                  Every scan captures live GPS &amp; alerts contacts online or via cellular sms: fallback
                </div>
              </div>
              <div style={{ background: 'rgba(37,99,235,0.22)', padding: '0.85rem', borderRadius: '12px', border: '1px solid rgba(96,165,250,0.4)' }}>
                <div style={{ fontSize: '0.75rem', color: '#93c5fd' }}>STEP 3 — HOSPITAL ID UNLOCK</div>
                <div style={{ fontWeight: 700, marginTop: '0.2rem' }}>
                  Verified hospitals unlock allergies, medications &amp; encrypted medical files (with audit log)
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>

      <section className="feature-grid">
        <div className="card">
          <WifiOff size={24} color="#dc2626" />
          <h3 style={{ margin: '0.65rem 0 0.35rem' }}>Offline-First SOS &amp; SMS</h3>
          <p style={{ margin: 0, color: 'var(--text-muted)', fontSize: '0.92rem' }}>
            Service Worker + IndexedDB + embedded QR payload load critical info without internet, launching
            pre-filled cellular SMS with raw GPS coordinates.
          </p>
        </div>
        <div className="card">
          <QrCode size={24} color="#1d4ed8" />
          <h3 style={{ margin: '0.65rem 0 0.35rem' }}>Level-H QR &amp; 4 Export Templates</h3>
          <p style={{ margin: 0, color: 'var(--text-muted)', fontSize: '0.92rem' }}>
            30% damage-tolerant QR codes exportable as High-Res PNG/PDF, Printable Wallet Card, Keychain Tag, and
            Phone Lockscreen Wallpaper.
          </p>
        </div>
        <div className="card">
          <Mic size={24} color="#059669" />
          <h3 style={{ margin: '0.65rem 0 0.35rem' }}>Hands-Free Voice Assistant</h3>
          <p style={{ margin: 0, color: 'var(--text-muted)', fontSize: '0.92rem' }}>
            Reads blood group, allergies, and medications aloud, and listens for &quot;Send SOS&quot;, &quot;Repeat
            allergies&quot;, and &quot;Call [Contact]&quot;.
          </p>
        </div>
        <div className="card">
          <FileHeart size={24} color="#d97706" />
          <h3 style={{ margin: '0.65rem 0 0.35rem' }}>Dynamic Encrypted Profile</h3>
          <p style={{ margin: 0, color: 'var(--text-muted)', fontSize: '0.92rem' }}>
            Update medications, allergies, or contacts anytime—your printed QR UUID stays identical while sensitive
            records stay encrypted at rest.
          </p>
        </div>
      </section>

      <section className="card" style={{ marginTop: '1.5rem', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '1rem' }}>
        <div>
          <div style={{ fontWeight: 800, display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
            <Smartphone size={18} color="#dc2626" /> Demo Patient &amp; Demo Hospital Credentials
          </div>
          <div style={{ fontSize: '0.9rem', color: 'var(--text-muted)', marginTop: '0.25rem' }}>
            Patient: <code>demo@sems.health</code> / <code>Emergency123!</code> &bull; OTP:{' '}
            <code>+919876543210</code>
          </div>
          <div style={{ fontSize: '0.9rem', color: 'var(--text-muted)', marginTop: '0.2rem' }}>
            Hospital ER: <code>HOSP-1001</code> / <code>Hospital123!</code>
          </div>
        </div>
        <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
          <button className="btn btn-outline btn-sm" onClick={() => navigate('/auth')}>
            Patient Login
          </button>
          <button className="btn btn-outline btn-sm" style={{ color: '#1d4ed8', borderColor: '#93c5fd' }} onClick={() => navigate('/hospital/login')}>
            Hospital Login
          </button>
          <button className="btn btn-emergency btn-sm" onClick={() => navigate(`/sos/${demoProfileId}`)}>
            <PhoneCall size={15} /> Open Demo SOS Page
          </button>
        </div>
      </section>
    </div>
  );
}
