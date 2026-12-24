import { useEffect } from 'react';
import { useLocation } from 'react-router-dom';

// Privacy-friendly analytics, OFF by default. Set VITE_ANALYTICS_SRC (and
// optionally VITE_ANALYTICS_DOMAIN) to a Plausible/Umami-style script URL to
// enable on this public download site. See docs/ANALYTICS.md.
const SRC = import.meta.env.VITE_ANALYTICS_SRC as string | undefined;
const DOMAIN = import.meta.env.VITE_ANALYTICS_DOMAIN as string | undefined;
const PRIVATE_PREFIXES: string[] = [];

export default function Analytics() {
  const { pathname } = useLocation();
  useEffect(() => {
    let allowed = false;
    try { allowed = Boolean(JSON.parse(localStorage.getItem('proctify-cookie-consent') || '{}').analytics); } catch { allowed = false; }
    if (!SRC || !allowed || PRIVATE_PREFIXES.some((p) => pathname.startsWith(p))) return;
    if (document.querySelector('script[data-proctify-analytics]')) return;
    const s = document.createElement('script');
    s.src = SRC; s.defer = true; s.dataset.proctifyAnalytics = 'true';
    if (DOMAIN) s.dataset.domain = DOMAIN;
    document.head.appendChild(s);
  }, [pathname]);
  return null;
}
