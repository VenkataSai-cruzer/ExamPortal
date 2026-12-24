import { useEffect, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';

const KEY = 'proctify-cookie-consent';
export const COOKIE_SETTINGS_EVENT = 'proctify:cookie-settings';
type Choice = 'accepted' | 'rejected' | 'custom';

export default function CookieConsent() {
  const { pathname } = useLocation();
  const [visible, setVisible] = useState(false);
  const [customizing, setCustomizing] = useState(false);
  const [analytics, setAnalytics] = useState(false);
  const [savedAnalytics, setSavedAnalytics] = useState(false);
  const [confirmed, setConfirmed] = useState('');
  useEffect(() => {
    try {
      const saved = localStorage.getItem(KEY);
      if (!saved) setVisible(true);
      else { const v = Boolean(JSON.parse(saved).analytics); setAnalytics(v); setSavedAnalytics(v); }
    } catch { setVisible(true); }
    const reopen = () => { setConfirmed(''); setCustomizing(true); setVisible(true); };
    window.addEventListener(COOKIE_SETTINGS_EVENT, reopen);
    return () => window.removeEventListener(COOKIE_SETTINGS_EVENT, reopen);
  }, []);
  if (!visible) return null;
  const save = (choice: Choice, analyticsAllowed: boolean) => {
    try { localStorage.setItem(KEY, JSON.stringify({ essential: true, analytics: analyticsAllowed, choice, at: new Date().toISOString() })); } catch { /* banner closes */ }
    setSavedAnalytics(analyticsAllowed);
    setCustomizing(false);
    setConfirmed(choice === 'rejected' ? 'Optional analytics rejected. Essential storage only.' : analyticsAllowed ? 'Choices saved. Optional analytics allowed.' : 'Choices saved. Optional analytics off.');
  };
  return (
    <div className={pathname === '/' ? 'cookie-banner above-cta' : 'cookie-banner'} role="region" aria-label="Cookie choices">
      <div>
        {confirmed ? <p role="status"><strong>{confirmed}</strong></p> : <>
        <p>Proctify uses essential local storage to remember this choice and keep faculty signed in on the Faculty Portal. Optional analytics is off unless you allow it; there are no advertising cookies. <Link to="/cookies">Cookie Policy</Link></p>
        {customizing && <div className="cookie-options">
          <label><input type="checkbox" checked disabled /> Essential storage (always on)</label>
          <label><input type="checkbox" checked={analytics} onChange={(e) => setAnalytics(e.target.checked)} /> Optional privacy-friendly analytics, if enabled by the operator</label>
        </div>}
        </>}
      </div>
      <div className="cookie-actions">
        {confirmed ? <>
          <button type="button" className="btn" onClick={() => { setConfirmed(''); setVisible(false); }}>Done</button>
          <button type="button" className="btn secondary" onClick={() => { setConfirmed(''); setCustomizing(true); }}>Change choices</button>
        </> : customizing ? <>
          <button type="button" className="btn" onClick={() => save('custom', analytics)}>Save choices</button>
          <button type="button" className="btn secondary" onClick={() => { setAnalytics(savedAnalytics); setCustomizing(false); }}>Discard changes</button>
        </> : <>
          <button type="button" className="btn" onClick={() => save('accepted', true)}>Accept optional</button>
          <button type="button" className="btn secondary" onClick={() => save('rejected', false)}>Reject optional</button>
          <button type="button" className="btn secondary" onClick={() => setCustomizing(true)}>Customize</button>
        </>}
      </div>
    </div>
  );
}
