import { Link } from 'react-router-dom';

export default function RoleSelect() {
  return (
    <div className="min-h-screen flex items-center justify-center bg-gradient-to-b from-brand-950 via-brand-900 to-brand-800 px-4">
      <div className="w-full max-w-3xl animate-fade-in">
        <div className="text-center mb-10">
          <div className="inline-flex items-center justify-center w-16 h-16 rounded-2xl bg-white/10 backdrop-blur border border-white/20 mb-5">
            <svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="white" strokeWidth="1.75">
              <path d="M9 11l3 3L22 4" />
              <path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11" />
            </svg>
          </div>
          <h1 className="text-3xl sm:text-4xl font-extrabold text-white tracking-tight">CBT Examination System</h1>
          <p className="text-brand-200 mt-2 text-sm sm:text-base">Offline, local-network computer-based testing</p>
        </div>

        <div className="grid gap-5">
          <Link
            to="/admin/login"
            className="group card bg-white/95 hover:bg-white p-7 flex flex-col items-start gap-3 transition-all hover:-translate-y-0.5 hover:shadow-card-lg"
          >
            <div className="w-11 h-11 rounded-xl bg-brand-100 text-brand-700 flex items-center justify-center">
              <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75">
                <circle cx="12" cy="8" r="4" />
                <path d="M4 21v-1a7 7 0 0 1 7-7h2a7 7 0 0 1 7 7v1" />
              </svg>
            </div>
            <div>
              <h2 className="font-semibold text-slate-900 text-lg">Faculty</h2>
              <p className="text-sm text-slate-500 mt-1">Manage students, questions, exams, and results.</p>
            </div>
            <span className="mt-auto text-sm font-medium text-brand-600 group-hover:translate-x-1 transition-transform inline-flex items-center gap-1">
              Continue
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5"><path d="M5 12h14M13 6l6 6-6 6" /></svg>
            </span>
          </Link>
        </div>

        <p className="text-center text-brand-300 text-xs mt-8">Runs entirely on your local network — no internet required.</p>
      </div>
    </div>
  );
}
