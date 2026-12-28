import { useEffect } from 'react';
import type { ReactNode } from 'react';
import { BrowserRouter, Navigate, Route, Routes, useLocation, useNavigationType } from 'react-router-dom';
import Landing from './pages/Landing';
import Guide from './pages/Guide';
import Security from './pages/Security';
import DownloadsPage from './pages/DownloadsPage';
import Setup from './pages/Setup';
import Support from './pages/Support';
import Contact from './pages/Contact';
import FacultyPlaceholder from './pages/FacultyPlaceholder';
import NotFound from './pages/NotFound';
import ThankYou from './pages/ThankYou';
import Changelog from './pages/Changelog';
import Status from './pages/Status';
import { Privacy, Terms, Cookies, Licence, AcceptableUse, DataRetention } from './pages/Legal';
import { BackToTop, SiteFooter, SiteHeader } from './components/SiteChrome';
import CookieConsent from './components/CookieConsent';
import Analytics from './components/Analytics';
import StickyMobileCta from './components/StickyMobileCta';
import { usePageMeta, DEFAULT_META, type PageMeta } from './lib/usePageMeta';

// Public marketing site for the hybrid product. Faculty Login leaves this
// site for the separate Faculty Portal (VITE_FACULTY_PORTAL_URL, default
// "/faculty" placeholder). Students have no online mode anywhere.
const ROUTE_META: Array<[RegExp, PageMeta]> = [
  [/^\/$/, DEFAULT_META],
  [/^\/guide/, { title: 'How Proctify works', description: 'Faculty prepare exams in the Faculty Portal, publish to the lab, students write offline in locked kiosks, results and certificates come back. Fully offline local exam creation is also supported.' }],
  [/^\/security/, { title: 'Security', description: 'How Proctify protects lab exams: offline locked kiosks, signed packages with encrypted answer key, 6-digit lab pairing, live monitoring and CCTV alerts reviewed by faculty, audit log and verified downloads.' }],
  [/^\/downloads/, { title: 'Downloads', description: 'Proctify Teacher and Student Kiosk installer availability for college labs, including first-release status.' }],
  [/^\/setup/, { title: 'Lab Setup Guide', description: 'Install Proctify in a Windows or Ubuntu college lab: Teacher on the teacher PC, Student Kiosk on student PCs, pair once, run a practice exam.' }],
  [/^\/support/, { title: 'Support & FAQ', description: 'Help for faculty and lab staff: package pulls, seating, readiness, offline exams, results sync, and frequently asked questions.' }],
  [/^\/changelog/, { title: 'Changelog', description: 'What is new in each Proctify release for Windows and Ubuntu labs.' }],
  [/^\/status/, { title: 'Service Status', description: 'Proctify service status. Lab exams run fully offline; online services prepare, publish and sync.' }],
  [/^\/contact/, { title: 'Contact', description: 'Contact the Proctify team about using Proctify for lab examinations in your college.' }],
  [/^\/faculty/, { title: 'Faculty Portal', description: 'The Faculty Portal is a separate secure workspace for faculty.', noindex: true }],
  [/^\/thank-you/, { title: 'Thank You', description: 'Thank you — your message is ready to send.', noindex: true }],
  [/^\/privacy/, { title: 'Privacy Policy', description: 'Where Proctify data lives: Faculty Portal, lab teacher PC and student kiosks. No online student mode.' }],
  [/^\/terms/, { title: 'Terms of Service', description: 'Terms for the Proctify website, Faculty Portal and offline lab examination software.' }],
  [/^\/cookies/, { title: 'Cookie Policy', description: 'Essential local storage only. No tracking or advertising cookies.' }],
  [/^\/license/, { title: 'Licence', description: 'Proctify software licence and third-party licence attributions.' }],
  [/^\/acceptable-use/, { title: 'Acceptable Use', description: 'Acceptable use rules for Proctify institutions, faculty and students.' }],
  [/^\/data-retention/, { title: 'Data Retention', description: 'How long Faculty Portal, lab and results data is kept, and how deletion works.' }],
];

