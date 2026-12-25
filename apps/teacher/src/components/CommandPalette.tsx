import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';

// Ctrl/Cmd+K quick navigation, like modern SaaS products. Faculty can
// jump to any section (and common actions) without hunting the sidebar.
const ITEMS = [
  { label: 'Home', to: '/admin/dashboard', hint: 'Overview' },
  { label: 'Receive Exam', to: '/admin/sync', hint: 'Faculty Portal exam → lab' },
  { label: 'Students', to: '/admin/students', hint: 'Manage students' },
  { label: 'Import students', to: '/admin/students/import', hint: 'Excel / CSV' },
  { label: 'Questions', to: '/admin/questions', hint: 'Question bank' },
  { label: 'Exams', to: '/admin/exams', hint: 'Create & release' },
  { label: 'Live Monitor', to: '/admin/live', hint: 'Watch the lab' },
  { label: 'Results', to: '/admin/results', hint: 'Scores & exports' },
  { label: 'Certificates', to: '/admin/certificates', hint: 'Issue & verify' },
  { label: 'Reports', to: '/admin/reports', hint: 'Analytics' },
  { label: 'CCTV', to: '/admin/cctv', hint: 'Cameras & AI alerts' },
  { label: 'Lab Companion', to: '/admin/lab-companion', hint: 'Mobile lab control & readiness' },
  { label: 'Laboratory', to: '/admin/kiosks', hint: 'Student PCs, CCTV, seating' },
  { label: 'Advanced · Seating', to: '/admin/seating', hint: 'Optional Normal/Toast seat plans — Start Kiosk seats automatically' },
  { label: 'System Updates', to: '/admin/system-updates', hint: 'Fleet updates' },
  { label: 'Retention', to: '/admin/retention', hint: 'Data retention' },
  { label: 'Settings', to: '/admin/settings', hint: 'Profile, 2FA, backup' },
];

export default function CommandPalette() {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [index, setIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const navigate = useNavigate();

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setOpen((v) => !v);
        setQuery('');
        setIndex(0);
      }
      if (e.key === 'Escape') setOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  useEffect(() => {
    if (open) inputRef.current?.focus();
  }, [open ]);

  const filtered = useMemo(
    () => ITEMS.filter((i) => i.label.toLowerCase().includes(query.toLowerCase())),
    [query]
  );

  if (!open) return null;

  const choose = (to: string) => {
    setOpen(false);
    navigate(to);
  };

  return (
    <div className="fixed inset-0 z-[60] flex items-start justify-center bg-gray-900/50 px-4 pt-[12vh] animate-modal-backdrop"
      onClick={() => setOpen(false)} role="dialog" aria-modal="true" aria-label="Quick navigation">
      <div className="w-full max-w-lg bg-white rounded-3xl shadow-card-xl overflow-hidden animate-modal-content flex flex-col max-h-[calc(100dvh-12vh-2rem)]"
        onClick={(e) => e.stopPropagation()}>
        <input
          ref={inputRef}
          value={query}
          onChange={(e) => { setQuery(e.target.value); setIndex(0); }}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown') { e.preventDefault(); setIndex((i) => Math.min(i + 1, filtered.length - 1)); }
            if (e.key === 'ArrowUp') { e.preventDefault(); setIndex((i) => Math.max(i - 1, 0)); }
            if (e.key === 'Enter' && filtered[index]) choose(filtered[index].to);
          }}
          placeholder="Jump to… (type to filter)"
          className="w-full px-4 py-3.5 text-sm outline-none border-b border-gray-100"
          aria-label="Search sections"
        />
        <ul className="max-h-80 overflow-y-auto overscroll-contain min-h-0 p-2 space-y-0.5">
          {filtered.map((item, i) => (
            <li key={item.to}>
              <button
                onClick={() => choose(item.to)}
                onMouseEnter={() => setIndex(i)}
                className={`w-full flex items-center justify-between rounded-lg px-3 py-2.5 text-left text-sm transition-colors duration-150 ease-out ${
                  i === index ? 'bg-brand-50 text-brand-700' : 'text-gray-700'
                }`}
              >
                <span className="font-medium">{item.label}</span>
                <span className="text-xs text-gray-400">{item.hint}</span>
              </button>
            </li>
          ))}
          {filtered.length === 0 && (
            <li className="px-3 py-4 text-sm text-gray-400">No matching section.</li>
          )}
        </ul>
        <div className="px-4 py-2.5 bg-gray-50 border-t border-gray-100 text-[11px] text-gray-400 flex gap-4">
          <span>↑↓ navigate</span><span>Enter open</span><span>Esc close</span>
        </div>
      </div>
    </div>
  );
}
