import { Link } from 'react-router-dom';

// Clean wordmark icon — pencil on a document
function LogoMark() {
  return (
    <svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor"
      strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <path d="M12 20h9" />
      <path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z" />
    </svg>
  );
}

export default function RoleSelect() {
  return (
    <div className="min-h-screen bg-white flex flex-col">

      {/* ── Top nav bar ── */}
      <header className="h-14 border-b border-gray-100 flex items-center px-6 sm:px-8">
        <div className="flex items-center gap-2.5 text-gray-900">
          <div className="w-7 h-7 rounded-lg bg-gray-900 flex items-center justify-center text-white">
            <LogoMark />
          </div>
          <span className="font-semibold text-sm tracking-tight">ExamPortal</span>
        </div>
      </header>

      {/* ── Main split ── */}
      <div className="flex-1 flex flex-col lg:flex-row">

        {/* Left — headline + description */}
        <div className="flex-1 flex flex-col justify-center px-8 sm:px-14 lg:px-20 py-16 lg:py-0 max-w-2xl">
          <div className="animate-fade-in">

            {/* Eyebrow */}
            <div className="inline-flex items-center gap-2 text-xs font-medium text-gray-500 mb-6">
              <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 inline-block" />
              Server online · LAN only
            </div>

            <h1 className="text-4xl sm:text-5xl font-bold text-gray-900 leading-[1.1] tracking-tight">
              Computer-based<br />exams for your<br />institution.
            </h1>

            <p className="text-gray-500 mt-5 text-base leading-relaxed max-w-sm">
              Run secure, proctored exams across your lab. No internet needed — everything runs on your local network.
            </p>

            {/* CTA */}
            <div className="mt-10">
              <Link
                to="/admin/login"
                className="inline-flex items-center gap-2 bg-gray-900 text-white text-sm font-medium px-5 py-2.5 rounded-lg hover:bg-gray-800 transition-colors duration-150"
              >
                Sign in as Faculty
                <svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M5 12h14M13 6l6 6-6 6" />
                </svg>
              </Link>
            </div>

            {/* Stats row */}
            <div className="flex items-center gap-6 mt-12 pt-10 border-t border-gray-100">
              {[
                { value: 'Offline', label: 'No internet needed' },
                { value: 'Locked', label: 'Kiosk mode' },
                { value: 'Live', label: 'Real-time monitoring' },
              ].map((s) => (
                <div key={s.label}>
                  <div className="text-sm font-semibold text-gray-900">{s.value}</div>
                  <div className="text-xs text-gray-400 mt-0.5">{s.label}</div>
                </div>
              ))}
            </div>
          </div>
        </div>

        {/* Right — visual panel */}
        <div className="hidden lg:block w-[480px] xl:w-[560px] bg-gray-50 border-l border-gray-100 relative overflow-hidden">

          {/* Faint dot grid */}
          <div
            className="absolute inset-0"
            style={{
              backgroundImage: 'radial-gradient(circle, #d1d5db 1px, transparent 1px)',
              backgroundSize: '24px 24px',
            }}
          />

          {/* Mock UI card — exam card preview */}
          <div className="absolute inset-0 flex items-center justify-center p-10">
            <div className="w-full max-w-xs space-y-3 animate-fade-in" style={{ animationDelay: '100ms' }}>

              {/* Header chip */}
              <div className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-700 bg-emerald-50 border border-emerald-100 rounded-full px-3 py-1">
                <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
                Exam in progress
              </div>

              {/* Main card */}
              <div className="bg-white rounded-xl border border-gray-200 shadow-sm overflow-hidden">
                <div className="px-4 py-4 border-b border-gray-100">
                  <div className="text-xs text-gray-400 font-medium mb-1">Physics · Section A</div>
                  <div className="text-sm font-semibold text-gray-900">Mid-term Examination 2024</div>
                </div>
                <div className="px-4 py-4 space-y-3">
                  {/* Question */}
                  <div>
                    <div className="text-xs text-gray-400 mb-2">Question 12 of 40</div>
                    <div className="text-sm text-gray-800 leading-relaxed">
                      A body of mass 2 kg is dropped from rest. What is the velocity after 3 seconds?
                    </div>
                  </div>
                  {/* Options */}
                  <div className="space-y-2 pt-1">
                    {[
                      { label: 'A', text: '20.4 m/s', selected: false },
                      { label: 'B', text: '29.4 m/s', selected: true },
                      { label: 'C', text: '15.0 m/s', selected: false },
                    ].map((opt) => (
                      <div
                        key={opt.label}
                        className={`flex items-center gap-3 px-3 py-2.5 rounded-lg border text-xs transition-colors ${
                          opt.selected
                            ? 'border-indigo-500 bg-indigo-50 text-indigo-800'
                            : 'border-gray-200 text-gray-600'
                        }`}
                      >
                        <span className={`w-5 h-5 rounded-full flex items-center justify-center font-semibold text-[10px] shrink-0 ${
                          opt.selected ? 'bg-indigo-600 text-white' : 'bg-gray-100 text-gray-500'
                        }`}>
                          {opt.label}
                        </span>
                        {opt.text}
                      </div>
                    ))}
                  </div>
                </div>
                {/* Timer footer */}
                <div className="px-4 py-2.5 bg-gray-50 border-t border-gray-100 flex items-center justify-between">
                  <span className="text-xs text-gray-400">28 minutes left</span>
                  <div className="w-20 h-1.5 rounded-full bg-gray-200 overflow-hidden">
                    <div className="h-full w-[70%] rounded-full bg-indigo-500" />
                  </div>
                </div>
              </div>

              {/* Monitor strip */}
              <div className="bg-white rounded-xl border border-gray-200 shadow-sm px-4 py-3 flex items-center justify-between">
                <div className="text-xs text-gray-500 font-medium">Students connected</div>
                <div className="flex items-center gap-1.5">
                  <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
                  <span className="text-xs font-semibold text-gray-900">24</span>
                </div>
              </div>
            </div>
          </div>
        </div>

      </div>
    </div>
  );
}
