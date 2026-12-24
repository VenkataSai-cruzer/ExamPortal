import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';

const KEY = 'proctify-cookie-consent';
export const COOKIE_SETTINGS_EVENT = 'proctify:cookie-settings';
type Choice = 'accepted' | 'rejected' | 'custom';

export default function CookieConsent() {
  const [visible, setVisible] = useState(false);
  const [customizing, setCustomizing] = useState(false);
  const [analytics, setAnalytics] = useState(false);
  useEffect(() => {
    try {
      const saved = localStorage.getItem(KEY);
      if (!saved) setVisible(true);
      else setAnalytics(Boolean(JSON.parse(saved).analytics));
    } catch { setVisible(true); }
    const reopen = () => { setCustomizing(true); setVisible(true); };
    window.addEventListener(COOKIE_SETTINGS_EVENT, reopen);
    return () => window.removeEventListener(COOKIE_SETTINGS_EVENT, reopen);
  }, []);
  if (!visible) return null;
  const save = (choice: Choice, analyticsAllowed: boolean) => {
    try { localStorage.setItem(KEY, JSON.stringify({ essential: true, analytics: analyticsAllowed, choice, at: new Date().toISOString() })); } catch { /* banner closes */ }
    setVisible(false); setCustomizing(false);
  };
  return (
    <div className="cookie-banner" role="region" aria-label="Cookie choices">
      <div>
        <p>Proctify uses essential local storage to remember this choice and keep faculty signed in on the Faculty Portal. Optional analytics is off unless you allow it; there are no advertising cookies. <Link to="/cookies">Cookie Policy</Link></p>
        {customizing && <div className="cookie-options">
          <label><input type="checkbox" checked disabled /> Essential storage (always on)</label>
          <label><input type="checkbox" checked={analytics} onChange={(e) => setAnalytics(e.target.checked)} /> Optional privacy-friendly analytics, if enabled by the operator</label>
        </div>}
      </div>
      <div className="cookie-actions">
        {customizing ? <>
          <button type="button" className="btn" onClick={() => save('custom', analytics)}>Save choices</button>
          <button type="button" className="btn secondary" onClick={() => setCustomizing(false)}>Back</button>
        </> : <>
          <button type="button" className="btn" onClick={() => save('accepted', true)}>Accept optional</button>
          <button type="button" className="btn secondary" onClick={() => save('rejected', false)}>Reject optional</button>
          <button type="button" className="btn secondary" onClick={() => setCustomizing(true)}>Customize</button>
        </>}
      </div>
    </div>
  );
}
