import { FormEvent, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useAdminAuth } from '../context/AdminAuthContext';
import { apiErrorMessage } from '../api/client';

export default function AdminLogin() {
  const { login } = useAdminAuth();
  const navigate = useNavigate();
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [needsTotp, setNeedsTotp] = useState(false);
  const [totpCode, setTotpCode] = useState('');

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
    <div className="min-h-screen flex items-center justify-center bg-slate-50 px-4">
      <div className="w-full max-w-sm animate-fade-in">
        <Link to="/" className="flex items-center gap-2 justify-center mb-8 text-slate-500 hover:text-slate-700 text-sm">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M19 12H5M12 19l-7-7 7-7" /></svg>
          Back
        </Link>

        <div className="card p-8">
          <div className="w-11 h-11 rounded-xl bg-brand-600 flex items-center justify-center mb-5">
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="white" strokeWidth="1.75">
              <circle cx="12" cy="8" r="4" />
              <path d="M4 21v-1a7 7 0 0 1 7-7h2a7 7 0 0 1 7 7v1" />
            </svg>
          </div>
          <h1 className="text-xl font-bold text-slate-900">Faculty Login</h1>
          <p className="text-sm text-slate-500 mt-1 mb-6">Sign in to ExamPortal to manage exams, students and results.</p>

          <form onSubmit={handleSubmit} className="space-y-4">
            <div>
              <label className="label">Username</label>
              <input className="input" value={username} onChange={(e) => setUsername(e.target.value)} autoFocus required />
            </div>
            <div>
              <label className="label">Password</label>
              <input className="input" type="password" value={password} onChange={(e) => setPassword(e.target.value)} required />
            </div>

            {needsTotp && (
              <div>
                <label className="label">Two-factor code</label>
                <input className="input tracking-widest text-center" inputMode="numeric" autoComplete="one-time-code"
                  placeholder="6-digit code" value={totpCode} autoFocus
                  onChange={(e) => setTotpCode(e.target.value.replace(/\D/g, '').slice(0, 6))} required />
                <p className="text-xs text-slate-400 mt-1">From your authenticator app.</p>
              </div>
            )}

            {error && (
              <div className="text-sm text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2">{error}</div>
            )}

            <button className="btn-primary w-full" disabled={loading}>
              {loading ? 'Signing in…' : needsTotp ? 'Verify & Sign In' : 'Sign In'}
            </button>
          </form>
        </div>

        <p className="text-center text-xs text-slate-400 mt-5">
          First time here? Use the faculty account configured on this server.
        </p>
      </div>
    </div>
  );
}
