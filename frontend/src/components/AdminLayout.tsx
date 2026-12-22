import { NavLink, Outlet, useNavigate } from 'react-router-dom';
import { useEffect, useState } from 'react';
import { useAdminAuth } from '../context/AdminAuthContext';
import api from '../api/client';
import CommandPalette from './CommandPalette';

const navItems = [
  { to: '/admin/dashboard', label: 'Dashboard',      icon: 'grid',           group: 'main' },
  { to: '/admin/students',  label: 'Students',       icon: 'users',          group: 'main' },
  { to: '/admin/questions', label: 'Questions',      icon: 'file-text',      group: 'main' },
  { to: '/admin/exams',     label: 'Exams',          icon: 'calendar',       group: 'main' },
  { to: '/admin/live',      label: 'Live Monitoring',icon: 'activity',       group: 'main' },
  { to: '/admin/results',   label: 'Results',        icon: 'check-circle',   group: 'main' },
  { to: '/admin/certificates', label: 'Certificates',icon: 'award',          group: 'main' },
  { to: '/admin/reports',   label: 'Reports',        icon: 'bar-chart-2',    group: 'main' },
  { to: '/admin/cctv',      label: 'CCTV',           icon: 'camera',         group: 'system' },
  { to: '/admin/kiosks',    label: 'Kiosks',         icon: 'monitor',        group: 'system' },
  { to: '/admin/seating',   label: 'Seating',        icon: 'layout',         group: 'system' },
  { to: '/admin/system-updates', label: 'System Updates', icon: 'refresh-cw', group: 'system' },
  { to: '/admin/retention', label: 'Retention',      icon: 'archive',        group: 'system' },
  { to: '/admin/settings',  label: 'Settings',       icon: 'settings',       group: 'system' },
];

// Lucide-standard paths, strokeWidth 1.75, size 20
const Icon = ({ name }: { name: string }) => {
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
    layout: <><rect x="3" y="3" width="18" height="18" rx="2"/><path d="M3 9h18M9 21V9"/></>,
    'refresh-cw': <><path d="M21 2v6h-6"/><path d="M3 12a9 9 0 0 1 15-6.7L21 8M3 22v-6h6"/><path d="M21 12a9 9 0 0 1-15 6.7L3 16"/></>,
    archive: <><rect x="2" y="3" width="20" height="5" rx="1"/><path d="M4 8v11a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8M10 12h4"/></>,
    settings: <><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1Z"/></>,
    'log-out': <><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><polyline points="16 17 21 12 16 7"/><line x1="21" y1="12" x2="9" y2="12"/></>,
    'chevrons-left': <><polyline points="11 17 6 12 11 7"/><polyline points="18 17 13 12 18 7"/></>,
    'chevrons-right': <><polyline points="13 17 18 12 13 7"/><polyline points="6 17 11 12 6 7"/></>,
    menu: <><line x1="3" y1="6" x2="21" y2="6"/><line x1="3" y1="12" x2="21" y2="12"/><line x1="3" y1="18" x2="21" y2="18"/></>,
    search: <><circle cx="11" cy="11" r="8"/><path d="m21 21-4.35-4.35"/></>,
    upload: <><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" y1="3" x2="12" y2="15"/></>,
  };
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {paths[name] ?? null}
    </svg>
  );
};

