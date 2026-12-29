import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { User } from '@supabase/supabase-js';
import ImportPanel from './components/ImportPanel';
import type { ImportKind, PreviewRow } from './lib/imports';
import {
  buildExamPackage, downloadJson, packageFilename, verifyPackage,
} from './lib/packageCrypto';
import {
  deleteRemote, fetchRemote, isEmptyData, loadLocal, pushAllRemote,
  saveLocal, seedDemoData, upsertRemote, type TableName,
} from './lib/store';
import {
  profileFromUser, signInWithGmail, signOut, supabase, supabaseAnonKey,
  supabaseConfigured, supabaseUrl, upsertProfile,
} from './lib/supabase';
import {
  createLabPairing, getLabPackageKey, isActiveLabPairing,
  listLabPairings, revokeLabPairing, type LabPairing,
} from './lib/labPairing';
import type {
  ExamDraft, FacultyProfile, PackageRow, PortalData, QuestionRow,
  RegistryRow, ResultAttempt, ResultRow, StudentRow,
} from './lib/types';
import { emptyData, normalizeCode, parseAliases, uid } from './lib/types';
import { formatPackageDateTime, packageTimestampToIso } from './lib/dateTime';

type Tab = 'overview' | 'classes' | 'subjects' | 'students' | 'questions' | 'exams' | 'publish' | 'labs' | 'results';
// Demo mode is a local development aid only: production builds never
// offer it (faculty must sign in with Google).
const DEMO_ALLOWED = import.meta.env.DEV;
type Mode = 'supabase' | 'demo';

interface Ctx {
  data: PortalData;
  facultyId: string;
  mode: Mode;
  applyUpserts: (entries: [TableName, any][]) => Promise<void>;
  removeRow: (table: TableName, id: string) => Promise<void>;
  notify: (msg: string) => void;
  /** Second arg only for Publish: the exam the faculty explicitly
   *  clicked Publish on. Sidebar Publish passes nothing, so the
   *  Publish tab never defaults to the latest draft. */
  go: (tab: Tab, publishDraftId?: string) => void;
}

const now = () => new Date().toISOString();
const byCode = (rows: RegistryRow[], code: string) => { const n=normalizeCode(code); return rows.find((r)=>r.code===n || (r.aliases||[]).some((a)=>normalizeCode(a)===n)); };

/* ------------------------------------------------------------------ */
/* App shell: Gmail login (Supabase) or clearly-labelled demo mode     */
/* ------------------------------------------------------------------ */

export default function App() {
  const [tab, setTab] = useState<Tab>('overview');
  const [publishDraftId, setPublishDraftId] = useState('');
  const [mode, setMode] = useState<Mode | null>(null);
  const [profile, setProfile] = useState<FacultyProfile | null>(null);
  const [data, setData] = useState<PortalData>(emptyData());
  const [loading, setLoading] = useState(supabaseConfigured);
  const [banner, setBanner] = useState('');
  const [toast, setToast] = useState('');
  const [syncNote, setSyncNote] = useState('');
  const loadedFor = useRef<string>('');
  const [navOpen, setNavOpen] = useState(false);
  const [collapsed, setCollapsed] = useState<boolean>(() => {
    try { return localStorage.getItem('proctify-faculty-sidebar-collapsed') === '1'; } catch { return false; }
  });
  const [accountOpen, setAccountOpen] = useState(false);
  const accountRef = useRef<HTMLDivElement>(null);
  const mainRef = useRef<HTMLElement>(null);
  useEffect(() => {
    try { localStorage.setItem('proctify-faculty-sidebar-collapsed', collapsed ? '1' : '0'); } catch { /* private mode */ }
  }, [collapsed]);
  useEffect(() => {
    if (!accountOpen) return;
    const onPointer = (e: MouseEvent) => {
      if (accountRef.current && !accountRef.current.contains(e.target as Node)) setAccountOpen(false);
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { setAccountOpen(false); setNavOpen(false); } };
    document.addEventListener('mousedown', onPointer);
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('mousedown', onPointer); document.removeEventListener('keydown', onKey); };
  }, [accountOpen]);
  useEffect(() => { setNavOpen(false); setAccountOpen(false); mainRef.current?.scrollTo({ top: 0 }); }, [tab]);
  const toastTimer = useRef<number>(0);

  const facultyId = profile?.id || '';
  const notify = useCallback((msg: string) => {
    setToast(msg);
    window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(''), 4500);
  }, []);

  const loadData = useCallback(async (fid: string, remote: boolean) => {
    const local = loadLocal(fid);
    if (!remote) {
      setData(local && !isEmptyData(local) ? local : seedDemoData(fid));
      return;
    }
    try {
      const remoteData = await fetchRemote(fid);
      if (local && !isEmptyData(local)) {
        // Union by id: rows created offline on this device are kept and
        // pushed up; everything else follows Supabase.
        const merged = { ...remoteData };
        (Object.keys(merged) as TableName[]).forEach((t) => {
          const ids = new Set((merged[t] as any[]).map((r) => r.id));
          const localOnly = (local[t] as any[]).filter((r) => !ids.has(r.id));
          (merged as any)[t] = [...(merged[t] as any[]), ...localOnly];
        });
        setData(merged);
        const localOnlyCount = (Object.keys(merged) as TableName[]).reduce((n,t)=>n+((merged[t] as any[]).length-(remoteData[t] as any[]).length),0);
        if (localOnlyCount>0) { await pushAllRemote(merged); setSyncNote('Saved online.'); }
        else setSyncNote('Saved online.');
      } else {
        setData(remoteData);
        setSyncNote('Saved online.');
      }
    } catch (e: any) {
      setData(local || emptyData());
      setBanner(`Could not load online (${e.message}). Working from this browser — `
        + 'check that supabase/schema.sql has been run in this project.');
    }
  }, []);

  const enterSupabaseUser = useCallback(async (user: User) => {
    if (loadedFor.current === user.id) return;
    loadedFor.current = user.id;
    setMode('supabase');
    try {
      setProfile(await upsertProfile(user)); // auto-create profile on first login
    } catch (e: any) {
      setProfile(profileFromUser(user));
      setBanner(`${e.message} — run supabase/schema.sql, then reload. Local cache is active meanwhile.`);
    }
    await loadData(user.id, true);
    setLoading(false);
  }, [loadData]);

  useEffect(() => {
    if (!supabase) { setLoading(false); return; }
    const oauthError = new URLSearchParams(window.location.search).get('error_description') || new URLSearchParams(window.location.hash.slice(1)).get('error_description');
    if (oauthError) setBanner(`Google sign-in failed: ${oauthError}`);
    supabase.auth.getSession().then(({ data: s, error }) => {
      if (error) { setBanner(error.message); setLoading(false); }
      else if (s.session?.user) void enterSupabaseUser(s.session.user);
      else setLoading(false);
    }).catch((e:any)=>{ setBanner(e.message||String(e)); setLoading(false); });
    const { data: sub } = supabase.auth.onAuthStateChange((event, session) => {
      if (event==='SIGNED_OUT' || !session?.user) { loadedFor.current=''; setMode(null); setProfile(null); setData(emptyData()); setLoading(false); return; }
      if (loadedFor.current && loadedFor.current!==session.user.id) loadedFor.current='';
      void enterSupabaseUser(session.user);
    });
    return () => sub.subscription.unsubscribe();
  }, [enterSupabaseUser]);

  useEffect(() => {
    if (facultyId && loadedFor.current === facultyId) saveLocal(facultyId, data);
    if (facultyId && mode === 'demo') saveLocal(facultyId, data);
  }, [data, facultyId, mode]);

  const enterDemo = async () => {
    if (!DEMO_ALLOWED) return;
    loadedFor.current = 'demo-faculty';
    setMode('demo');
    setProfile({ id: 'demo-faculty', email: 'demo@proctify.local', full_name: 'Demo Faculty', avatar_url: null });
    await loadData('demo-faculty', false);
  };

  const leave = async () => {
    if (mode === 'supabase') await signOut();
    try{localStorage.removeItem(`proctify-faculty-portal:${facultyId}`);sessionStorage.removeItem('proctify-package-key');sessionStorage.removeItem('proctify-selected-lab-id');}catch{}
    loadedFor.current = '';
    setMode(null); setProfile(null); setData(emptyData()); setBanner(''); setSyncNote('');
  };

  const removingRef = useRef<Set<string>>(new Set()); const applyUpserts = useCallback(async (entries: [TableName, any][]) => {
    setData((prev) => {
      const next = { ...prev };
      for (const [table, row] of entries) {
        const rows = [...(next[table] as any[])];
        const i = rows.findIndex((r) => r.id === row.id);
        if (i >= 0) rows[i] = row; else rows.push(row);
        (next as any)[table] = rows;
      }
      return next;
    });
    if (mode === 'supabase') {
      try {
        for (const [table, row] of entries) await upsertRemote(table, row);
        setSyncNote(`Saved · ${new Date().toLocaleTimeString()}`);
      } catch (e: any) {
        setBanner(`Saved in this browser, but online save failed: ${e.message}`); throw e;
      }
    }
  }, [mode]);

  const removeRow = useCallback(async (table: TableName, id: string) => { const removeKey = table + ':' + id; if (removingRef.current.has(removeKey)) return; removingRef.current.add(removeKey); setBanner('Deleting… please wait.'); try {
    setData((prev) => ({ ...prev, [table]: (prev[table] as any[]).filter((r) => r.id !== id) }));
    if (mode === 'supabase') {
      try { await deleteRemote(table, id, facultyId); }
      catch (e: any) { setBanner(`Deleted in this browser, but online delete failed: ${e.message}`); throw e; }
    }
  } finally { removingRef.current.delete(removeKey); setBanner((b) => (b === 'Deleting… please wait.' ? '' : b)); } }, [mode, facultyId]);

  if (window.location.pathname !== '/') return <PortalNotFound />;
  if (loading) return <div className="center-page"><p className="muted">Loading Faculty Portal…</p></div>;
  if (!mode || !profile) {
    return (
      <LoginScreen
        onDemo={enterDemo}
        onGmail={async () => {
          try { await signInWithGmail(); }
          catch (e: any) { setBanner(e.message || String(e)); }
        }}
        banner={banner}
      />
    );
  }

  const go = (next: Tab, draftId?: string) => {
    if (next === 'publish') setPublishDraftId(draftId || '');
    setTab(next);
  };
  const ctx: Ctx = { data, facultyId, mode, applyUpserts, removeRow, notify, go };
  const navGroups: { label: string; items: [Tab, string][] }[] = [
    { label: 'Overview', items: [['overview', 'Home']] },
    { label: 'Prepare', items: [['classes', 'Classes'], ['subjects', 'Subjects'], ['students', 'Students'], ['questions', 'Questions']] },
    { label: 'Exam', items: [['exams', 'Exams'], ['publish', 'Publish'], ['labs', 'Labs']] },
    { label: 'After exam', items: [['results', 'Results']] },
  ];
  const pageTitle = navGroups.flatMap((g) => g.items).find(([key]) => key === tab)?.[1] || 'Home';
  const initials = (profile.full_name || profile.email || 'F')
    .split(/[\s@.]+/).filter(Boolean).map((n) => n[0]).join('').slice(0, 2).toUpperCase();

  return (
    <div className={`app-shell${collapsed ? ' collapsed' : ''}`}>
      {navOpen && <div className="nav-overlay" onClick={() => setNavOpen(false)} />}
      <aside className={`sidebar${navOpen ? ' open' : ''}`} data-shell="sidebar" aria-label="Faculty">
        <div className="sidebar-brand">
          <BrandMark size={28} />
          <span className="sidebar-brand-text">
            <strong>Proctify</strong>
            <small>Faculty Portal</small>
          </span>
        </div>
        <nav className="sidebar-nav" data-shell="sidebar-nav" aria-label="Faculty sections">
          {navGroups.map((group) => (
            <div key={group.label} className="nav-group">
              <div className="nav-group-label">{group.label}</div>
              {group.items.map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  title={collapsed ? label : undefined}
                  aria-current={tab === key ? 'page' : undefined}
                  className={tab === key ? 'nav-item active' : 'nav-item'}
                  onClick={() => go(key)}
                >
                  <span className="nav-initial" aria-hidden="true">{label[0]}</span><span className="nav-label">{label}</span>
                </button>
              ))}
            </div>
          ))}
        </nav>
        <div className="sidebar-foot">
          <span>Prepare anywhere.</span>
          <span>Exams run only in the lab.</span>
        </div>
      </aside>

      <div className="shell-main">
        <header className="topbar" data-shell="topbar">
          <div className="row gap">
            <button type="button" className="btn ghost small nav-toggle" aria-label="Open menu" aria-expanded={navOpen} onClick={() => setNavOpen(true)}>☰</button>
            <button type="button" className="btn ghost small collapse-toggle" aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'} aria-pressed={collapsed} title={collapsed ? 'Expand sidebar' : 'Collapse sidebar'} onClick={() => setCollapsed(!collapsed)}>
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="2"/><path d="M9 3v18"/></svg>
            </button>
            <div className="page-context">
              <strong>{pageTitle}</strong>
              <span>{mode === 'demo' ? 'Demo · local data only' : (syncNote || 'Saved online')}</span>
            </div>
          </div>
          <div className="account" ref={accountRef}>
            <button type="button" className="account-btn" aria-haspopup="menu" aria-expanded={accountOpen} aria-label={`Account: ${profile.full_name || profile.email}`} onClick={() => setAccountOpen((v) => !v)}>
              <span className="avatar">{initials}</span>
              <span className="account-name">
                <strong>{profile.full_name || profile.email}</strong>
                <small>{profile.email}</small>
              </span>
              <span aria-hidden="true" className="muted">▾</span>
            </button>
            {accountOpen && (
              <div className="account-menu" role="menu" aria-label="Account">
                <div className="account-menu-head">
                  <strong>{profile.full_name || profile.email}</strong>
                  <span>{profile.email}</span>
                  <span>{mode === 'demo' ? 'Demo mode' : 'Google account'}</span>
                </div>
                <a role="menuitem" href={WEBSITE_URL} target="_blank" rel="noopener noreferrer">Proctify website</a>
                <a role="menuitem" href={`${WEBSITE_URL}/support`} target="_blank" rel="noopener noreferrer">Support</a>
                <button type="button" role="menuitem" onClick={leave}>Sign out</button>
              </div>
            )}
          </div>
        </header>

        <main className="main" data-shell="main-scroll" ref={mainRef}>
          <div className="main-inner">
            {mode === 'demo' && (
              <p className="alert warn demo-banner">
                <strong>Demo mode</strong> — local sample data, nothing is uploaded. Publishing needs a Google account with a paired lab.
              </p>
            )}
            {banner && <p className="alert error" role="alert">{banner} <button className="btn ghost small" onClick={() => setBanner('')}>Dismiss</button></p>}
            <div key={tab} className="route-enter">
            {tab === 'overview' && <Overview ctx={ctx} syncNote={syncNote} profile={profile} />}
            {tab === 'classes' && <RegistrySection ctx={ctx} kind="classes" />}
            {tab === 'subjects' && <RegistrySection ctx={ctx} kind="subjects" />}
            {tab === 'students' && <StudentsSection ctx={ctx} />}
            {tab === 'questions' && <QuestionsSection ctx={ctx} />}
            {tab === 'exams' && <ExamsSection ctx={ctx} />}
            {tab === 'publish' && <PublishSection ctx={ctx} initialDraftId={publishDraftId} />}
            {tab === 'labs' && <LabsSection ctx={ctx} />}
            {tab === 'results' && <ResultsSection ctx={ctx} refresh={() => loadData(facultyId, mode === 'supabase')} />}
            </div>
            <PortalFooter />
          </div>
        </main>
      </div>
      {toast && <div className="toast" role="status" aria-live="polite">{toast}</div>}
    </div>
  );
}