function RouteMeta() {
  const { pathname } = useLocation();
  const meta = ROUTE_META.find(([re]) => re.test(pathname))?.[1]
    ?? { title: 'Page Not Found', description: 'This Proctify page does not exist.', noindex: true };
  usePageMeta(meta);
  return null;
}

function CanonicalPath() {
  const { pathname, search, hash } = useLocation();
  const canonical = pathname === '/' ? '/' : pathname.toLowerCase().replace(/\/+$/, '');
  if (canonical !== pathname) return <Navigate to={`${canonical}${search}${hash}`} replace />;
  return null;
}

function ScrollManager() {
  const location = useLocation();
  const navigationType = useNavigationType();
  const { pathname, hash, key } = location;
  // Save scroll position continuously for the current history entry, so
  // Back/Forward returns to exactly where the user left the page.
  useEffect(() => {
    if ('scrollRestoration' in window.history) window.history.scrollRestoration = 'manual';
    let ticking = false;
    const save = () => {
      if (ticking) return; ticking = true;
      requestAnimationFrame(() => {
        ticking = false;
        try { sessionStorage.setItem(`proctify-scroll:${key}`, String(window.scrollY)); } catch { /* private mode */ }
      });
    };
    window.addEventListener('scroll', save, { passive: true });
    return () => window.removeEventListener('scroll', save);
  }, [key]);
  useEffect(() => {
    if (hash) {
      let id = hash.slice(1);
      try { id = decodeURIComponent(id); } catch { /* keep raw id */ }
      const scroll = () => document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      const frame = requestAnimationFrame(scroll);
      const timer = window.setTimeout(scroll, 120);
      return () => { cancelAnimationFrame(frame); window.clearTimeout(timer); };
    }
    if (navigationType === 'POP') {
      // Back/Forward: restore where the user left this page.
      let y = 0;
      try { y = Number(sessionStorage.getItem(`proctify-scroll:${key}`) ?? 0) || 0; } catch { y = 0; }
      const restore = () => window.scrollTo({ top: y, left: 0, behavior: 'instant' as ScrollBehavior });
      restore();
      const frame = requestAnimationFrame(restore);
      const timer = window.setTimeout(restore, 120);
      return () => { cancelAnimationFrame(frame); window.clearTimeout(timer); };
    }
    // New navigation starts at top.
    window.scrollTo({ top: 0, left: 0, behavior: 'instant' as ScrollBehavior });
    requestAnimationFrame(() => window.scrollTo(0, 0));
  }, [pathname, hash, key, navigationType]);
  return null;
}

function RouteTransition({ children }: { children: ReactNode }) {
  const { pathname } = useLocation();
  return <div key={pathname} className="route-enter">{children}</div>;
}

export default function App() {
  return (
    <BrowserRouter>
      <CanonicalPath />
      <RouteMeta />
      <ScrollManager />
      <Analytics />
      <SiteHeader />
      <div id="main-content" tabIndex={-1}>
      <RouteTransition>
      <Routes>
        <Route path="/" element={<Landing />} />
        <Route path="/guide" element={<Guide />} />
        <Route path="/security" element={<Security />} />
        <Route path="/downloads" element={<DownloadsPage />} />
        <Route path="/setup" element={<Setup />} />
        <Route path="/support" element={<Support />} />
        <Route path="/contact" element={<Contact />} />
        <Route path="/changelog" element={<Changelog />} />
        <Route path="/status" element={<Status />} />
        <Route path="/faculty" element={<FacultyPlaceholder />} />
        <Route path="/privacy" element={<Privacy />} />
        <Route path="/terms" element={<Terms />} />
        <Route path="/cookies" element={<Cookies />} />
        <Route path="/license" element={<Licence />} />
        <Route path="/acceptable-use" element={<AcceptableUse />} />
        <Route path="/data-retention" element={<DataRetention />} />
        <Route path="/thank-you" element={<ThankYou />} />
        <Route path="*" element={<NotFound />} />
      </Routes>
      </RouteTransition>
      </div>
      <SiteFooter />
      <BackToTop />
      <StickyMobileCta />
      <CookieConsent />
    </BrowserRouter>
  );
}