export default function AdminLayout() {
  const { admin, logout } = useAdminAuth();
  const navigate = useNavigate();
  const [primaryIP, setPrimaryIP] = useState<string>('');
  const [port, setPort] = useState<number>(3000);
  const [connectedCount, setConnectedCount] = useState(0);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  useEffect(() => {
    let mounted = true;
    const fetchStatus = () => {
      api.get('/admin/server-status').then((res) => {
        if (!mounted) return;
        setPrimaryIP(res.data.primaryIP);
        setPort(res.data.port);
        setConnectedCount(res.data.connectedClients);
      }).catch(() => {});
    };
    fetchStatus();
    const interval = setInterval(fetchStatus, 8000);
    return () => { mounted = false; clearInterval(interval); };
  }, []);

  const handleLogout = () => { logout(); navigate('/admin/login'); };

  const mainNav   = navItems.filter((n) => n.group === 'main');
  const systemNav = navItems.filter((n) => n.group === 'system');

  return (
    <div className="min-h-screen flex" style={{ backgroundColor: '#f4f5f8' }}>
      {/* Mobile overlay */}
      {mobileMenuOpen && (
        <div className="fixed inset-0 bg-slate-900/50 z-40 md:hidden" onClick={() => setMobileMenuOpen(false)} />
      )}

      {/* Sidebar */}
      <aside
        className={`bg-navy-950 text-white flex flex-col shrink-0 transition-[width] duration-200 ease-out z-50
          ${sidebarCollapsed ? 'w-16' : 'w-60'}
          ${mobileMenuOpen ? 'fixed inset-y-0 left-0' : 'hidden md:flex'}`}
      >
        {/* Logo */}
        <div className={`px-4 py-4 border-b border-navy-800 flex items-center gap-3 ${sidebarCollapsed ? 'justify-center' : ''}`}>
          <div className="w-8 h-8 rounded-lg bg-brand-700 flex items-center justify-center shrink-0">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="white" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M9 11l3 3L22 4"/><path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11"/>
            </svg>
          </div>
          {!sidebarCollapsed && (
            <div className="min-w-0">
              <div className="text-sm font-semibold text-white truncate">{admin?.school_name || 'ExamPortal'}</div>
              <div className="text-xs text-navy-400">Faculty panel</div>
            </div>
          )}
        </div>

        {/* Navigation */}
        <nav className="flex-1 px-2 py-3 overflow-y-auto space-y-0.5">
          {mainNav.map((item) => (
            <NavLink
              key={item.to}
              to={item.to}
              end
              onClick={() => setMobileMenuOpen(false)}
              className={({ isActive }) =>
                `sidebar-nav-item ${isActive ? 'sidebar-nav-item-active' : 'sidebar-nav-item-inactive'} ${sidebarCollapsed ? 'justify-center px-0' : ''}`
              }
              title={sidebarCollapsed ? item.label : undefined}
            >
              <Icon name={item.icon} />
              {!sidebarCollapsed && item.label}
            </NavLink>
          ))}
          <div className="my-2 mx-2 border-t border-navy-800" />
          {systemNav.map((item) => (
            <NavLink
              key={item.to}
              to={item.to}
              end
              onClick={() => setMobileMenuOpen(false)}
              className={({ isActive }) =>
                `sidebar-nav-item ${isActive ? 'sidebar-nav-item-active' : 'sidebar-nav-item-inactive'} ${sidebarCollapsed ? 'justify-center px-0' : ''}`
              }
              title={sidebarCollapsed ? item.label : undefined}
            >
              <Icon name={item.icon} />
              {!sidebarCollapsed && item.label}
            </NavLink>
          ))}
        </nav>

        {/* User + Logout */}
        <div className="px-2 py-3 border-t border-navy-800 space-y-1">
          {!sidebarCollapsed && (
            <div className="px-3 py-2 rounded-lg">
              <div className="text-sm font-medium text-white truncate">{admin?.full_name}</div>
              <div className="text-xs text-navy-400 capitalize">{admin?.role || 'admin'}</div>
            </div>
          )}
          <button
            onClick={handleLogout}
            className={`sidebar-nav-item sidebar-nav-item-inactive w-full ${sidebarCollapsed ? 'justify-center px-0' : ''}`}
            title={sidebarCollapsed ? 'Log Out' : undefined}
          >
            <Icon name="log-out" />
            {!sidebarCollapsed && 'Log Out'}
          </button>
        </div>
      </aside>

      {/* Main content */}
      <div className="flex-1 min-w-0 flex flex-col">
        {/* Top header */}
        <header className="bg-white border-b border-slate-200 px-4 sm:px-6 py-3 flex items-center justify-between gap-4">
          <div className="flex items-center gap-2">
            {/* Mobile hamburger */}
            <button
              className="md:hidden btn-ghost btn-icon"
              onClick={() => setMobileMenuOpen(true)}
              aria-label="Open menu"
            >
              <Icon name="menu" />
            </button>
            {/* Desktop collapse */}
            <button
              className="hidden md:flex btn-ghost btn-icon"
              onClick={() => setSidebarCollapsed(!sidebarCollapsed)}
              title={sidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
              aria-label={sidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            >
              <Icon name={sidebarCollapsed ? 'chevrons-right' : 'chevrons-left'} />
            </button>
          </div>

          {/* Command palette trigger */}
          <button
            onClick={() => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true }))}
            className="hidden sm:flex items-center gap-2 text-sm text-slate-400 bg-slate-100 rounded-lg px-3 py-1.5 hover:text-slate-600 transition-colors duration-150"
            aria-label="Quick navigation (Ctrl K)"
          >
            <Icon name="search" />
            Jump to…
            <kbd className="text-[10px] font-mono bg-white border border-slate-200 rounded px-1 py-0.5">Ctrl K</kbd>
          </button>

          {/* Right: IP + connected */}
          <div className="flex items-center gap-4 shrink-0 text-sm text-slate-600">
            <span className="hidden sm:block font-mono text-slate-700">
              {primaryIP}:{port}
            </span>
            <span className="flex items-center gap-1.5">
              <span className="status-dot-green" aria-hidden="true" />
              {connectedCount} connected
            </span>
          </div>
        </header>

        <main className="flex-1 p-4 sm:p-6 lg:p-8 overflow-y-auto">
          <Outlet />
        </main>
        <CommandPalette />
      </div>
    </div>
  );
}