const WEBSITE_URL = 'https://proctify.pages.dev';

function BrandMark({ size = 26 }: { size?: number }) {
  return (
    <svg viewBox="0 0 32 32" width={size} height={size} role="img" aria-label="Proctify logo">
      <rect x="1" y="1" width="30" height="30" rx="8" fill="#1d4e89" />
      <path d="M10 23V9h6.2a5 5 0 0 1 0 10H13" fill="none" stroke="#fff" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" />
      <circle cx="22.5" cy="22.5" r="2.4" fill="#d7e1ec" />
    </svg>
  );
}

function GoogleMark() {
  return (
    <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true">
      <path fill="#4285F4" d="M23.5 12.3c0-.9-.1-1.5-.3-2.2H12v4.3h6.5c-.1 1.1-.8 2.7-2.4 3.8l3.7 2.9c2.3-2.1 3.7-5.1 3.7-8.8z"/>
      <path fill="#34A853" d="M12 24c3.2 0 5.9-1.1 7.9-2.9l-3.7-2.9c-1 .7-2.4 1.2-4.2 1.2-3.2 0-5.9-2.1-6.8-5l-3.9 3C3.2 21.3 7.3 24 12 24z"/>
      <path fill="#FBBC05" d="M5.2 14.4c-.2-.7-.4-1.5-.4-2.4s.1-1.7.4-2.4l-3.9-3C.5 8.2 0 10 0 12s.5 3.8 1.3 5.4l3.9-3z"/>
      <path fill="#EA4335" d="M12 4.7c1.8 0 3 .8 3.7 1.4l3.3-3.2C17.9 1.1 15.2 0 12 0 7.3 0 3.2 2.7 1.3 6.6l3.9 3c.9-2.9 3.6-4.9 6.8-4.9z"/>
    </svg>
  );
}

function PortalFooter() {
  return (
    <footer className="portal-footer">
      <span>© {new Date().getFullYear()} Proctify Faculty Portal</span>
      <nav aria-label="Portal links">
        <a href={WEBSITE_URL}>Website</a>
        <a href={`${WEBSITE_URL}/privacy`}>Privacy</a>
        <a href={`${WEBSITE_URL}/terms`}>Terms</a>
        <a href={`${WEBSITE_URL}/support`}>Support</a>
        <a href="mailto:proctify.support@gmail.com">Contact</a>
      </nav>
    </footer>
  );
}

function PortalNotFound() {
  return (
    <div className="center-page">
      <section className="card login-card">
        <BrandMark size={44} />
        <p className="eyebrow">404</p>
        <h1>Page not found</h1>
        <p className="muted">This Faculty Portal page does not exist or has moved.</p>
        <div className="row gap wrap">
          <a className="btn" href="/">Faculty Portal home</a>
          <a className="btn secondary" href={`${WEBSITE_URL}/support`}>Support</a>
        </div>
        <PortalFooter />
      </section>
    </div>
  );
}

