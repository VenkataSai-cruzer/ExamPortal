import { NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { useEffect, useRef, useState } from 'react';
import { useAdminAuth } from '../context/AdminAuthContext';
import api from '../api/client';
import CommandPalette from './CommandPalette';

// One simple daily flow. Certificates (from Results/Exams), Seating
// (from Exams), CCTV + Lab Companion (from Laboratory/Live), Reports,
// Retention and Updates stay available via context links and Ctrl+K —
// they are not daily sidebar clutter.
const navItems = [
  { to: '/admin/dashboard', label: 'Home',           icon: 'grid',           group: 'main' },
  { to: '/admin/sync',      label: 'Receive Exam',   icon: 'refresh-cw',     group: 'main' },
  { to: '/admin/exams',     label: 'Exams',          icon: 'calendar',       group: 'main' },
  { to: '/admin/live',      label: 'Live Monitor',   icon: 'activity',       group: 'main' },
  { to: '/admin/cctv',      label: 'CCTV',           icon: 'camera',         group: 'main' },
  { to: '/admin/results',   label: 'Results',        icon: 'check-circle',   group: 'main' },
  { to: '/admin/students',  label: 'Students',       icon: 'users',          group: 'prepare' },
  { to: '/admin/questions', label: 'Questions',      icon: 'file-text',      group: 'prepare' },
  { to: '/admin/kiosks',    label: 'Laboratory',     icon: 'monitor',        group: 'prepare' },
  { to: '/admin/certificates', label: 'Certificates', icon: 'award',        group: 'prepare' },
  { to: '/admin/reports',   label: 'Reports',        icon: 'bar-chart-2',    group: 'prepare' },
  { to: '/admin/lab-companion', label: 'Lab Companion', icon: 'smartphone', group: 'prepare' },
  { to: '/admin/system-updates', label: 'System Updates', icon: 'refresh-cw', group: 'prepare' },
  { to: '/admin/retention', label: 'Data Retention', icon: 'archive',        group: 'prepare' },
  { to: '/admin/settings',  label: 'Settings',       icon: 'settings',       group: 'prepare' },
];

const Icon = ({ name, size = 16 }: { name: string; size?: number }) => {
  const paths: Record<string, JSX.Element> = {
    grid: <><rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/></>,
    users: <><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></>,
    'file-text': <><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Z"/><path d="M14 2v6h6"/><path d="M9 13h6M9 17h4"/></>,
    calendar: <><rect x="3" y="4" width="18" height="18" rx="2"/><path d="M16 2v4M8 2v4M3 10h18"/></>,
    activity: <path d="M22 12h-4l-3 9L9 3l-3 9H2"/>,
    'check-circle': <><circle cx="12" cy="12" r="10"/><path d="m9 12 2 2 4-4"/></>,
    award: <><circle cx="12" cy="8" r="6"/><path d="M8.21 13.89 7 23l5-3 5 3-1.21-9.11"/></>,
    'bar-chart-2': <path d="M18 20V10M12 20V4M6 20v-6"/>,
    camera: <><path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z"/><circle cx="12" cy="13" r="4"/></>,
    monitor: <><rect x="2" y="3" width="20" height="14" rx="2"/><path d="M8 21h8M12 17v4"/></>,
    smartphone: <><rect x="5" y="2" width="14" height="20" rx="2"/><path d="M12 18h.01"/></>,
    layout: <><rect x="3" y="3" width="18" height="18" rx="2"/><path d="M3 9h18M9 21V9"/></>,
    'refresh-cw': <><path d="M21 2v6h-6"/><path d="M3 12a9 9 0 0 1 15-6.7L21 8M3 22v-6h6"/><path d="M21 12a9 9 0 0 1-15 6.7L3 16"/></>,
    archive: <><rect x="2" y="3" width="20" height="5" rx="1"/><path d="M4 8v11a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8M10 12h4"/></>,
    settings: <><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1Z"/></>,
    'log-out': <><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><polyline points="16 17 21 12 16 7"/><line x1="21" y1="12" x2="9" y2="12"/></>,
    'panel-left': <><rect x="3" y="3" width="18" height="18" rx="2"/><path d="M9 3v18"/></>,
    menu: <><line x1="3" y1="6" x2="21" y2="6"/><line x1="3" y1="12" x2="21" y2="12"/><line x1="3" y1="18" x2="21" y2="18"/></>,
    search: <><circle cx="11" cy="11" r="8"/><path d="m21 21-4.35-4.35"/></>,
    wifi: <><path d="M5 12.55a11 11 0 0 1 14.08 0"/><path d="M1.42 9a16 16 0 0 1 21.16 0"/><path d="M8.53 16.11a6 6 0 0 1 6.95 0"/><line x1="12" y1="20" x2="12.01" y2="20"/></>,
    'chevron-down': <path d="m6 9 6 6 6-6"/>,
    pencil: <><path d="M12 20h9"/><path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"/></>,
  };
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor"
      strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {paths[name] ?? null}
    </svg>
  );
};

