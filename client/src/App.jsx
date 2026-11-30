import React, { Suspense, lazy, useEffect, useState } from 'react';
import { ShieldAlert, ScanLine, LogOut, LayoutDashboard, LogIn } from 'lucide-react';
import LandingPage from './pages/LandingPage.jsx';
import AuthPage from './pages/AuthPage.jsx';
import EmergencyViewPage from './pages/EmergencyViewPage.jsx';
import { syncPendingOfflineSos } from './utils/sosDispatcher.js';

const DashboardPage = lazy(() => import('./pages/DashboardPage.jsx'));
const ScanPage = lazy(() => import('./pages/ScanPage.jsx'));

const DEMO_PROFILE_ID = '9f4c2b8a-3e1d-4c7a-9b2e-7a6d5c4b3a21';

export default function App() {
  const [path, setPath] = useState(() => window.location.pathname);
  const [token, setToken] = useState(() => localStorage.getItem('sems_token') || '');
  const [profile, setProfile] = useState(() => {
    try {
      const saved = localStorage.getItem('sems_user_profile');
      return saved ? JSON.parse(saved) : null;
    } catch {
      return null;
    }
  });

  useEffect(() => {
    const onPop = () => setPath(window.location.pathname);
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  // Background sync any queued offline SOS alerts when app opens online
  useEffect(() => {
    if (navigator.onLine) {
      syncPendingOfflineSos();
    }
    const onOnline = () => syncPendingOfflineSos();
    window.addEventListener('online', onOnline);
    return () => window.removeEventListener('online', onOnline);
  }, []);

  // Validate session token on startup if present
  useEffect(() => {
    if (!token) return;
    fetch('/api/auth/me', {
      headers: { Authorization: `Bearer ${token}` }
    })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error('Unauthorized'))))
      .then((data) => {
        if (data.profile) {
          setProfile(data.profile);
          localStorage.setItem('sems_user_profile', JSON.stringify(data.profile));
        }
      })
      .catch(() => {
        if (navigator.onLine) {
          handleLogout();
        }
      });
  }, [token]);

  function navigate(nextPath) {
    window.history.pushState({}, '', nextPath);
    setPath(nextPath.split('#')[0].split('?')[0]);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  function handleAuthSuccess(newToken, newProfile) {
    setToken(newToken);
    setProfile(newProfile);
    localStorage.setItem('sems_token', newToken);
    localStorage.setItem('sems_user_profile', JSON.stringify(newProfile));
  }

  function handleProfileUpdate(updated) {
    setProfile(updated);
    localStorage.setItem('sems_user_profile', JSON.stringify(updated));
  }

  function handleLogout() {
    setToken('');
    setProfile(null);
    localStorage.removeItem('sems_token');
    localStorage.removeItem('sems_user_profile');
    navigate('/');
  }

  // Bystander Emergency View (/sos/:id) renders full-screen zero-app high-contrast UI
  // Match clean UUID or offline-* id even if a QR scanner appended extra text/newlines/slashes
  const sosMatch = path.match(/^\/sos\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|offline-[^/\s]+|[^/\s]+)/i);
  if (sosMatch) {
    return <EmergencyViewPage profileId={sosMatch[1]} navigate={navigate} />;
  }

  return (
    <div className="app-shell">
      <nav className="top-nav">
        <div className="top-nav-inner">
          <a
            href="/"
            className="brand"
            onClick={(e) => {
              e.preventDefault();
              navigate('/');
            }}
          >
            <span className="brand-badge">
              <ShieldAlert size={20} />
            </span>
            <span>SEMS QR</span>
          </a>

          <div className="nav-actions">
            <button className="btn btn-outline btn-sm" onClick={() => navigate('/scan')}>
              <ScanLine size={16} /> Scan QR
            </button>

            {token && profile ? (
              <>
                <button className="btn btn-primary btn-sm" onClick={() => navigate('/dashboard')}>
                  <LayoutDashboard size={16} /> Dashboard
                </button>
                <button className="btn btn-ghost btn-sm" onClick={handleLogout} title="Sign Out">
                  <LogOut size={16} />
                </button>
              </>
            ) : (
              <button className="btn btn-emergency btn-sm" onClick={() => navigate('/auth')}>
                <LogIn size={16} /> Patient Sign In
              </button>
            )}
          </div>
        </div>
      </nav>

      <main style={{ flex: 1 }}>
        <Suspense fallback={<div className="container"><p>Loading...</p></div>}>
          {path === '/auth' && <AuthPage onAuthSuccess={handleAuthSuccess} navigate={navigate} />}
          {path === '/scan' && <ScanPage navigate={navigate} demoProfileId={DEMO_PROFILE_ID} />}
          {path === '/dashboard' && (
            token && profile ? (
              <DashboardPage
                token={token}
                profile={profile}
                setProfile={handleProfileUpdate}
                onLogout={handleLogout}
                navigate={navigate}
              />
            ) : (
              <AuthPage onAuthSuccess={handleAuthSuccess} navigate={navigate} />
            )
          )}
          {(path === '/' || (path !== '/auth' && path !== '/scan' && path !== '/dashboard')) && (
            <LandingPage navigate={navigate} demoProfileId={DEMO_PROFILE_ID} currentUser={profile} />
          )}
        </Suspense>
      </main>
    </div>
  );
}