function LoginScreen({ onDemo, onGmail, banner }: {
  onDemo: () => void; onGmail: () => void; banner: string;
}) {
  return (
    <div className="center-page">
      <section className="card login-card">
        <BrandMark size={44} />
        <h1>Proctify Faculty Portal</h1>
        <p className="muted">
          Prepare your classes, students, questions and exam drafts, then publish a
          signed package for the college lab. Students never write online — the exam
          runs only on lab kiosk PCs, offline.
        </p>
        {banner && <p className="alert error">{banner}</p>}
        {supabaseConfigured ? (
          <>
            <button type="button" className="btn google" onClick={onGmail}>
              <GoogleMark /> Continue with Google
            </button>
            <p className="muted small">
              First login creates your faculty account automatically. You only ever
              see your own classes, subjects, students, questions and results.
            </p>
            {DEMO_ALLOWED && (<>
              <div className="divider"><span>or</span></div>
              <button type="button" className="btn secondary wide" onClick={onDemo}>
                Try the local demo (no account)
              </button>
            </>)}
          </>
        ) : (
          <>
            <p className="alert warn">
              <strong>Faculty login is not configured yet.</strong>{' '}
              {DEMO_ALLOWED
                ? <>Set <code>VITE_SUPABASE_URL</code> and <code>VITE_SUPABASE_ANON_KEY</code> for Google sign-in, or use the local demo (development only).</>
                : <>Please contact <a href="mailto:proctify.support@gmail.com">proctify.support@gmail.com</a>.</>}
            </p>
            {DEMO_ALLOWED && <button type="button" className="btn wide" onClick={onDemo}>Enter demo mode</button>}
          </>
        )}
        <div className="login-help">
          <strong>Need help signing in?</strong>
          <p className="muted small">Use any faculty Google account. There is no separate Proctify password to reset. If Google sign-in fails, try again or contact support.</p>
          <div className="row gap wrap">
            <a className="btn secondary" href={`${WEBSITE_URL}/support`}>Sign-in help</a>
            <a className="btn secondary" href={`${WEBSITE_URL}/guide`}>How Proctify works</a>
            <a className="btn secondary" href="mailto:proctify.support@gmail.com">Email support</a>
          </div>
        </div>
        <p className="muted small consent-note">
          By continuing, you agree to the <a href={`${WEBSITE_URL}/terms`}>Terms of Service</a> and
          acknowledge the <a href={`${WEBSITE_URL}/privacy`}>Privacy Policy</a>. Your Google account email
          address and profile are used only to create and secure your faculty account.
        </p>
        <PortalFooter />
      </section>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Overview                                                            */
/* ------------------------------------------------------------------ */

function Overview({ ctx, syncNote, profile }: { ctx: Ctx; syncNote: string; profile: FacultyProfile }) {
  const { data } = ctx;
  const [labs, setLabs] = useState<LabPairing[] | null>(null);
  useEffect(() => {
    if (ctx.mode !== 'supabase') { setLabs([]); return; }
    let live = true;
    listLabPairings()
      .then((rows) => { if (live) setLabs(rows.filter((l) => isActiveLabPairing(l))); })
      .catch(() => { if (live) setLabs([]); });
    return () => { live = false; };
  }, [ctx.mode]);

  const drafts = data.exam_drafts.filter((e) => e.status === 'draft');
  const recentExams = [...data.exam_drafts]
    .sort((a, b) => (b.updated_at || '').localeCompare(a.updated_at || ''))
    .slice(0, 5);
  const latestResult = [...data.results]
    .sort((a, b) => (b.created_at || '').localeCompare(a.created_at || ''))[0];

  // One clear next action from real state — never invented.
  const next: { title: string; detail: string; action: string; tab: Tab; draftId?: string } =
    data.classes.length === 0
      ? { title: 'Create your first class', detail: 'Add a class (for example III CSE-A), then import its students.', action: 'Create class', tab: 'classes' }
      : data.students.length === 0
        ? { title: 'Import your students', detail: 'Upload CSV, Excel or PDF, review the preview, then save.', action: 'Import students', tab: 'students' }
        : data.questions.length === 0
          ? { title: 'Add questions', detail: 'Type questions or import them with a reviewed preview.', action: 'Add questions', tab: 'questions' }
          : data.exam_drafts.length === 0
            ? { title: 'Create your first exam', detail: 'Pick class, subject, duration and seating. No date or time needed.', action: 'New exam', tab: 'exams' }
            : drafts.length > 0
              ? { title: `Publish “${drafts[0].title}” to the lab`, detail: 'The lab receives it in Receive Exam and runs it offline on kiosks.', action: 'Publish to lab', tab: 'publish', draftId: drafts[0].id }
              : latestResult
                ? { title: 'Results are in', detail: `${latestResult.exam_title} · ${latestResult.attempts.length} attempt(s) received from the lab.`, action: 'View results', tab: 'results' }
                : { title: 'Everything is ready', detail: 'Create another exam, or check your paired labs before the next slot.', action: 'New exam', tab: 'exams' };

  const summary: [string, number, Tab][] = [
    ['Classes', data.classes.length, 'classes'],
    ['Students', data.students.length, 'students'],
    ['Questions', data.questions.length, 'questions'],
    ['Drafts', drafts.length, 'exams'],
    ['Published', data.packages.length, 'publish'],
    ['Result sets', data.results.length, 'results'],
  ];

  return (
    <>
      <section className="dash-head">
        <div>
          <h2>Welcome{profile.full_name ? `, ${profile.full_name.split(' ')[0]}` : ''}</h2>
          <p className="muted">{profile.email} · {ctx.mode === 'demo' ? 'Demo (local only)' : 'Google account'}{syncNote ? ` · ${syncNote}` : ''}</p>
        </div>
        <div className="row gap wrap">
          <button className="btn" onClick={() => ctx.go('exams')}>New exam</button>
          <button className="btn secondary" onClick={() => ctx.go('publish')}>Publish to lab</button>
        </div>
      </section>

      <section className="card next-action">
        <div>
          <span className="eyebrow-inline">Next action</span>
          <h3>{next.title}</h3>
          <p className="muted">{next.detail}</p>
        </div>
        <button className="btn" onClick={() => ctx.go(next.tab, next.draftId)}>{next.action} →</button>
      </section>

      <div className="summary-strip" aria-label="Your data summary">
        {summary.map(([label, n, tab]) => (
          <button key={label} className="summary-item" onClick={() => ctx.go(tab)}>
            <strong>{n}</strong><span>{label}</span>
          </button>
        ))}
      </div>

      <div className="dash-grid">
        <section className="card">
          <div className="row between">
            <h3>Recent exams</h3>
            <button className="btn ghost small" onClick={() => ctx.go('exams')}>All exams</button>
          </div>
          {recentExams.length === 0 ? (
            <div className="empty-state">
              <p>No exams yet.</p>
              <button className="btn secondary" onClick={() => ctx.go('exams')}>Create your first exam</button>
            </div>
          ) : (
            <ul className="dash-list">
              {recentExams.map((e) => (
                <li key={e.id}>
                  <button className="dash-row" onClick={() => ctx.go(e.status === 'draft' ? 'publish' : 'exams', e.status === 'draft' ? e.id : undefined)}>
                    <span className="grow">
                      <strong>{e.title}</strong>
                      <small>{e.class_code} · {e.subject_code} · {e.duration_minutes} min · {e.seating_mode === 'toast' ? 'Toast' : 'Normal'} seating</small>
                    </span>
                    <span className={e.status === 'published' ? 'badge ok' : 'badge'}>{e.status === 'published' ? 'Published' : 'Draft'}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
          <div className="row gap wrap quick-actions">
            <button className="btn secondary small" onClick={() => ctx.go('students')}>Import students</button>
            <button className="btn secondary small" onClick={() => ctx.go('questions')}>Import questions</button>
            <button className="btn secondary small" onClick={() => ctx.go('classes')}>Classes</button>
          </div>
        </section>

        <div className="dash-side">
          <section className="card">
            <div className="row between">
              <h3>Labs</h3>
              <button className="btn ghost small" onClick={() => ctx.go('labs')}>Manage</button>
            </div>
            {ctx.mode === 'demo' ? (
              <p className="muted small">Lab pairing needs a Google account. In the lab, pair once with a 6-digit code.</p>
            ) : labs === null ? (
              <p className="muted small">Checking paired labs…</p>
            ) : labs.length === 0 ? (
              <div className="empty-state">
                <p>No lab paired yet.</p>
                <button className="btn secondary" onClick={() => ctx.go('labs')}>Pair a lab</button>
              </div>
            ) : (
              <ul className="dash-list">
                {labs.map((l) => (
                  <li key={l.id} className="dash-row static">
                    <span className="grow"><strong>{l.lab_name}</strong><small>Paired lab</small></span>
                    <span className="badge ok">Paired</span>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section className="card">
            <div className="row between">
              <h3>Latest results</h3>
              <button className="btn ghost small" onClick={() => ctx.go('results')}>All results</button>
            </div>
            {!latestResult ? (
              <p className="muted small">No results yet. After the lab ends an exam, results appear here automatically.</p>
            ) : (
              <button className="dash-row" onClick={() => ctx.go('results')}>
                <span className="grow">
                  <strong>{latestResult.exam_title}</strong>
                  <small>{latestResult.class_code} · {latestResult.subject_code} · {latestResult.attempts.length} attempt(s)</small>
                </span>
                <span aria-hidden="true">→</span>
              </button>
            )}
          </section>
        </div>
      </div>

      <p className="muted small dash-note">
        Simple flow: prepare once → create exam → Publish to lab → lab runs it offline on kiosks → results come back here.
        There is no online student mode; answer keys stay encrypted until the lab server.
      </p>
    </>
  );
}

/* ------------------------------------------------------------------ */
/* Import saving (shared): preview rows -> rows, auto-creating any     */
/* class/subject codes the import references.                          */
/* ------------------------------------------------------------------ */

function importSaver(ctx: Ctx, kind: ImportKind) {
  return async (rows: PreviewRow[]): Promise<string> => {
    const { data, facultyId } = ctx;
    const entries: [TableName, any][] = [];
    const classes = [...data.classes];
    const subjects = [...data.subjects];
    const ensureClass = (codeRaw: string, nameRaw?: string) => {
      const code = normalizeCode(codeRaw);
      let row = classes.find((c) => c.code === code);
      if (!row) {
        row = { id: uid(), faculty_id: facultyId, code, name: (nameRaw || '').trim() || code, aliases: [] };
        classes.push(row); entries.push(['classes', row]);
      }
      return row;
    };
    const ensureSubject = (codeRaw: string, nameRaw?: string) => {
      const code = normalizeCode(codeRaw);
      let row = subjects.find((s) => s.code === code);
      if (!row) {
        row = { id: uid(), faculty_id: facultyId, code, name: (nameRaw || '').trim() || code, aliases: [] };
        subjects.push(row); entries.push(['subjects', row]);
      }
      return row;
    };
    let created = 0; let updated = 0;
    if (kind === 'classes' || kind === 'subjects') {
      const table = kind;
      const existing = kind === 'classes' ? classes : subjects;
      for (const r of rows) {
        const code = normalizeCode(r.code);
        const found = existing.find((x) => x.code === code);
        const row: RegistryRow = {
          id: found?.id || uid(), faculty_id: facultyId, code,
          name: r.name.trim(), aliases: parseAliases(r.aliases), updated_at: now(),
        };
        entries.push([table, row]);
        if (found) updated++; else { created++; existing.push(row); }
      }
    } else if (kind === 'students') {
      const existing = [...data.students];
      for (const r of rows) {
        const cls = ensureClass(r.class_code, r.class_name);
        const reg = r.registration_number.trim();
        const found = existing.find((s) =>
          s.registration_number.toLowerCase() === reg.toLowerCase() && s.class_code === cls.code);
        const row: StudentRow = {
          id: found?.id || uid(), faculty_id: facultyId, registration_number: reg,
          name: r.name.trim(), class_id: cls.id, class_code: cls.code,
          active: true, updated_at: now(),
        };
        entries.push(['students', row]);
        if (found) updated++; else { created++; existing.push(row); }
      }
    } else {
      const existing = [...data.questions];
      for (const r of rows) {
        const sub = ensureSubject(r.subject_code, (r as any).subject_name);
        const cls = r.class_code.trim() ? ensureClass(r.class_code) : null;
        const found = existing.find((q) =>
          q.question_text.trim().toLowerCase() === r.question_text.trim().toLowerCase()
          && q.subject_code === sub.code);
        const row: QuestionRow = {
          id: found?.id || uid(), faculty_id: facultyId,
          subject_id: sub.id, subject_code: sub.code,
          class_id: cls?.id || null, class_code: cls?.code || '',
          question_text: r.question_text.trim(),
          option_a: r.option_a.trim(), option_b: r.option_b.trim(),
          option_c: r.option_c.trim(), option_d: r.option_d.trim(),
          correct_answer: r.correct_answer.trim().toUpperCase() as QuestionRow['correct_answer'],
          difficulty: (r.difficulty.trim().toLowerCase() || 'medium') as QuestionRow['difficulty'],
          marks: Number(r.marks) || 1, updated_at: now(),
        };
        entries.push(['questions', row]);
        if (found) updated++; else { created++; existing.push(row); }
      }
    }
    await ctx.applyUpserts(entries);
    const msg = `Imported ${rows.length} row(s): ${created} new, ${updated} updated.`;
    ctx.notify(msg);
    return msg;
  };
}

/* ------------------------------------------------------------------ */
/* Classes / Subjects (canonical registry)                             */
/* ------------------------------------------------------------------ */

function RegistrySection({ ctx, kind }: { ctx: Ctx; kind: 'classes' | 'subjects' }) {
  const rows = ctx.data[kind];
  const label = kind === 'classes' ? 'Class' : 'Subject';
  const [form, setForm] = useState({ code: '', name: '', aliases: '' });
  const [editing, setEditing] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);
  const [search, setSearch] = useState('');
  const [saving, setSaving] = useState(false);
  // Id for a not-yet-saved row, kept across a failed save so retrying
  // updates the same (optimistic local) row instead of duplicating it.
  const pendingId = useRef<string | null>(null);

  const save = async () => {
    if (saving) return;
    const code = normalizeCode(form.code);
    if (!code || !form.name.trim()) return ctx.notify(`${label} code and name are required.`);
    const clash = rows.find((r) => r.code === code && r.id !== editing && r.id !== pendingId.current);
    if (clash) return ctx.notify(`Code ${code} already exists (${clash.name}).`);
    if (!editing && !pendingId.current) pendingId.current = uid();
    setSaving(true);
    try {
      await ctx.applyUpserts([[kind, {
        id: editing || pendingId.current, faculty_id: ctx.facultyId, code,
        name: form.name.trim(), aliases: parseAliases(form.aliases), updated_at: now(),
      }]]);
      pendingId.current = null;
      setForm({ code: '', name: '', aliases: '' }); setEditing(null);
      ctx.notify(`${label} ${code} saved.`);
    } catch {
      ctx.notify(`Online save failed — ${code} is kept in this browser. Press Save again to retry; it will not duplicate.`);
    } finally { setSaving(false); }
  };

  const shown = rows.filter((r) =>
    `${r.code} ${r.name} ${r.aliases.join(' ')}`.toLowerCase().includes(search.toLowerCase()));

  return (
    <>
      <section className="card">
        <div className="row between wrap">
          <h2>Your {kind} <span className="muted">({rows.length})</span></h2>
          <button className="btn secondary" onClick={() => setImporting(!importing)}>
            Import CSV / Excel / PDF
          </button>
        </div>
        <p className="muted small">
          Canonical codes are selected everywhere else, so spelling never breaks
          the lab tally. {kind === 'classes' ? 'Example: III-CSE-A · III CSE-A · alias “3 CSE A”.'
            : 'Example: DATA-STRUCTURES · Data Structures · alias “DSA”.'}
        </p>
        <form onSubmit={(e) => { e.preventDefault(); void save(); }}>
        <div className="form-grid">
          <label className="field"><span>{label} code *</span>
            <input value={form.code} onChange={(e) => setForm({ ...form, code: e.target.value })}
              placeholder={kind === 'classes' ? 'III-CSE-A' : 'DATA-STRUCTURES'} /></label>
          <label className="field"><span>{label} name *</span>
            <input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })}
              placeholder={kind === 'classes' ? 'III CSE-A' : 'Data Structures'} /></label>
          <label className="field"><span>Aliases (comma separated)</span>
            <input value={form.aliases} onChange={(e) => setForm({ ...form, aliases: e.target.value })}
              placeholder={kind === 'classes' ? '3 CSE A' : 'DSA'} /></label>
          <div className="row gap align-end">
            <button type="submit" className="btn" disabled={saving}>{saving ? 'Saving…' : editing ? 'Save changes' : `Add ${label.toLowerCase()}`}</button>
            {editing && <button type="button" className="btn ghost" disabled={saving} onClick={() => { setEditing(null); pendingId.current = null; setForm({ code: '', name: '', aliases: '' }); }}>Cancel</button>}
          </div>
        </div>
        </form>
        <input className="search" type="search" aria-label={`Search ${kind}`} placeholder={`Search ${kind}…`} value={search}
          onChange={(e) => setSearch(e.target.value)} />
        <div className="table-wrap">
          <table>
            <thead><tr><th>Code</th><th>Name</th><th>Aliases</th><th><span className="sr-only">Actions</span></th></tr></thead>
            <tbody>
              {shown.map((r) => (
                <tr key={r.id}>
                  <td><code>{r.code}</code></td><td>{r.name}</td>
                  <td className="muted">{r.aliases.join(', ') || '—'}</td>
                  <td className="row gap">
                    <button className="btn ghost small" onClick={() => {
                      pendingId.current = null; setEditing(r.id);
                      setForm({ code: r.code, name: r.name, aliases: r.aliases.join(', ') });
                    }}>Edit</button>
                    <button className="btn ghost small danger" onClick={async () => {
                      if (window.confirm(`Delete ${label.toLowerCase()} ${r.code}?`)) {
                        await ctx.removeRow(kind, r.id); ctx.notify(`${r.code} deleted.`);
                      }
                    }}>Delete</button>
                  </td>
                </tr>
              ))}
              {!shown.length && <tr><td colSpan={4} className="muted">No {kind} yet — add one above or import.</td></tr>}
            </tbody>
          </table>
        </div>
      </section>
      {importing && (
        <ImportPanel kind={kind} onSave={importSaver(ctx, kind)} onClose={() => setImporting(false)} />
      )}
    </>
  );
}

/* ------------------------------------------------------------------ */
/* Students                                                            */
/* ------------------------------------------------------------------ */

function StudentsSection({ ctx }: { ctx: Ctx }) {
  const { data } = ctx;
  const [form, setForm] = useState({ registration_number: '', name: '', class_code: '' });
  const [editing, setEditing] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);
  const [filterClass, setFilterClass] = useState('');
  const [search, setSearch] = useState('');
  const [importClass, setImportClass] = useState('');
  const classTouched = useRef(false);
  useEffect(() => { // class-first: open on first class, not mixed
    if (!classTouched.current && data.classes.length) setFilterClass(data.classes[0].code);
  }, [data.classes]);
  const pickClass = (code: string) => { classTouched.current = true; setFilterClass(code); };

  const [saving, setSaving] = useState(false);
  const pendingId = useRef<string | null>(null); // retry reuses id: no duplicate row
  const save = async () => {
    if (saving) return;
    const cls = byCode(data.classes, form.class_code);
    if (!form.registration_number.trim() || !form.name.trim() || !cls) {
      return ctx.notify('Registration number, name and a class (add it in Classes first) are required.');
    }
    const dupe = data.students.find((s) => s.id !== editing && s.id !== pendingId.current
      && s.class_code === cls.code
      && s.registration_number.toLowerCase() === form.registration_number.trim().toLowerCase());
    if (dupe) return ctx.notify(`${form.registration_number} already exists in ${cls.code}.`);
    if (!editing && !pendingId.current) pendingId.current = uid();
    setSaving(true);
    try {
      await ctx.applyUpserts([['students', {
        id: editing || pendingId.current, faculty_id: ctx.facultyId,
        registration_number: form.registration_number.trim(), name: form.name.trim(),
        class_id: cls.id, class_code: cls.code, active: true, updated_at: now(),
      }]]);
      pendingId.current = null;
      setForm({ registration_number: '', name: '', class_code: form.class_code });
      setEditing(null); ctx.notify('Student saved.');
    } catch {
      ctx.notify('Online save failed — the student is kept in this browser. Press Save again to retry; it will not duplicate.');
    } finally { setSaving(false); }
  };

  const shown = data.students
    .filter((s) => !filterClass || s.class_code === filterClass)
    .filter((s) => `${s.registration_number} ${s.name}`.toLowerCase().includes(search.toLowerCase()))
    .sort((a, b) => (filterClass ? 0 : a.class_code.localeCompare(b.class_code))
      || a.registration_number.localeCompare(b.registration_number, undefined, { numeric: true }));

  return (
    <>
      <section className="card">
        <div className="row between wrap">
          <h2>Your students <span className="muted">({data.students.length})</span></h2>
          <button className="btn secondary" onClick={() => setImporting(!importing)}>Import CSV / Excel / PDF</button>
        </div>
        <form onSubmit={(e) => { e.preventDefault(); void save(); }}>
        <div className="form-grid">
          <label className="field"><span>Step 1 · Class *</span>
            <select value={form.class_code} onChange={(e) => setForm({ ...form, class_code: e.target.value })}>
              <option value="">Select class…</option>
              {data.classes.map((c) => <option key={c.id} value={c.code}>{c.name} ({c.code})</option>)}
            </select></label>
          <label className="field"><span>Registration number *</span>
            <input value={form.registration_number}
              onChange={(e) => setForm({ ...form, registration_number: e.target.value })} /></label>
          <label className="field"><span>Student name *</span>
            <input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></label>
          <div className="row gap align-end">
            <button type="submit" className="btn" disabled={saving}>{saving ? 'Saving…' : editing ? 'Save changes' : 'Add student'}</button>
            {editing && <button type="button" className="btn ghost" disabled={saving} onClick={() => { setEditing(null); pendingId.current = null; }}>Cancel</button>}
          </div>
        </div>
        </form>
        <div className="row gap wrap" role="group" aria-label="Class">
          <button type="button" aria-pressed={filterClass === ''} onClick={() => pickClass('')}
            className={`btn small ${filterClass === '' ? '' : 'secondary'}`}>All classes ({data.students.length})</button>
          {data.classes.map((c) => (
            <button key={c.id} type="button" aria-pressed={filterClass === c.code} onClick={() => pickClass(c.code)}
              className={`btn small ${filterClass === c.code ? '' : 'secondary'}`}>
              {c.name} ({data.students.filter((s) => s.class_code === c.code).length})
            </button>
          ))}
          <input className="search grow" type="search" aria-label="Search students" placeholder="Search registration number or name…"
            value={search} onChange={(e) => setSearch(e.target.value)} />
          <span className="muted small">Showing {shown.length}</span>
        </div>
        <div className="table-wrap">
          <table>
            <thead><tr><th>Registration no.</th><th>Name</th><th>Class</th><th><span className="sr-only">Actions</span></th></tr></thead>
            <tbody>
              {shown.map((s, si) => (
                <Fragment key={s.id}>
                {!filterClass && (si === 0 || shown[si - 1].class_code !== s.class_code) && (
                  <tr><td colSpan={4}><strong>{s.class_code}</strong></td></tr>
                )}
                <tr>
                  <td><code>{s.registration_number}</code></td><td>{s.name}</td><td>{s.class_code}</td>
                  <td className="row gap">
                    <button className="btn ghost small" onClick={() => {
                      pendingId.current = null; setEditing(s.id);
                      setForm({ registration_number: s.registration_number, name: s.name, class_code: s.class_code });
                    }}>Edit</button>
                    <button className="btn ghost small danger" onClick={async () => {
                      if (window.confirm(`Delete student ${s.registration_number}?`)) {
                        await ctx.removeRow('students', s.id); ctx.notify('Student deleted.');
                      }
                    }}>Delete</button>
                  </td>
                </tr>
                </Fragment>
              ))}
              {!shown.length && <tr><td colSpan={4} className="muted">No students match.</td></tr>}
            </tbody>
          </table>
        </div>
      </section>
      {importing && (
        <section className="card">
          <label className="field"><span>Step 1 · Choose class for this import</span>
            <select value={importClass || filterClass} onChange={(e) => setImportClass(e.target.value)}>
              <option value="">Select class first…</option>
              {data.classes.map((c) => <option key={c.id} value={c.code}>{c.name} ({c.code})</option>)}
            </select></label>
          {data.classes.length === 0 && <p className="muted small">Add a class in Classes first, then import its students.</p>}
          {(importClass || filterClass) && (
            <ImportPanel kind="students" targetCode={importClass || filterClass}
              targetLabel={byCode(data.classes, importClass || filterClass)?.name || importClass || filterClass}
              onSave={importSaver(ctx, 'students')} onClose={() => setImporting(false)} />
          )}
        </section>
      )}
    </>
  );
}

/* ------------------------------------------------------------------ */
/* Questions                                                           */
/* ------------------------------------------------------------------ */

const blankQuestion = {
  question_text: '', option_a: '', option_b: '', option_c: '', option_d: '',
  correct_answer: 'A', subject_code: '', class_code: '', difficulty: 'medium', marks: 1,
};

function QuestionsSection({ ctx }: { ctx: Ctx }) {
  const { data } = ctx;
  const [form, setForm] = useState({ ...blankQuestion });
  const [editing, setEditing] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);
  const [filterSubject, setFilterSubject] = useState('');
  const [search, setSearch] = useState('');
  const [importSubject, setImportSubject] = useState('');
  const subjectTouched = useRef(false);
  useEffect(() => { // subject-first: open on first subject, not mixed
    if (!subjectTouched.current && data.subjects.length) setFilterSubject(data.subjects[0].code);
  }, [data.subjects]);
  const pickSubject = (code: string) => { subjectTouched.current = true; setFilterSubject(code); };
  const set = (k: string, v: any) => setForm((f) => ({ ...f, [k]: v }));

  const [saving, setSaving] = useState(false);
  const pendingId = useRef<string | null>(null); // retry reuses id: no duplicate row
  const save = async () => {
    if (saving) return;
    const sub = byCode(data.subjects, form.subject_code);
    const cls = form.class_code ? byCode(data.classes, form.class_code) : null;
    if (!sub || !form.question_text.trim()
      || ![form.option_a, form.option_b, form.option_c, form.option_d].every((o) => o.trim())) {
      return ctx.notify('Subject, question and all four options are required.');
    }
    if (!editing && !pendingId.current) pendingId.current = uid();
    setSaving(true);
    try {
    await ctx.applyUpserts([['questions', {
      id: editing || pendingId.current, faculty_id: ctx.facultyId,
      subject_id: sub.id, subject_code: sub.code,
      class_id: cls?.id || null, class_code: cls?.code || '',
      question_text: form.question_text.trim(),
      option_a: form.option_a.trim(), option_b: form.option_b.trim(),
      option_c: form.option_c.trim(), option_d: form.option_d.trim(),
      correct_answer: form.correct_answer, difficulty: form.difficulty,
      marks: Number(form.marks) || 1, updated_at: now(),
    }]]);
    pendingId.current = null;
    setForm({ ...blankQuestion, subject_code: form.subject_code, class_code: form.class_code });
    setEditing(null); ctx.notify('Question saved.');
    } catch {
      ctx.notify('Online save failed — the question is kept in this browser. Press Save again to retry; it will not duplicate.');
    } finally { setSaving(false); }
  };

  const shown = data.questions
    .filter((q) => !filterSubject || q.subject_code === filterSubject)
    .filter((q) => q.question_text.toLowerCase().includes(search.toLowerCase()))
    .sort((a, b) => filterSubject ? 0 : a.subject_code.localeCompare(b.subject_code));

  return (
    <>
      <section className="card">
        <div className="row between wrap">
          <h2>Your questions <span className="muted">({data.questions.length})</span></h2>
          <button className="btn secondary" onClick={() => setImporting(!importing)}>Import CSV / Excel / PDF</button>
        </div>
        <p className="muted small">Correct answers stay in your account here and are encrypted inside the published package — never shown to students.</p>
        <form onSubmit={(e) => { e.preventDefault(); void save(); }}>
        <label className="field"><span>Step 1 · Subject *</span>
            <select value={form.subject_code} onChange={(e) => set('subject_code', e.target.value)}>
              <option value="">Select subject…</option>
              {data.subjects.map((s) => <option key={s.id} value={s.code}>{s.name} ({s.code})</option>)}
            </select></label>
        <label className="field"><span>Question *</span>
          <textarea rows={2} value={form.question_text} onChange={(e) => set('question_text', e.target.value)} /></label>
        <div className="form-grid">
          {(['option_a', 'option_b', 'option_c', 'option_d'] as const).map((k, i) => (
            <label key={k} className="field"><span>Option {'ABCD'[i]} *</span>
              <input value={form[k]} onChange={(e) => set(k, e.target.value)} /></label>
          ))}
          <label className="field"><span>Correct answer *</span>
            <select value={form.correct_answer} onChange={(e) => set('correct_answer', e.target.value)}>
              {['A', 'B', 'C', 'D'].map((o) => <option key={o}>{o}</option>)}
            </select></label>
          <label className="field"><span>Class (optional)</span>
            <select value={form.class_code} onChange={(e) => set('class_code', e.target.value)}>
              <option value="">Any class</option>
              {data.classes.map((c) => <option key={c.id} value={c.code}>{c.name} ({c.code})</option>)}
            </select></label>
          <label className="field"><span>Difficulty</span>
            <select value={form.difficulty} onChange={(e) => set('difficulty', e.target.value)}>
              {['easy', 'medium', 'hard'].map((d) => <option key={d}>{d}</option>)}
            </select></label>
          <label className="field"><span>Marks</span>
            <input type="number" min={1} value={form.marks} onChange={(e) => set('marks', e.target.value)} /></label>
          <div className="row gap align-end">
            <button type="submit" className="btn" disabled={saving}>{saving ? 'Saving…' : editing ? 'Save changes' : 'Add question'}</button>
            {editing && <button type="button" className="btn ghost" disabled={saving} onClick={() => { setEditing(null); pendingId.current = null; setForm({ ...blankQuestion }); }}>Cancel</button>}
          </div>
        </div>
        </form>
        <div className="row gap wrap" role="group" aria-label="Subject">
          <button type="button" aria-pressed={filterSubject === ''} onClick={() => pickSubject('')}
            className={`btn small ${filterSubject === '' ? '' : 'secondary'}`}>All subjects ({data.questions.length})</button>
          {data.subjects.map((s) => (
            <button key={s.id} type="button" aria-pressed={filterSubject === s.code} onClick={() => pickSubject(s.code)}
              className={`btn small ${filterSubject === s.code ? '' : 'secondary'}`}>
              {s.name} ({data.questions.filter((q) => q.subject_code === s.code).length})
            </button>
          ))}
          <input className="search grow" type="search" aria-label="Search questions" placeholder="Search questions…" value={search}
            onChange={(e) => setSearch(e.target.value)} />
          <span className="muted small">Showing {shown.length}</span>
        </div>
        <div className="table-wrap">
          <table>
            <thead><tr><th>Question</th><th>Subject</th><th>Class</th><th>Answer</th><th>Level</th><th><span className="sr-only">Actions</span></th></tr></thead>
            <tbody>
              {shown.map((q, qi) => (
                <Fragment key={q.id}>
                {!filterSubject && (qi === 0 || shown[qi - 1].subject_code !== q.subject_code) && (
                  <tr><td colSpan={6}><strong>{q.subject_code}</strong></td></tr>
                )}
                <tr>
                  <td className="q-cell">{q.question_text}
                    <div className="muted small">A. {q.option_a} · B. {q.option_b} · C. {q.option_c} · D. {q.option_d}</div>
                  </td>
                  <td>{q.subject_code}</td><td>{q.class_code || '—'}</td>
                  <td><strong>{q.correct_answer}</strong></td><td>{q.difficulty}</td>
                  <td className="row gap">
                    <button className="btn ghost small" onClick={() => {
                      pendingId.current = null; setEditing(q.id);
                      setForm({
                        question_text: q.question_text, option_a: q.option_a, option_b: q.option_b,
                        option_c: q.option_c, option_d: q.option_d, correct_answer: q.correct_answer,
                        subject_code: q.subject_code, class_code: q.class_code,
                        difficulty: q.difficulty, marks: q.marks,
                      });
                      window.scrollTo({ top: 0, behavior: 'smooth' });
                    }}>Edit</button>
                    <button className="btn ghost small danger" onClick={async () => {
                      if (window.confirm('Delete this question?')) {
                        await ctx.removeRow('questions', q.id); ctx.notify('Question deleted.');
                      }
                    }}>Delete</button>
                  </td>
                </tr>
                </Fragment>
              ))}
              {!shown.length && <tr><td colSpan={6} className="muted">No questions match.</td></tr>}
            </tbody>
          </table>
        </div>
      </section>
      {importing && (
        <section className="card">
          <label className="field"><span>Step 1 · Choose subject for this import</span>
            <select value={importSubject || filterSubject} onChange={(e) => setImportSubject(e.target.value)}>
              <option value="">Select subject first…</option>
              {data.subjects.map((s) => <option key={s.id} value={s.code}>{s.name} ({s.code})</option>)}
            </select></label>
          {data.subjects.length === 0 && <p className="muted small">Add a subject in Subjects first, then import its questions.</p>}
          {(importSubject || filterSubject) && (
            <ImportPanel kind="questions" targetCode={importSubject || filterSubject}
              targetLabel={byCode(data.subjects, importSubject || filterSubject)?.name || importSubject || filterSubject}
              onSave={importSaver(ctx, 'questions')} onClose={() => setImporting(false)} />
          )}
        </section>
      )}
    </>
  );
}

/* ------------------------------------------------------------------ */
/* Exam drafts                                                         */
/* ------------------------------------------------------------------ */

/** Questions a draft will publish: explicit selection, else subject (+class) match. */
function draftQuestions(data: PortalData, draft: ExamDraft): QuestionRow[] {
  if (draft.question_ids?.length) {
    const picked = new Set(draft.question_ids);
    return data.questions.filter((q) => picked.has(q.id));
  }
  return data.questions.filter((q) => q.subject_code === draft.subject_code
    && (!q.class_code || q.class_code === draft.class_code));
}
const draftStudents = (data: PortalData, draft: ExamDraft): StudentRow[] =>
  data.students.filter((s) => s.class_code === draft.class_code && s.active !== false)
    .sort((a, b) => a.registration_number.localeCompare(b.registration_number, undefined, { numeric: true }));

const blankDraft = {
  title: '', subject_code: '', class_code: '', duration_minutes: 60,
  questions_per_student: 20, question_delivery: 'same', seating_mode: 'normal',
  pass_mark_percent: 40, instructions: '', question_ids: [] as string[],
};

function ExamsSection({ ctx }: { ctx: Ctx }) {
  const { data } = ctx;
  const [form, setForm] = useState({ ...blankDraft });
  const [editing, setEditing] = useState<string | null>(null);
  const set = (k: string, v: any) => setForm((f) => ({ ...f, [k]: v }));

  const matching = useMemo(() => data.questions.filter((q) =>
    q.subject_code === form.subject_code && (!q.class_code || q.class_code === form.class_code)),
  [data.questions, form.subject_code, form.class_code]);
  const classStudents = data.students.filter((s) => s.class_code === form.class_code && s.active!==false).length;

  const [saving, setSaving] = useState(false);
  const pendingId = useRef<string | null>(null); // retry reuses id: no duplicate draft
  const save = async () => {
    if (saving) return;
    const sub = byCode(data.subjects, form.subject_code);
    const cls = byCode(data.classes, form.class_code);
    if (!form.title.trim() || !sub || !cls) {
      return ctx.notify('Title, subject and class are required (add them in Subjects/Classes first).');
    }
    if (!Number.isInteger(Number(form.duration_minutes)) || Number(form.duration_minutes)<1 || Number(form.duration_minutes)>600 || !Number.isInteger(Number(form.questions_per_student)) || Number(form.questions_per_student)<1) {
      return ctx.notify('Duration (1-600 whole minutes) and questions per student (whole number) are invalid.');
    }
    if (!(Number(form.pass_mark_percent)>=0 && Number(form.pass_mark_percent)<=100)) return ctx.notify('Pass mark must be 0-100%.');
    if (!editing && !pendingId.current) pendingId.current = uid();
    setSaving(true);
    try {
    await ctx.applyUpserts([['exam_drafts', {
      id: editing || pendingId.current, faculty_id: ctx.facultyId, title: form.title.trim(),
      subject_id: sub.id, subject_code: sub.code, class_id: cls.id, class_code: cls.code,
      duration_minutes: Number(form.duration_minutes),
      questions_per_student: Number(form.questions_per_student),
      question_delivery: form.question_delivery, seating_mode: form.seating_mode,
      pass_mark_percent: Number(form.pass_mark_percent),
      instructions: form.instructions.trim(), question_ids: form.question_ids,
      status: 'draft', updated_at: now(),
    }]]);
    pendingId.current = null;
    setForm({ ...blankDraft }); setEditing(null);
    ctx.notify('Exam saved. Publish it from the Publish tab.');
    } catch {
      ctx.notify('Online save failed — the exam is kept in this browser. Press Save again to retry; it will not duplicate.');
    } finally { setSaving(false); }
  };

  return (
    <section className="card">
      <h2>Your exams <span className="muted">({data.exam_drafts.length})</span></h2>
      <form onSubmit={(e) => { e.preventDefault(); void save(); }}>
      <div className="form-grid">
        <label className="field"><span>Step 1 · Class *</span>
          <select value={form.class_code} onChange={(e) => { set('class_code', e.target.value); set('question_ids', []); }}>
            <option value="">Select class…</option>
            {data.classes.map((c) => <option key={c.id} value={c.code}>{c.name} ({c.code})</option>)}
          </select></label>
        <label className="field"><span>Step 2 · Subject *</span>
          <select value={form.subject_code} onChange={(e) => { set('subject_code', e.target.value); set('question_ids', []); }}>
            <option value="">Select subject…</option>
            {data.subjects.map((s) => <option key={s.id} value={s.code}>{s.name} ({s.code})</option>)}
          </select></label>
        <label className="field"><span>Step 3 · Questions per student</span>
          <input type="number" min={1} value={form.questions_per_student}
            onChange={(e) => set('questions_per_student', e.target.value)} /></label>
        <label className="field span2"><span>Exam title *</span>
          <input value={form.title} onChange={(e) => set('title', e.target.value)}
            placeholder="DSA Unit Test 1" /></label>
        <label className="field"><span>Duration (minutes)</span>
          <input type="number" min={1} value={form.duration_minutes}
            onChange={(e) => set('duration_minutes', e.target.value)} /></label>
        <label className="field"><span>Question delivery</span>
          <select value={form.question_delivery} onChange={(e) => set('question_delivery', e.target.value)}>
            <option value="same">Same set for all</option>
            <option value="random">Random from bank</option>
          </select></label>
        <label className="field"><span>Seating in lab</span>
          <select value={form.seating_mode} onChange={(e) => set('seating_mode', e.target.value)}>
            <option value="normal">Normal — roll-number order</option>
            <option value="toast">Toast — random</option>
          </select></label>
        <label className="field"><span>Pass mark %</span>
          <input type="number" min={0} max={100} value={form.pass_mark_percent}
            onChange={(e) => set('pass_mark_percent', e.target.value)} /></label>
        <label className="field span2"><span>Instructions for students</span>
          <input value={form.instructions} onChange={(e) => set('instructions', e.target.value)} /></label>
      </div>
      {form.subject_code && form.class_code && (
        <div className="alert info">
          <strong>{matching.length}</strong> question(s) match this subject/class ·{' '}
          <strong>{classStudents}</strong> student(s) in {form.class_code} · seating{' '}
          <strong>{form.seating_mode === 'toast' ? 'Toast (random)' : 'Normal (roll-number order)'}</strong>
          {Number(form.questions_per_student) > matching.length && (
            <span className="bad"> — questions per student exceeds the matching bank.</span>
          )}
          {matching.length > 0 && (
            <details>
              <summary>Choose specific questions (optional — default: all matching)</summary>
              <div className="pick-list">
                {matching.map((q) => (
                  <label key={q.id} className="pick">
                    <input type="checkbox"
                      checked={form.question_ids.includes(q.id)}
                      onChange={(e) => set('question_ids', e.target.checked
                        ? [...form.question_ids, q.id]
                        : form.question_ids.filter((id) => id !== q.id))} />
                    <span>{q.question_text} <span className="muted">({q.difficulty})</span></span>
                  </label>
                ))}
              </div>
              {form.question_ids.length > 0 && (
                <p className="small">{form.question_ids.length} selected — only these publish.
                  <button type="button" className="btn ghost small" onClick={() => set('question_ids', [])}>Use all matching</button></p>
              )}
            </details>
          )}
        </div>
      )}
      <div className="row gap">
        <button type="submit" className="btn" disabled={saving}>{saving ? 'Saving…' : editing ? 'Save exam changes' : 'Save exam'}</button>
        {editing && <button type="button" className="btn ghost" disabled={saving} onClick={() => { setEditing(null); pendingId.current = null; setForm({ ...blankDraft }); }}>Cancel</button>}
      </div>
      </form>
      <div className="table-wrap">
        <table>
          <thead><tr><th>Title</th><th>Subject</th><th>Class</th><th>Seating</th><th>Questions</th><th>Students</th><th>Status</th><th><span className="sr-only">Actions</span></th></tr></thead>
          <tbody>
            {data.exam_drafts.map((d) => (
              <tr key={d.id}>
                <td>{d.title}<div className="muted small">{d.duration_minutes} min · {d.questions_per_student}/student · pass {d.pass_mark_percent}%</div></td>
                <td>{d.subject_code}</td><td>{d.class_code}</td>
                <td>{d.seating_mode === 'toast' ? 'Toast (random)' : 'Normal'}</td>
                <td>{draftQuestions(data, d).length}</td>
                <td>{draftStudents(data, d).length}</td>
                <td><span className={`badge ${d.status === 'published' ? 'ok' : ''}`}>{d.status}</span></td>
                <td className="row gap">
                  <button className="btn ghost small" onClick={() => {
                    pendingId.current = null; setEditing(d.id);
                    setForm({
                      title: d.title, subject_code: d.subject_code, class_code: d.class_code,
                      duration_minutes: d.duration_minutes,
                      questions_per_student: d.questions_per_student,
                      question_delivery: d.question_delivery, seating_mode: d.seating_mode,
                      pass_mark_percent: d.pass_mark_percent, instructions: d.instructions || '',
                      question_ids: d.question_ids || [],
                    });
                    window.scrollTo({ top: 0, behavior: 'smooth' });
                  }}>Edit</button>
                  <button className="btn ghost small" onClick={() => ctx.go('publish', d.id)}>Publish</button>
                  <button className="btn ghost small danger" onClick={async () => {
                    if (window.confirm(`Delete draft “${d.title}”?`)) {
                      await ctx.removeRow('exam_drafts', d.id); ctx.notify('Draft deleted.');
                    }
                  }}>Delete</button>
                </td>
              </tr>
            ))}
            {!data.exam_drafts.length && <tr><td colSpan={8} className="muted">No exams yet.</td></tr>}
          </tbody>
        </table>
      </div>
    </section>
  );
}


/* ------------------------------------------------------------------ */
/* Labs: pairing code create/revoke, token shown once, no SQL         */
/* ------------------------------------------------------------------ */

function LabsSection({ ctx }: { ctx: Ctx }) {
  const [labs, setLabs] = useState<LabPairing[]>([]);
  const [labName, setLabName] = useState('Lab 1');
  const [fresh, setFresh] = useState<{ labName: string; code: string; expiresAt: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    if (ctx.mode !== 'supabase') return;
    try { setLabs(await listLabPairings()); setError(''); }
    catch (e: any) { setError(e.message || String(e)); }
  }, [ctx.mode]);
  useEffect(() => { void load(); }, [load]);

  if (ctx.mode !== 'supabase') {
    return <section className="card"><h2>Labs</h2>
      <p className="alert warn">Sign in with Google to create a lab pairing code. Demo mode cannot pair a real lab.</p></section>;
  }

  const create = async () => {
    setBusy(true); setError('');
    try {
      const name = labName.trim() || 'Lab 1';
      const { code, expiresAt } = await createLabPairing(ctx.facultyId, name);
      setFresh({ labName: name, code, expiresAt });
      await load();
      ctx.notify('Pairing code created. Enter it in Teacher → Receive Exam within 10 minutes.');
    } catch (e: any) { setError(e.message || String(e)); }
    finally { setBusy(false); }
  };

  return (
    <section className="card">
      <h2>Lab pairing</h2>
      <p className="muted small">
        One-time per lab. Create a 6-digit code here, enter it in
        Teacher → Receive Exam on the lab PC within 10 minutes — done.
      </p>
      {error && <p className="alert error">{error}</p>}
      <form onSubmit={(e) => { e.preventDefault(); void create(); }}>
      <div className="form-grid">
        <label className="field"><span>Lab name</span>
          <input value={labName} disabled={busy} onChange={(e) => setLabName(e.target.value)} placeholder="Lab 1" /></label>
        <div className="row gap align-end">
          <button type="submit" className="btn" disabled={busy}>{busy ? 'Creating…' : 'Create pairing code'}</button>
        </div>
      </div>
      </form>
      {fresh && (
        <div className="alert warn">
          <strong>Enter this code in Teacher → Receive Exam on the {fresh.labName} PC:</strong>
          <div style={{ fontSize: 40, letterSpacing: 8, fontWeight: 800 }}>{fresh.code}</div>
          <p>Valid 10 minutes, one use only (until {new Date(fresh.expiresAt).toLocaleTimeString()}).</p>
          <button className="btn ghost" onClick={() => setFresh(null)}>Hide code</button>
        </div>
      )}
      <div className="table-wrap">
        <table>
          <thead><tr><th>Lab</th><th>Pairing</th><th>Created</th><th>Last used</th><th>Status</th><th><span className="sr-only">Actions</span></th></tr></thead>
          <tbody>
            {labs.map((l) => (
              <tr key={l.id}>
                <td>{l.lab_name}</td><td className="muted">paired</td>
                <td>{new Date(l.created_at).toLocaleDateString()}</td>
                <td>{l.last_used_at ? new Date(l.last_used_at).toLocaleString() : 'Never'}</td>
                <td>{l.revoked_at
                  ? <span className="badge warn">Revoked</span>
                  : <span className="badge ok">Active</span>}</td>
                <td>{!l.revoked_at && (
                  <button className="btn ghost small danger" disabled={busy} onClick={async () => {
                    if (!window.confirm(`Revoke pairing for ${l.lab_name}? That lab will stop pulling packages until you create a new code.`)) return;
                    setBusy(true);
                    try { await revokeLabPairing(l.id); await load(); ctx.notify(`${l.lab_name} pairing revoked.`); }
                    catch (e: any) { setError(e.message || String(e)); }
                    finally { setBusy(false); }
                  }}>Revoke</button>
                )}</td>
              </tr>
            ))}
            {!labs.length && <tr><td colSpan={6} className="muted">No labs paired yet — create a pairing code above.</td></tr>}
          </tbody>
        </table>
      </div>
      <p className="muted small">Code expired? Create a new one — each code works once for 10 minutes.</p>
    </section>
  );
}

/* ------------------------------------------------------------------ */
/* Selected lab (shared by Publish + Results)                          */
/* ------------------------------------------------------------------ */

const LAB_STORAGE = 'proctify-selected-lab-id'; // lab id only, never a key

/**
 * The faculty's active labs, newest first, with one selected. Default is
 * the latest active lab; a selection made in Publish carries to Results
 * (and back) for this tab session. The lab's package key is fetched
 * separately, on demand, via getLabPackageKey — never held in UI state.
 */
function useSelectedLab(ctx: Ctx) {
  const [labs, setLabs] = useState<LabPairing[]>([]);
  const [labId, setLabId] = useState(() => sessionStorage.getItem(LAB_STORAGE) || '');
  const [labsLoading, setLabsLoading] = useState(ctx.mode === 'supabase');
  const [labsError, setLabsError] = useState('');
  useEffect(() => {
    if (ctx.mode !== 'supabase') { setLabsLoading(false); return; }
    let live = true;
    listLabPairings()
      .then((rows) => { if (live) { setLabs(rows.filter((l) => isActiveLabPairing(l))); setLabsError(''); } })
      .catch((e: any) => { if (live) setLabsError(e.message || String(e)); })
      .finally(() => { if (live) setLabsLoading(false); });
    return () => { live = false; };
  }, [ctx.mode]);
  const selectedLab = labs.find((l) => l.id === labId) || labs[0] || null;
  const selectLab = (id: string) => {
    setLabId(id);
    if (id) sessionStorage.setItem(LAB_STORAGE, id);
    else sessionStorage.removeItem(LAB_STORAGE);
  };
  return { labs, selectedLab, selectLab, labsLoading, labsError };
}

function LabSelect({ labs, selectedLab, selectLab, labsLoading, disabled, label }: {
  labs: LabPairing[]; selectedLab: LabPairing | null;
  selectLab: (id: string) => void; labsLoading: boolean;
  disabled?: boolean; label: string;
}) {
  return (
    <label className="field"><span>{label}</span>
      <select value={selectedLab?.id || ''} disabled={disabled || labsLoading || !labs.length}
        onChange={(e) => selectLab(e.target.value)}>
        {!labs.length && <option value="">{labsLoading ? 'Loading labs…' : 'No active lab paired yet'}</option>}
        {labs.map((l) => (
          <option key={l.id} value={l.id}>
            {l.lab_name} — paired {new Date(l.created_at).toLocaleDateString()}
          </option>
        ))}
      </select></label>
  );
}

/* ------------------------------------------------------------------ */
/* Publish signed package                                              */
/* ------------------------------------------------------------------ */

function PublishSection({ ctx, initialDraftId }: { ctx: Ctx; initialDraftId: string }) {
  const { data } = ctx;
  // Explicit selection only: pre-filled solely when faculty clicked
  // Publish on a specific exam; never defaults to the latest draft.
  const [draftId, setDraftId] = useState(initialDraftId || '');
  const { labs, selectedLab, selectLab, labsLoading, labsError } = useSelectedLab(ctx);
  // Built (file only) and published (actually sent) are separate states:
  // the "Published" banner may appear only after a successful publish.
  const [built, setBuilt] = useState<{ pkg: Record<string, any>; labId: string; labName: string } | null>(null);
  const [published, setPublished] = useState<{ pkg: Record<string, any>; labName: string } | null>(null);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');

  const draft = data.exam_drafts.find((d) => d.id === draftId) || null;
  const questions = draft ? draftQuestions(data, draft) : [];
  const students = draft ? draftStudents(data, draft) : [];
  const classRow = draft ? byCode(data.classes, draft.class_code) : undefined;
  const subjectRow = draft ? byCode(data.subjects, draft.subject_code) : undefined;

  const problems: string[] = [];
  if (!draft) {
    problems.push(data.exam_drafts.length
      ? 'Select the exam to publish — nothing is selected by default.'
      : 'Create an exam first in Exams.');
  } else {
    if (!classRow) problems.push(`Class ${draft.class_code} is missing from Classes.`);
    if (!subjectRow) problems.push(`Subject ${draft.subject_code} is missing from Subjects.`);
    if (!students.length) problems.push(`No students in ${draft.class_code} — add or import them.`);
    if (!questions.length) problems.push(`No questions match ${draft.subject_code} / ${draft.class_code}.`);
    if (draft.questions_per_student > questions.length) {
      problems.push(`Questions per student (${draft.questions_per_student}) exceeds the bank (${questions.length}).`);
    }
    const regs = students.map((s) => s.registration_number.toLowerCase());
    if (new Set(regs).size !== regs.length) problems.push('Duplicate registration numbers in this class.');
  }
  if (ctx.mode !== 'supabase') {
    problems.push('Sign in with Google and pair a lab in Labs — publishing signs automatically with that lab’s key.');
  } else if (labsError) {
    problems.push('Your labs could not be loaded — fix the error below, then reload.');
  } else if (!labsLoading && !selectedLab) {
    problems.push('Pair a lab first in Labs — its package key is created automatically and used to sign this package.');
  }

  const buildPackage = async () => {
    if (!draft || !classRow || !subjectRow || !selectedLab) throw new Error('Select an exam and a lab first.');
    // Owner key fetched automatically for the selected lab; never shown.
    const packageKey = await getLabPackageKey(selectedLab.id);
    return buildExamPackage({
      draft, classRow, subjectRow, classes: data.classes, subjects: data.subjects,
      questions, students, packageKey,
    });
  };

  const build = async () => {
    if (!draft || !selectedLab || problems.length || busy) return;
    setBusy('build'); setError('');
    try {
      const pkg = await buildPackage();
      setBuilt({ pkg, labId: selectedLab.id, labName: selectedLab.lab_name });
      setPublished(null);
      ctx.notify(`Exam file built for ${selectedLab.lab_name} — not published yet.`);
    } catch (e: any) { setError(e.message || String(e)); }
    finally { setBusy(''); }
  };

  // Idempotent publish: one package row per exam per lab (the per-lab
  // unique index). Re-publishing replaces that lab's row; publishing to
  // a second lab gets its own row and never steals the first lab's.
  // A legacy row with no lab recorded is adopted and stamped.
  const existingPackageRowId = (labId: string) =>
    data.packages.find((p) => draft && p.exam_draft_id === draft.id && p.lab_pairing_id === labId)?.id
    || data.packages.find((p) => draft && p.exam_draft_id === draft.id && !p.lab_pairing_id)?.id
    || uid();

  const recordPackage = async (
    pkg: Record<string, any>, lab: LabPairing,
  ): Promise<PackageRow> => {
    if (!draft) throw new Error('Select the exam to publish first.');
    const row: PackageRow = {
      id: existingPackageRowId(lab.id), faculty_id: ctx.facultyId, package_id: pkg.package_id, kind: 'exam',
      exam_draft_id: draft.id, lab_pairing_id: lab.id, title: pkg.exam.title,
      class_code: pkg.summary.class_code, subject_code: pkg.summary.subject_code,
      checksum: pkg.checksum, summary: pkg.summary, package: pkg, created_at: now(),
    };
    const entries: [TableName, any][] = [['packages', row]];
    if (draft.status !== 'published') {
      entries.push(['exam_drafts', { ...draft, status: 'published', updated_at: now() }]);
    }
    await ctx.applyUpserts(entries);
    return row;
  };

  // One click: build + send to lab. Download file is Advanced fallback.
  const publishToLab = async () => {
    if (!draft || !selectedLab || problems.length || busy) return;
    setBusy('publish'); setError(''); setPublished(null);
    try {
      const pkg = await buildPackage();
      await recordPackage(pkg, selectedLab);
      setBuilt({ pkg, labId: selectedLab.id, labName: selectedLab.lab_name });
      setPublished({ pkg, labName: selectedLab.lab_name });
      ctx.notify(`Published to ${selectedLab.lab_name}. In the lab: Receive Exam → Receive exam & do seating.`);
    } catch (e: any) { setError(e.message || String(e)); }
    finally { setBusy(''); }
  };

  // Downloading the offline file must not publish anything: no package
  // row is recorded and the exam is not marked published.
  const download = () => {
    if (!built || busy) return;
    downloadJson(packageFilename(built.pkg), built.pkg);
    ctx.notify('Exam file downloaded — this does not publish it. In the lab: Receive Exam → Advanced → Import exam file.');
  };

  const upload = async () => {
    if (!built || !selectedLab || busy) return;
    if (built.labId !== selectedLab.id) {
      setError('The lab changed since this file was built. Build it again for the selected lab.');
      return;
    }
    setBusy('upload'); setError('');
    try {
      await recordPackage(built.pkg, selectedLab);
      setPublished({ pkg: built.pkg, labName: selectedLab.lab_name });
      ctx.notify(`Published to ${selectedLab.lab_name}. In the lab: Receive Exam → Receive exam & do seating.`);
    } catch (e: any) { setError(e.message || String(e)); }
    finally { setBusy(''); }
  };

  const labNameOf = (p: PackageRow) =>
    labs.find((l) => l.id === p.lab_pairing_id)?.lab_name
    || (p.lab_pairing_id ? 'Paired lab' : 'Not recorded');

  return (
    <>
      <section className="card">
        <h2>Publish to lab</h2>
        <p className="muted small">
          Select the exam, then one click sends it to your lab. Seating is
          done in the lab on its own PCs. Answer key stays encrypted until
          the lab exam.
        </p>
        <div className="form-grid">
          <label className="field span2"><span>Exam</span>
            <select value={draftId} disabled={Boolean(busy)}
              onChange={(e) => { setDraftId(e.target.value); setBuilt(null); setPublished(null); setError(''); }}>
              <option value="">{data.exam_drafts.length ? 'Select exam…' : 'No exams yet'}</option>
              {data.exam_drafts.map((d) => (
                <option key={d.id} value={d.id}>{d.title} — {d.class_code} / {d.subject_code}{d.status === 'published' ? ' (published before)' : ''}</option>
              ))}
            </select></label>
          <LabSelect label="Lab" labs={labs} selectedLab={selectedLab}
            labsLoading={labsLoading} disabled={Boolean(busy)}
            selectLab={(id) => { selectLab(id); setBuilt(null); setPublished(null); setError(''); }} />
        </div>
        <p className="muted small">
          Your latest paired lab is selected by default. Nothing to copy.
          {ctx.mode === 'supabase' && !labsLoading && !selectedLab && (
            <> <button type="button" className="btn ghost small" onClick={() => ctx.go('labs')}>Pair a lab</button></>
          )}
        </p>
        {labsError && <p className="alert error" role="alert">Could not load your labs: {labsError}</p>}
        {draft && (
          <p className="small">
            <strong>{questions.length}</strong> question(s) · <strong>{students.length}</strong> student(s) ·{' '}
            {draft.duration_minutes} min · {draft.questions_per_student} per student · seating{' '}
            <strong>{draft.seating_mode === 'toast' ? 'Toast (random)' : 'Normal (roll-number order)'}</strong>
          </p>
        )}
        {problems.length > 0 && (
          <div className="alert warn"><strong>Before publishing:</strong>
            <ul className="tight">{problems.map((p) => <li key={p}>{p}</li>)}</ul>
          </div>
        )}
        {error && <p className="alert error" role="alert">{error}</p>}
        <div className="row gap wrap">
          <button type="button" className="btn" disabled={problems.length > 0 || labsLoading || Boolean(busy)} onClick={publishToLab}>
            {busy === 'publish' ? 'Publishing…' : 'Publish to lab'}
          </button>
        </div>
        {published && (
          <p className="alert info small" role="status">
            Published to {published.labName} · {published.pkg.summary.questions} questions ·{' '}
            {published.pkg.summary.students} students · seating {published.pkg.seating.mode_label}.
            Lab: Receive Exam → Receive exam &amp; do seating.
          </p>
        )}
        {built && !published && (
          <p className="alert info small" role="status">
            Exam file built for {built.labName} — not published yet · {built.pkg.summary.questions} questions ·{' '}
            {built.pkg.summary.students} students · seating {built.pkg.seating.mode_label}.
            Use Publish to lab to send it, or download the file for a no-internet lab.
          </p>
        )}
        <details>
          <summary className="muted small">Advanced — exam file (no-internet lab)</summary>
          <div className="row gap wrap" style={{ marginTop: 8 }}>
            <button type="button" className="btn secondary" disabled={problems.length > 0 || labsLoading || Boolean(busy)} onClick={build}>
              {busy === 'build' ? 'Building…' : 'Build exam file'}
            </button>
            <button type="button" className="btn secondary" disabled={!built || Boolean(busy)} onClick={download}>Download exam file</button>
            <button type="button" className="btn secondary" disabled={!built || Boolean(busy)} onClick={upload}>
              {busy === 'upload' ? 'Publishing…' : 'Publish built file'}
            </button>
          </div>
          <p className="muted small">Signed and encrypted automatically; the lab imports the downloaded file under Receive Exam → Advanced. Downloading alone does not publish.</p>
        </details>
      </section>

      <section className="card">
        <h3>Published exams <span className="muted">({data.packages.length})</span></h3>
        <div className="table-wrap">
          <table>
            <thead><tr><th>Exam</th><th>Lab</th><th>Class / Subject</th><th>Questions</th><th>Students</th><th>Seating</th><th>Published</th><th><span className="sr-only">Actions</span></th></tr></thead>
            <tbody>
              {[...data.packages].reverse().map((p) => (
                <tr key={p.id}>
                  <td>{p.title}<div className="muted small mono">{p.package_id.slice(0, 8)}…</div></td>
                  <td>{labNameOf(p)}</td>
                  <td>{p.class_code} / {p.subject_code}</td>
                  <td>{String((p.summary as any).questions ?? '—')}</td>
                  <td>{String((p.summary as any).students ?? '—')}</td>
                  <td>{(p.summary as any).seating_mode === 'random' ? 'Toast' : 'Normal'}</td>
                  <td className="small">{new Date(p.created_at).toLocaleString()}</td>
                  <td className="row gap">
                    <button type="button" className="btn ghost small"
                      onClick={() => downloadJson(packageFilename(p.package), p.package)}>Download</button>
                    <button type="button" className="btn ghost small danger" onClick={async () => {
                      if (window.confirm('Remove this published package record?')) {
                        await ctx.removeRow('packages', p.id); ctx.notify('Package record removed.');
                      }
                    }}>Delete</button>
                  </td>
                </tr>
              ))}
              {!data.packages.length && <tr><td colSpan={8} className="muted">Nothing published yet.</td></tr>}
            </tbody>
          </table>
        </div>
      </section>
    </>
  );
}


/* ------------------------------------------------------------------ */
/* Results: import signed results package / view Supabase results     */
/* ------------------------------------------------------------------ */

function normalizeAttempts(pkg: any): ResultAttempt[] {
  return (pkg.attempts || []).map((a: any) => {
    const total = a.total_questions ?? a.total ?? null;
    const percentage = a.percentage != null ? Number(a.percentage)
      : (a.score != null && total ? Math.round((Number(a.score) / Number(total)) * 1000) / 10 : null);
    return {
      admission_number: String(a.admission_number || a.registration_number || ''),
      name: a.name || [a.surname, a.first_name, a.other_name].filter(Boolean).join(' ').trim(),
      score: a.score != null ? Number(a.score) : null,
      total: total != null ? Number(total) : null,
      percentage,
      passed: a.passed==null?null:(a.passed===true||a.passed===1||String(a.passed).toLowerCase()==='true'||String(a.passed)==='1'),
      status: String(a.status || ''),
      submitted_at: String(a.submitted_at || ''),
    };
  }).sort((x: ResultAttempt, y: ResultAttempt) => x.admission_number.localeCompare(y.admission_number, undefined, { numeric: true }));
}

function ResultsSection({ ctx, refresh }: { ctx: Ctx; refresh: () => Promise<void> }) {
  const { data } = ctx;
  const { labs, selectedLab, selectLab, labsLoading, labsError } = useSelectedLab(ctx);
  const [selectedId, setSelectedId] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const selected = data.results.find((r) => r.id === selectedId) || data.results[data.results.length - 1] || null;

  const importFile = async (file: File | undefined) => {
    if (!file) return;
    setBusy(true); setError('');
    try {
      const pkg = JSON.parse(await file.text());
      if (pkg.format !== 'proctify-sync-v1' || pkg.kind !== 'results') {
        throw new Error('That is not a Proctify results file. Send results from the lab, or export the results file under Receive Exam → Advanced.');
      }
      if (!selectedLab) {
        throw new Error('Select the lab that produced this results package first (pair one in Labs if needed) — its automatic package key verifies the signature.');
      }
      // Selected lab's owner key, fetched automatically; never shown.
      const key = await getLabPackageKey(selectedLab.id);
      const check = await verifyPackage(pkg, key);
      if (!check.ok) throw new Error(check.detail);
      const attempts = normalizeAttempts(pkg);
      const existing = data.results.find((r) => r.package_id === pkg.package_id);
      if (existing && !window.confirm('Results for this package already exist. Replace them?')) return;
      const row: ResultRow = {
        id: existing?.id || uid(), faculty_id: ctx.facultyId,
        package_id: pkg.package_id,
        exam_title: pkg.exam?.title || 'Results',
        class_code: pkg.exam?.class_code || pkg.summary?.class_code || '',
        subject_code: pkg.exam?.subject_code || pkg.summary?.subject_code || '',
        summary: pkg.summary || {}, attempts, package: pkg,
        verified: check.detail, created_at: existing?.created_at || now(),
      };
      await ctx.applyUpserts([['results', row]]);
      setSelectedId(row.id);
      ctx.notify(`Results imported: ${attempts.length} attempt(s). ${check.detail}`);
    } catch (e: any) {
      setError(e.message || String(e));
    } finally { setBusy(false); }
  };

  const exportCsv = (row: ResultRow) => {
    const lines = ['registration_number,name,class_code,subject_code,exam_title,score,total,percentage,passed,status,submitted_at'];
    const esc = (v: any) => { const t=String(v ?? ''); return `"${(/^[=+\-@]/.test(t)?"'"+t:t).replace(/"/g,'""')}"`; };
    row.attempts.forEach((a) => lines.push([
      a.admission_number, a.name, row.class_code, row.subject_code, row.exam_title,
      a.score ?? '', a.total ?? '', a.percentage ?? '',
      a.passed == null ? '' : a.passed ? 'PASS' : 'FAIL', a.status, packageTimestampToIso(a.submitted_at),
    ].map(esc).join(',')));
    const blob = new Blob([lines.join('\n')], { type: 'text/csv' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `proctify-results-${row.class_code}-${row.subject_code}.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  };

  const stats = selected ? (() => {
    const scored = selected.attempts.filter((a) => a.percentage != null);
    return {
      attempts: selected.attempts.length,
      submitted: selected.attempts.filter((a) => ['submitted', 'auto_submitted'].includes(a.status)).length,
      passed: selected.attempts.filter((a) => a.passed).length,
      average: scored.length
        ? Math.round((scored.reduce((n, a) => n + (a.percentage || 0), 0) / scored.length) * 10) / 10
        : null,
    };
  })() : null;

  return (
    <>
      <section className="card">
        <div className="row between wrap">
          <h2>Results <span className="muted">({data.results.length} set(s))</span></h2>
          <div className="row gap">
            {ctx.mode === 'supabase' && (
              <button className="btn ghost" disabled={busy} onClick={async () => {
                setBusy(true);
                try { await refresh(); ctx.notify('Results refreshed.'); }
                finally { setBusy(false); }
              }}>Refresh results</button>
            )}
            <input ref={fileRef} type="file" accept=".json,.sync.json,application/json" className="hidden"
              onChange={(e) => { void importFile(e.target.files?.[0]); e.target.value = ''; }} />
          </div>
        </div>
        <details><summary className="muted small">Advanced — import results file (no internet)</summary>
          <button className="btn secondary" disabled={busy || labsLoading} onClick={() => fileRef.current?.click()}>
            {busy ? 'Importing…' : 'Import results file'}
          </button>
        </details>
        <p className="muted small">
          After End Exam, the lab sends results here automatically.
          Refresh to see them. Proctify verifies results automatically;
          there is no key to enter.
        </p>
        <div className="form-grid">
          <LabSelect label="Lab that produced these results" labs={labs}
            selectedLab={selectedLab} selectLab={selectLab}
            labsLoading={labsLoading} disabled={busy} />
        </div>
        {labsError && <p className="alert error">Could not load your labs: {labsError}</p>}
        {error && <p className="alert error">{error}</p>}
        <div className="table-wrap">
          <table>
            <thead><tr><th>Exam</th><th>Class / Subject</th><th>Attempts</th><th>Imported</th><th>Verification</th><th><span className="sr-only">Actions</span></th></tr></thead>
            <tbody>
              {[...data.results].reverse().map((r) => (
                <tr key={r.id} className={selected?.id === r.id ? 'row-selected' : ''}>
                  <td>{r.exam_title}</td>
                  <td>{r.class_code} / {r.subject_code}</td>
                  <td>{r.attempts.length}</td>
                  <td className="small">{new Date(r.created_at).toLocaleString()}</td>
                  <td className="small muted">{r.verified}</td>
                  <td className="row gap">
                    <button className="btn ghost small" onClick={() => setSelectedId(r.id)}>View</button>
                    <button className="btn ghost small" onClick={() => exportCsv(r)}>CSV</button>
                    <button className="btn ghost small danger" onClick={async () => {
                      if (window.confirm('Delete this result set?')) {
                        await ctx.removeRow('results', r.id); ctx.notify('Result set deleted.');
                      }
                    }}>Delete</button>
                  </td>
                </tr>
              ))}
              {!data.results.length && (
                <tr><td colSpan={6} className="muted">No results yet — import a results package from the lab.</td></tr>
              )}
            </tbody>
          </table>
        </div>
      </section>

      {selected && stats && (
        <section className="card">
          <div className="row between wrap">
            <h3>{selected.exam_title} <span className="muted">· {selected.class_code} / {selected.subject_code}</span></h3>
            <button className="btn secondary small" onClick={() => exportCsv(selected)}>Export CSV</button>
          </div>
          <div className="stats">
            <div className="stat"><strong>{stats.attempts}</strong><span>Attempts</span></div>
            <div className="stat"><strong>{stats.submitted}</strong><span>Submitted</span></div>
            <div className="stat"><strong>{stats.passed}</strong><span>Passed</span></div>
            <div className="stat"><strong>{stats.average == null ? '—' : `${stats.average}%`}</strong><span>Average</span></div>
          </div>
          <div className="table-wrap">
            <table>
              <thead><tr><th>Registration no.</th><th>Name</th><th>Score</th><th>%</th><th>Result</th><th>Status</th><th>Submitted</th></tr></thead>
              <tbody>
                {selected.attempts.map((a, i) => (
                  <tr key={`${a.admission_number}-${i}`}>
                    <td><code>{a.admission_number}</code></td><td>{a.name}</td>
                    <td>{a.score ?? '—'}{a.total != null ? ` / ${a.total}` : ''}</td>
                    <td>{a.percentage == null ? '—' : `${a.percentage}%`}</td>
                    <td>{a.passed == null ? '—'
                      : <span className={`badge ${a.passed ? 'ok' : 'bad-badge'}`}>{a.passed ? 'PASS' : 'FAIL'}</span>}</td>
                    <td className="small">{a.status || '—'}</td>
                    <td className="small">{formatPackageDateTime(a.submitted_at)}</td>
                  </tr>
                ))}
                {!selected.attempts.length && <tr><td colSpan={7} className="muted">This package has no attempts.</td></tr>}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </>
  );
}