export default function AdminLayout() {
  const { admin, logout } = useAdminAuth();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const mainRef = useRef<HTMLElement>(null);
  const [primaryIP, setPrimaryIP] = useState<string>('');
  const [port, setPort] = useState<number | null>(null);
  // null until the first status reply — showing 0 before that reads as
  // "nobody online" even while students are connected.
  const [connectedCount, setConnectedCount] = useState<number | null>(null);
  const [serverState, setServerState] = useState<'unknown' | 'ok' | 'down' | 'restarted'>('unknown');
  const [updateBanner, setUpdateBanner] = useState<any>(null);
  useEffect(() => {
    const poll = () => api.get('/admin/releases/updater-status').then((r) => {
      const u = r.data;
      setUpdateBanner(u && u.available && (u.updateReady || /downloading|ready/i.test(u.status || '')) ? u : null);
    }).catch(() => {});
    poll(); const t = setInterval(poll, 30000); return () => clearInterval(t);
  }, []);
  const lastUptimeRef = useRef<number | null>(null);
  const wasDownRef = useRef(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(() => {
    try { return localStorage.getItem('proctify-sidebar-collapsed') === '1'; } catch { return false; }
  });
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [accountMenuOpen, setAccountMenuOpen] = useState(false);
  const accountMenuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    try { localStorage.setItem('proctify-sidebar-collapsed', sidebarCollapsed ? '1' : '0'); } catch { /* private mode */ }
  }, [sidebarCollapsed]);

  // Account menu: close on outside click / Escape, like real product shells.
  useEffect(() => {
    if (!accountMenuOpen) return;
    const onPointer = (e: MouseEvent) => {
      if (accountMenuRef.current && !accountMenuRef.current.contains(e.target as Node)) setAccountMenuOpen(false);
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setAccountMenuOpen(false); };
    document.addEventListener('mousedown', onPointer);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onPointer);
      document.removeEventListener('keydown', onKey);
    };
  }, [accountMenuOpen]);

  useEffect(() => {
    let mounted = true;
    const fetchStatus = () => {
      if (document.hidden) return;
      api.get('/admin/server-status', { timeout: 5000 }).then((res) => {
        if (!mounted) return;
        setPrimaryIP(res.data.primaryIP || '');
        setPort(typeof res.data.port === 'number' ? res.data.port : null);
        // Approved PCs online only — never substitute the student-socket
        // count under a PC label.
        setConnectedCount(typeof res.data.onlinePcs === 'number' ? res.data.onlinePcs : null);
        const up = typeof res.data.uptimeSeconds === 'number' ? res.data.uptimeSeconds : null;
        const restarted = wasDownRef.current || (up !== null && lastUptimeRef.current !== null && up < lastUptimeRef.current);
        if (up !== null) lastUptimeRef.current = up;
        wasDownRef.current = false;
        if (restarted) {
          setServerState('restarted');
          setTimeout(() => { if (mounted) setServerState((s) => (s === 'restarted' ? 'ok' : s)); }, 12000);
        } else {
          setServerState((s) => (s === 'restarted' ? s : 'ok'));
        }
      }).catch(() => {
        if (!mounted) return;
        wasDownRef.current = true;
        setServerState('down');
        setConnectedCount(null);
        setPrimaryIP(''); setPort(null);
      });
    };
    fetchStatus();
    const interval = setInterval(fetchStatus, 15000);
    return () => { mounted = false; clearInterval(interval); };
  }, []);

  // App-shell mode: lock document scrolling while the admin shell is
  // mounted (see html.admin-shell in index.css). Removed on unmount
  // so login/student pages scroll normally again.
  useEffect(() => {
    document.documentElement.classList.add('admin-shell');
    return () => document.documentElement.classList.remove('admin-shell');
  }, []);

  // Each admin page starts at the top of the internal scroll region,
  // and sticky tab bars stack under the measured page-header height.
  useEffect(() => {
    const main = mainRef.current;
    if (!main) return;
    main.scrollTo({ top: 0 });
    setMobileMenuOpen(false);
    setAccountMenuOpen(false);
    const header = main.querySelector<HTMLElement>('.page-header');
    if (!header) {
      main.style.setProperty('--admin-page-header-h', '0px');
      return;
    }
    const apply = () =>
      main.style.setProperty('--admin-page-header-h', `${header.offsetHeight}px`);
    apply();
    const observer = new ResizeObserver(apply);
    observer.observe(header);
    return () => observer.disconnect();
  }, [pathname]);

  useEffect(() => {
    if (!mobileMenuOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMobileMenuOpen(false);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [mobileMenuOpen]);

  const handleLogout = () => { logout(); navigate('/admin/login'); };
  const mainNav    = navItems.filter((n) => n.group === 'main');
  const prepareNav = navItems.filter((n) => n.group === 'prepare');

  const initials = admin?.full_name
    ? admin.full_name.split(' ').map((n: string) => n[0]).join('').slice(0, 2).toUpperCase()
    : 'FA';

  return (
    <div className="flex h-dvh max-h-dvh w-full overflow-hidden" style={{ backgroundColor: '#fafafa' }}>

      {/* Mobile overlay */}
      {mobileMenuOpen && (
        <div
          className="fixed inset-0 bg-black/30 z-40 md:hidden"
          onClick={() => setMobileMenuOpen(false)}
        />
      )}

      {/* ============================================================
          SIDEBAR — clean white/gray, left border only
          ============================================================ */}
      <aside data-shell="sidebar"
        className={`bg-white border-r border-gray-200 flex-col shrink-0 h-full min-h-0
          transition-all duration-200 ease-out z-50 w-[220px]
          ${sidebarCollapsed ? 'md:w-[56px]' : 'md:w-[220px]'}
          ${mobileMenuOpen ? 'flex fixed inset-y-0 left-0 shadow-xl' : 'hidden md:flex'}`}
      >
        {/* Wordmark */}
        <div className={`h-14 border-b border-gray-100 flex items-center shrink-0 px-4 gap-2.5
          ${sidebarCollapsed ? 'md:justify-center md:px-0 md:gap-0' : ''}`}>
          <div className="w-7 h-7 rounded-md bg-brand-600 flex items-center justify-center shrink-0 text-white">
            <Icon name="pencil" size={14} />
          </div>
          <span className={`min-w-0 ${sidebarCollapsed ? 'md:hidden' : ''}`}>
            <span className="block font-semibold text-sm text-gray-900 tracking-tight truncate">Proctify</span>
            {admin?.school_name && !['My School', 'My College'].includes(admin.school_name) && (
              <span className="block text-[11px] text-gray-500 truncate">{admin.school_name}</span>
            )}
          </span>
        </div>

        {/* Nav */}
        <nav data-shell="sidebar-nav" className="admin-sidebar-nav flex-1 min-h-0 overflow-y-auto overscroll-contain py-3 px-2 space-y-0.5" aria-label="Admin">
          {mainNav.map((item) => (
            <NavLink
              key={item.to}
              to={item.to}
              end
              onClick={() => setMobileMenuOpen(false)}
              title={sidebarCollapsed ? item.label : undefined}
              className={({ isActive }) =>
                `flex items-center gap-2.5 px-2.5 py-2 rounded-lg text-sm font-medium
                 transition-colors duration-100
                 ${sidebarCollapsed ? 'md:justify-center md:px-0' : ''}
                 ${isActive
                   ? 'bg-brand-50 text-brand-700'
                   : 'text-gray-500 hover:bg-gray-100 hover:text-gray-900'}`
              }
            >
              <Icon name={item.icon} size={15} />
              <span className={`truncate ${sidebarCollapsed ? 'md:hidden' : ''}`}>{item.label}</span>
            </NavLink>
          ))}

          {/* Divider */}
          <div className="my-2 mx-1 border-t border-gray-100" />

          <div className={`px-2.5 pb-1 text-[10px] font-semibold uppercase tracking-widest text-gray-400 select-none ${sidebarCollapsed ? 'md:hidden' : ''}`}>
            Prepare & lab
          </div>

          {prepareNav.map((item) => (
            <NavLink
              key={item.to}
              to={item.to}
              end
              onClick={() => setMobileMenuOpen(false)}
              title={sidebarCollapsed ? item.label : undefined}
              className={({ isActive }) =>
                `flex items-center gap-2.5 px-2.5 py-2 rounded-lg text-sm font-medium
                 transition-colors duration-100
                 ${sidebarCollapsed ? 'md:justify-center md:px-0' : ''}
                 ${isActive
                   ? 'bg-brand-50 text-brand-700'
                   : 'text-gray-500 hover:bg-gray-100 hover:text-gray-900'}`
              }
            >
              <Icon name={item.icon} size={15} />
              <span className={`truncate ${sidebarCollapsed ? 'md:hidden' : ''}`}>{item.label}</span>
            </NavLink>
          ))}
        </nav>

        {/* Sidebar footer: product only. Account lives in the top
            header (top-right), like real product apps. */}
        <div className={`border-t border-gray-100 px-4 py-3 shrink-0 ${sidebarCollapsed ? 'md:hidden' : ''}`}>
          <div className="text-[11px] text-gray-400">Proctify Teacher</div>
          <div className="text-[11px] text-gray-400">Lab exam server</div>
        </div>
      </aside>

      {/* ============================================================
          MAIN
          ============================================================ */}
      <div className="flex-1 min-w-0 min-h-0 h-full flex flex-col overflow-hidden">

        {/* Topbar */}
        <header data-shell="topbar" className="h-14 bg-white border-b border-gray-200 px-4 flex items-center justify-between gap-4 shrink-0 relative z-30">
          <div className="flex items-center gap-1">
            {/* Mobile */}
            <button
              className="md:hidden btn-ghost btn-icon -ml-1"
              onClick={() => setMobileMenuOpen(true)}
              aria-label="Open menu"
              aria-expanded={mobileMenuOpen}
            >
              <Icon name="menu" />
            </button>
            {/* Desktop collapse */}
            <button
              className="hidden md:flex btn-ghost btn-icon -ml-1"
              onClick={() => setSidebarCollapsed(!sidebarCollapsed)}
              aria-label={sidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
              aria-pressed={sidebarCollapsed}
              title={sidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            >
              <Icon name="panel-left" />
            </button>
          </div>

          {/* Command palette */}
          <button
            onClick={() => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true }))}
            className="hidden sm:flex flex-1 max-w-[280px] items-center gap-2 text-sm text-gray-400
              bg-gray-50 border border-gray-200 rounded-lg px-3 py-1.5
              hover:border-gray-300 hover:text-gray-600 transition-colors duration-150"
            aria-label="Quick navigation (Ctrl K)"
          >
            <Icon name="search" size={14} />
            <span className="flex-1 text-left text-sm">Search…</span>
            <kbd className="text-[11px] font-mono bg-white border border-gray-200 rounded px-1.5 py-0.5 text-gray-400">
              ⌘K
            </kbd>
          </button>

          {/* Right cluster */}
          <div className="flex items-center gap-3 shrink-0">
            {/* Server */}
            <div className="hidden sm:flex items-center gap-1.5 text-xs text-gray-400 bg-gray-50 border border-gray-200 rounded-lg px-3 py-1.5">
              <Icon name="wifi" size={13} />
              <span className="font-mono text-gray-600">{primaryIP && port ? `${primaryIP}:${port}` : serverState === 'down' ? 'Server unreachable' : 'Checking server…'}</span>
            </div>

            {/* Approved lab PCs with a fresh heartbeat (Laboratory count).
                Unknown until the first status reply — no green dot yet. */}
            <div
              className="flex items-center gap-1.5 text-xs font-medium text-gray-600"
              title="Approved lab PCs online (same count as Laboratory)"
              role="status"
              aria-label={connectedCount === null ? 'Approved PCs online: checking' : `${connectedCount} approved PCs online`}
            >
              <span aria-hidden="true" className={`w-1.5 h-1.5 rounded-full shrink-0 ${serverState === 'down' ? 'bg-red-500' : serverState === 'unknown' ? 'bg-gray-300' : 'bg-emerald-500'}`} />
              {connectedCount ?? '—'}<span className="hidden sm:inline">approved PCs online</span>
            </div>

            {/* Account — top-right, like real product apps */}
            <div className="relative" ref={accountMenuRef}>
              <button
                type="button"
                onClick={() => setAccountMenuOpen((v) => !v)}
                aria-haspopup="menu"
                aria-expanded={accountMenuOpen}
                aria-label={`Account: ${admin?.full_name || 'Administrator'}`}
                className="flex items-center gap-2 rounded-lg pl-1 pr-2 py-1 hover:bg-gray-100 transition-colors duration-100"
              >
                <span className="w-7 h-7 rounded-full bg-brand-600 text-white flex items-center justify-center text-[11px] font-bold select-none shrink-0">
                  {initials}
                </span>
                <span className="hidden lg:block text-left leading-tight">
                  <span className="block text-xs font-semibold text-gray-900 max-w-[140px] truncate">{admin?.full_name || 'Administrator'}</span>
                  <span className="block text-[11px] text-gray-500 capitalize">{admin?.role === 'admin' || !admin?.role ? 'Administrator' : admin.role}</span>
                </span>
                <span className="text-gray-400"><Icon name="chevron-down" size={14} /></span>
              </button>
              {accountMenuOpen && (
                <div role="menu" aria-label="Account" className="absolute right-0 top-full mt-2 w-56 bg-white border border-gray-200 rounded-lg shadow-lg py-1 z-50">
                  <div className="px-3 py-2 border-b border-gray-100">
                    <div className="text-sm font-semibold text-gray-900 truncate">{admin?.full_name || 'Administrator'}</div>
                    <div className="text-xs text-gray-500 capitalize">{admin?.role === 'admin' || !admin?.role ? 'Administrator' : admin.role}{admin?.school_name ? ` · ${admin.school_name}` : ''}</div>
                  </div>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => { setAccountMenuOpen(false); navigate('/admin/settings'); }}
                    className="flex w-full items-center gap-2.5 px-3 py-2 text-sm text-gray-700 hover:bg-gray-50 text-left"
                  >
                    <Icon name="settings" size={15} /> Settings
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={handleLogout}
                    className="flex w-full items-center gap-2.5 px-3 py-2 text-sm text-gray-700 hover:bg-gray-50 text-left"
                  >
                    <Icon name="log-out" size={15} /> Sign out
                  </button>
                </div>
              )}
            </div>
          </div>
        </header>

        {/* Page — the only scrolling region in the admin shell.
            Sidebar/topbar stay fixed; page headers, tab bars, tables
            and modals manage their own internal scroll/sticky. */}
        <main
          ref={mainRef}
          data-shell="main-scroll" className="admin-main flex-1 min-h-0 min-w-0 overflow-y-auto overflow-x-hidden overscroll-contain"
        >
          <div className="admin-page">
            {serverState === 'down' && (
              <div className="card p-3 mb-4 text-sm text-red-700 bg-red-50 border-red-200/30" role="alert">
                Server unreachable — it may be restarting. Figures on this page may be stale; this banner clears automatically when the server responds again. Do not start or end an exam until it clears.
              </div>
            )}
            {serverState === 'restarted' && (
              <div className="card p-3 mb-4 text-sm text-emerald-800 bg-emerald-50 border-emerald-200/40" role="status">
                Server restarted / reconnected — live counts are fresh again. Reload the page if any figure still looks stale.
              </div>
            )}
            {updateBanner && pathname !== '/admin/system-updates' && (
              <div className="card p-3 mb-4 text-sm flex flex-wrap items-center justify-between gap-2" role="status">
                <span>{updateBanner.updateReady ? 'Teacher update downloaded — restart to install. Exam data is kept.' : updateBanner.status}</span>
                <NavLink to="/admin/system-updates" className="btn-primary btn-sm">Update now</NavLink>
              </div>
            )}
            <div key={pathname} className="route-enter">
              <Outlet />
            </div>
          </div>
        </main>

        <CommandPalette />
      </div>
    </div>
  );
}
