import { useEffect } from 'react';
import { BrowserRouter, Navigate, Route, Routes, useLocation } from 'react-router-dom';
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
  const { pathname, hash } = useLocation();
  useEffect(() => {
    if ('scrollRestoration' in window.history) window.history.scrollRestoration = 'manual';
    if (!hash) { window.scrollTo({ top: 0, left: 0, behavior: 'instant' as ScrollBehavior }); requestAnimationFrame(() => window.scrollTo(0, 0)); return; }
    let id = hash.slice(1);
    try { id = decodeURIComponent(id); } catch { /* keep raw id */ }
    const scroll = () => document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    const frame = requestAnimationFrame(scroll);
    const timer = window.setTimeout(scroll, 120);
    return () => { cancelAnimationFrame(frame); window.clearTimeout(timer); };
  }, [pathname, hash]);
  return null;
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
      <Routes>
        <Route path="/" element={<Landing />} />
        <Route path="/guide" element={<Guide />} />
        <Route path="/security" element={<Security />} />
        <Route path="/downloads" element={<DownloadsPage />} />
        <Route path="/setup" element={<Setup />} />
        <Route path="/support" element={<Support />} />
        <Route path="/contact" element={<Contact />} />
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
      </div>
      <SiteFooter />
      <BackToTop />
      <StickyMobileCta />
      <CookieConsent />
    </BrowserRouter>
  );
}
