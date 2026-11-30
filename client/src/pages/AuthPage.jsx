import React, { useState } from 'react';
import { Mail, Smartphone, Lock, User, ArrowRight, CheckCircle2 } from 'lucide-react';

export default function AuthPage({ onAuthSuccess, navigate }) {
  const [authMethod, setAuthMethod] = useState('email'); // 'email' | 'otp'
  const [mode, setMode] = useState('login'); // 'login' | 'register'

  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [phone, setPhone] = useState('');
  const [otpCode, setOtpCode] = useState('');
  const [otpSent, setOtpSent] = useState(false);
  const [demoOtp, setDemoOtp] = useState('');

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  async function handleEmailSubmit(e) {
    e.preventDefault();
    setError('');
    setLoading(true);
    try {
      const endpoint = mode === 'register' ? '/api/auth/register' : '/api/auth/login';
      const body =
        mode === 'register'
          ? { full_name: fullName, email, password, phone }
          : { email, password };
      const resp = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body)
      });
      const data = await resp.json();
      if (!resp.ok) throw new Error(data.error || 'Authentication failed');
      onAuthSuccess(data.token, data.profile);
      navigate('/dashboard');
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }

  async function handleRequestOtp(e) {
    e.preventDefault();
    setError('');
    setLoading(true);
    try {
      const resp = await fetch('/api/auth/otp/request', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ phone })
      });
      const data = await resp.json();
      if (!resp.ok) throw new Error(data.error || 'Failed to send OTP');
      setOtpSent(true);
      setDemoOtp(data.demo_otp || '');
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }

  async function handleVerifyOtp(e) {
    e.preventDefault();
    setError('');
    setLoading(true);
    try {
      const resp = await fetch('/api/auth/otp/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ phone, code: otpCode, full_name: fullName })
      });
      const data = await resp.json();
      if (!resp.ok) throw new Error(data.error || 'OTP verification failed');
      onAuthSuccess(data.token, data.profile);
      navigate('/dashboard');
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }

  function fillDemoCredentials() {
    setAuthMethod('email');
    setMode('login');
    setEmail('demo@sems.health');
    setPassword('Emergency123!');
  }

  return (
    <div className="container-narrow" style={{ paddingTop: '2rem' }}>
      <div className="card">
        <h2 style={{ margin: '0 0 0.35rem' }}>Patient Portal Access</h2>
        <p style={{ margin: '0 0 1.25rem', color: 'var(--text-muted)', fontSize: '0.92rem' }}>
          Sign in or register via Email/Password or Mobile OTP to manage your Medical QR Profile.
        </p>

        <div className="tabs" style={{ marginBottom: '1.25rem' }}>
          <button
            type="button"
            className={`tab ${authMethod === 'email' ? 'active' : ''}`}
            onClick={() => {
              setAuthMethod('email');
              setError('');
            }}
          >
            <Mail size={16} /> Email &amp; Password
          </button>
          <button
            type="button"
            className={`tab ${authMethod === 'otp' ? 'active' : ''}`}
            onClick={() => {
              setAuthMethod('otp');
              setError('');
            }}
          >
            <Smartphone size={16} /> Mobile OTP
          </button>
        </div>

        {error && (
          <div className="alert-box alert-error" style={{ marginBottom: '1rem' }}>
            {error}
          </div>
        )}

        {authMethod === 'email' ? (
          <form onSubmit={handleEmailSubmit} style={{ display: 'grid', gap: '0.95rem' }}>
            {mode === 'register' && (
              <>
                <div className="field">
                  <label>Full Name</label>
                  <input
                    className="input"
                    required
                    placeholder="e.g. Aarav Sharma"
                    value={fullName}
                    onChange={(e) => setFullName(e.target.value)}
                  />
                </div>
                <div className="field">
                  <label>Primary Mobile Phone</label>
                  <input
                    className="input"
                    placeholder="+919876543210"
                    value={phone}
                    onChange={(e) => setPhone(e.target.value)}
                  />
                </div>
              </>
            )}

            <div className="field">
              <label>Email Address</label>
              <input
                className="input"
                type="email"
                required
                placeholder="you@example.com"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
              />
            </div>

            <div className="field">
              <label>Password</label>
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

            <button className="btn btn-emergency btn-full" disabled={loading}>
              <Lock size={17} />
              {loading ? 'Please wait...' : mode === 'register' ? 'Create Account & Medical QR' : 'Sign In'}
            </button>

            <div style={{ display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: '0.5rem', marginTop: '0.25rem' }}>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => setMode(mode === 'login' ? 'register' : 'login')}
              >
                <User size={15} />
                {mode === 'login' ? 'New patient? Register here' : 'Already have an account? Sign in'}
              </button>
              <button type="button" className="btn btn-outline btn-sm" onClick={fillDemoCredentials}>
                Use Demo Account
              </button>
            </div>
          </form>
        ) : (
          <form onSubmit={otpSent ? handleVerifyOtp : handleRequestOtp} style={{ display: 'grid', gap: '0.95rem' }}>
            <div className="field">
              <label>Mobile Number (with country code)</label>
              <input
                className="input"
                required
                placeholder="+919876543210"
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                disabled={otpSent}
              />
            </div>

            {!otpSent ? (
              <button className="btn btn-emergency btn-full" disabled={loading}>
                {loading ? 'Sending OTP...' : 'Send 6-Digit Verification OTP'} <ArrowRight size={17} />
              </button>
            ) : (
              <>
                {demoOtp && (
                  <div className="alert-box alert-success">
                    <CheckCircle2 size={18} />
                    <span>
                      Local Dev OTP Code: <strong>{demoOtp}</strong> (sent via configured SMS gateway in production)
                    </span>
                  </div>
                )}
                <div className="field">
                  <label>Full Name (if new registration)</label>
                  <input
                    className="input"
                    placeholder="Optional for existing users"
                    value={fullName}
                    onChange={(e) => setFullName(e.target.value)}
                  />
                </div>
                <div className="field">
                  <label>Enter 6-Digit OTP</label>
                  <input
                    className="input"
                    required
                    maxLength={6}
                    placeholder="123456"
                    value={otpCode}
                    onChange={(e) => setOtpCode(e.target.value)}
                  />
                </div>
                <div style={{ display: 'flex', gap: '0.6rem' }}>
                  <button className="btn btn-emergency" style={{ flex: 1 }} disabled={loading}>
                    {loading ? 'Verifying...' : 'Verify & Sign In'}
                  </button>
                  <button
                    type="button"
                    className="btn btn-outline"
                    onClick={() => {
                      setOtpSent(false);
                      setOtpCode('');
                      setDemoOtp('');
                    }}
                  >
                    Change Number
                  </button>
                </div>
              </>
            )}
          </form>
        )}
      </div>
    </div>
  );
}
