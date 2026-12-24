import { BrowserRouter, Route, Routes, useLocation } from 'react-router-dom';
import Landing from './pages/Landing';
import Setup from './pages/Setup';
import NotFound from './pages/NotFound';
import ThankYou from './pages/ThankYou';
import Contact from './pages/Contact';
import { Privacy, Terms, Cookies, Licence, AcceptableUse, DataRetention } from './pages/Legal';
import CookieConsent from './components/CookieConsent';
import Analytics from './components/Analytics';
import StickyMobileCta from './components/StickyMobileCta';
import { usePageMeta, DEFAULT_META, type PageMeta } from './lib/usePageMeta';

// Download-only website: Proctify details, LAN setup guide and installer
// downloads. Online exam mode was removed 2026-12-23 (git history preserves
// it) while the LAN system is finished end to end.
const ROUTE_META: Array<[RegExp, PageMeta]> = [
  [/^\/$/, DEFAULT_META],
  [/^\/setup/, { title: 'Lab Setup Guide', description: 'Install Proctify in your college lab: server on the teacher PC, kiosk on student PCs, publish and exams open full-screen.' }],
  [/^\/contact/, { title: 'Contact', description: 'Contact the Proctify team about offline LAN exams for your college lab.' }],
  [/^\/thank-you/, { title: 'Thank You', description: 'Thank you — your message was received.', noindex: true }],
  [/^\/privacy/, { title: 'Privacy Policy', description: 'Proctify runs offline in your lab; exam data stays on college systems. Website privacy details.' }],
  [/^\/terms/, { title: 'Terms of Service', description: 'Terms for downloading and using the Proctify LAN examination software.' }],
  [/^\/cookies/, { title: 'Cookie Policy', description: 'This website uses only essential local storage. No tracking or advertising cookies.' }],
  [/^\/license/, { title: 'Licence', description: 'Proctify software licence and third-party licence attributions.' }],
  [/^\/acceptable-use/, { title: 'Acceptable Use', description: 'Acceptable use rules for Proctify institutions, faculty and students.' }],
  [/^\/data-retention/, { title: 'Data Retention', description: 'LAN exam data stays on college systems under college retention policy.' }],
];

function RouteMeta() {
  const { pathname } = useLocation();
  const meta = ROUTE_META.find(([re]) => re.test(pathname))?.[1]
    ?? { title: 'Page Not Found', description: 'This Proctify page does not exist.', noindex: true };
  usePageMeta(meta);
  return null;
}

export default function App() {
  return (
    <BrowserRouter>
      <RouteMeta />
      <Analytics />
      <Routes>
        <Route path="/" element={<Landing />} />
        <Route path="/setup" element={<Setup />} />
        <Route path="/privacy" element={<Privacy />} />
        <Route path="/terms" element={<Terms />} />
        <Route path="/cookies" element={<Cookies />} />
        <Route path="/license" element={<Licence />} />
        <Route path="/acceptable-use" element={<AcceptableUse />} />
        <Route path="/data-retention" element={<DataRetention />} />
        <Route path="/contact" element={<Contact />} />
        <Route path="/thank-you" element={<ThankYou />} />
        <Route path="*" element={<NotFound />} />
      </Routes>
      <StickyMobileCta />
      <CookieConsent />
    </BrowserRouter>
  );
}
