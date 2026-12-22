import { FormEvent, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useStudentAuth } from '../context/StudentAuthContext';
import { apiErrorMessage } from '../api/client';

function readAssignmentToken(): string | null {
  try {
    const searchParams = new URLSearchParams(window.location.search);
    let token = searchParams.get('at');
    if (!token && window.location.hash.includes('?')) {
      token = new URLSearchParams(window.location.hash.split('?')[1]).get('at');
    }
    if (token) {
      localStorage.setItem('cbt_assignment_token', token);
      return token;
    }
    return localStorage.getItem('cbt_assignment_token');
  } catch {
    return localStorage.getItem('cbt_assignment_token');
  }
}

export default function StudentLogin() {
  const { login, passwordReset } = useStudentAuth();
  const navigate = useNavigate();
  const [admissionNumber, setAdmissionNumber] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [assignmentToken] = useState<string | null>(() => readAssignmentToken());

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    setLoading(true);
    try {
      await login(admissionNumber, password, assignmentToken || undefined);
      // login() updates passwordReset state; read it from context after the call.
      // We navigate inside a setTimeout so React has committed the state update.
      setTimeout(() => {
        if (localStorage.getItem('cbt_student_password_reset') === '1') {
          navigate('/student/change-password', { replace: true });
        } else {
          navigate('/student/dashboard', { replace: true });
        }
      }, 0);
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
              <path d="M22 10 12 4 2 10l10 6 10-6Z" />
              <path d="M6 12v5c0 1.1 2.7 3 6 3s6-1.9 6-3v-5" />
            </svg>
          </div>
          <h1 className="text-xl font-bold text-slate-900">Student Login</h1>
          <p className="text-sm text-slate-500 mt-1 mb-6">Use your admission number and password.</p>

          <form onSubmit={handleSubmit} className="space-y-4">
            <div>
              <label className="label">Admission Number</label>
              <input
                className="input"
                placeholder="e.g. 2024/001"
                value={admissionNumber}
                onChange={(e) => setAdmissionNumber(e.target.value)}
                autoFocus
                required
              />
            </div>
            <div>
              <label className="label">Password</label>
              <input className="input" type="password" value={password} onChange={(e) => setPassword(e.target.value)} required />
            </div>

            {error && (
              <div className="text-sm text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2">{error}</div>
            )}

            <button className="btn-primary w-full" disabled={loading}>
              {loading ? 'Signing in…' : 'Sign In'}
            </button>
          </form>
        </div>

        <p className="text-center text-xs text-slate-400 mt-5">
          Forgot your password? Ask your administrator to reset it.
        </p>
      </div>
    </div>
  );
}
