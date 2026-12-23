import { FormEvent, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useAdminAuth } from '../context/AdminAuthContext';
import { apiErrorMessage } from '../api/client';

function LogoMark() {
  return (
    <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor"
      strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <path d="M12 20h9" />
      <path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z" />
    </svg>
  );
}

export default function AdminLogin() {
  const { login } = useAdminAuth();
  const navigate = useNavigate();
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [needsTotp, setNeedsTotp] = useState(false);
  const [totpCode, setTotpCode] = useState('');
  const [showPassword, setShowPassword] = useState(false);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    setLoading(true);
    try {
      const result = await login(username, password, needsTotp ? totpCode : undefined);
      if (result.requiresTotp) {
        setNeedsTotp(true);
        return;
      }
      navigate('/admin/dashboard');
    } catch (err) {
      setError(apiErrorMessage(err));
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen bg-white flex flex-col">

      {/* Top bar */}
      <header className="h-14 border-b border-gray-100 flex items-center px-6 sm:px-8">
        <Link to="/" className="flex items-center gap-2.5 text-gray-900 hover:opacity-80 transition-opacity">
          <div className="w-7 h-7 rounded-lg bg-gray-900 flex items-center justify-center text-white">
            <LogoMark />
          </div>
          <span className="font-semibold text-sm tracking-tight">ExamPortal</span>
        </Link>
      </header>

      {/* Form centered */}
      <div className="flex-1 flex items-center justify-center px-4 py-10">
        <div className="w-full max-w-[360px] animate-fade-in">

          {needsTotp ? (
            /* ── 2FA step ── */
            <>
              <div className="mb-7">
                <h1 className="text-xl font-bold text-gray-900">Two-factor authentication</h1>
                <p className="text-sm text-gray-500 mt-1.5">
                  Open your authenticator app and enter the 6-digit code.
                </p>
              </div>

              <form onSubmit={handleSubmit} className="space-y-4">
                <div className="field">
                  <label className="label">Authentication code</label>
                  <input
                    className="input tracking-[0.5em] text-center text-lg font-mono"
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    placeholder="000 000"
                    value={totpCode}
                    autoFocus
                    onChange={(e) => setTotpCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                    maxLength={6}
                    required
                  />
                </div>

                {error && <ErrorBanner message={error} />}

                <button className="btn-primary w-full" disabled={loading}>
                  {loading ? <Spinner /> : 'Verify'}
                </button>
                <button
                  type="button"
                  onClick={() => { setNeedsTotp(false); setTotpCode(''); setError(''); }}
                  className="btn-ghost w-full text-gray-500"
                >
                  Back to sign in
                </button>
              </form>
            </>
          ) : (
            /* ── Main sign-in step ── */
            <>
              <div className="mb-7">
                <h1 className="text-xl font-bold text-gray-900">Sign in</h1>
                <p className="text-sm text-gray-500 mt-1.5">
                  Faculty access to ExamPortal
                </p>
              </div>

              <form onSubmit={handleSubmit} className="space-y-4">
                <div className="field">
                  <label className="label" htmlFor="username">Username</label>
                  <input
                    id="username"
                    className="input"
                    value={username}
                    onChange={(e) => setUsername(e.target.value)}
                    autoFocus
                    autoComplete="username"
                    spellCheck={false}
                    required
                  />
                </div>

                <div className="field">
                  <label className="label" htmlFor="password">Password</label>
                  <div className="relative">
                    <input
                      id="password"
                      className="input pr-10"
                      type={showPassword ? 'text' : 'password'}
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      autoComplete="current-password"
                      required
                    />
                    <button
                      type="button"
                      className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600 transition-colors"
                      onClick={() => setShowPassword(!showPassword)}
                      aria-label={showPassword ? 'Hide password' : 'Show password'}
                      aria-pressed={showPassword}
                    >
                      {showPassword ? (
                        <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
                          <path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19M1 1l22 22" />
                        </svg>
                      ) : (
                        <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
                          <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z" />
                          <circle cx="12" cy="12" r="3" />
                        </svg>
                      )}
                    </button>
                  </div>
                </div>

                {error && <ErrorBanner message={error} />}

                <button className="btn-primary w-full" disabled={loading}>
                  {loading ? <Spinner /> : 'Sign in'}
                </button>
              </form>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

function ErrorBanner({ message }: { message: string }) {
  return (
    <div className="flex items-start gap-2.5 text-sm text-red-700 bg-red-50 border border-red-200 rounded-lg px-3.5 py-3">
      <svg aria-hidden="true" className="shrink-0 mt-px" width="14" height="14" viewBox="0 0 24 24" fill="none"
        stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
        <circle cx="12" cy="12" r="10" />
        <line x1="12" y1="8" x2="12" y2="12" />
        <line x1="12" y1="16" x2="12.01" y2="16" />
      </svg>
      {message}
    </div>
  );
}

function Spinner() {
  return (
    <span className="flex items-center justify-center gap-2">
      <svg aria-hidden="true" className="animate-spin" width="14" height="14" viewBox="0 0 24 24"
        fill="none" stroke="currentColor" strokeWidth="2.5">
        <path d="M21 12a9 9 0 1 1-6.2-8.56" />
      </svg>
      Signing in…
    </span>
  );
}
