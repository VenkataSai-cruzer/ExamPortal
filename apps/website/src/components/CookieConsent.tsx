import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';

const KEY = 'proctify-cookie-consent';

export default function CookieConsent() {
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    try {
      if (!localStorage.getItem(KEY)) setVisible(true);
    } catch {
      setVisible(true);
    }
  }, []);

  if (!visible) return null;

  const accept = () => {
    try {
      localStorage.setItem(KEY, JSON.stringify({ essential: true, at: new Date().toISOString() }));
    } catch { /* storage unavailable; banner simply closes */ }
    setVisible(false);
  };

  return (
    <div className="cookie-banner" role="region" aria-label="Cookie notice">
      <p>
        Proctify uses only essential cookies and local storage — to remember
        this notice here, and to keep faculty signed in on the Faculty Portal.
        No advertising or tracking cookies.{' '}
        <Link to="/cookies">Cookie Policy</Link>
      </p>
      <button type="button" className="btn" onClick={accept}>Accept</button>
    </div>
  );
}
