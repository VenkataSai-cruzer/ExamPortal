import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useStudentAuth } from '../context/StudentAuthContext';

// Reads the assignment token from the URL (?at=...) or localStorage.
// The kiosk agent launches the student app with ?at=<token> in the URL.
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
  const { loginWithToken } = useStudentAuth();
  const navigate = useNavigate();
  const [status, setStatus] = useState<'loading' | 'error'>('loading');
  const [errorMsg, setErrorMsg] = useState('');

  useEffect(() => {
    const token = readAssignmentToken();
    if (!token) {
      setStatus('error');
      setErrorMsg('No exam assignment found. Please sit at your assigned computer and wait for the teacher to start the exam.');
      return;
    }
    loginWithToken(token)
      .then(() => navigate('/student/dashboard', { replace: true }))
      .catch((err: any) => {
        setStatus('error');
        setErrorMsg(err?.response?.data?.error || 'Failed to connect. Please ask your teacher to restart the exam on this PC.');
      });
  }, []);

  if (status === 'loading') {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50">
        <div className="text-center">
          <div className="w-10 h-10 border-4 border-brand-600 border-t-transparent rounded-full animate-spin mx-auto mb-4" />
          <p className="text-slate-600">Connecting to exam server…</p>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen flex items-center justify-center bg-slate-50 px-4">
      <div className="card p-8 w-full max-w-md text-center">
        <div className="w-11 h-11 rounded-xl bg-red-100 flex items-center justify-center mx-auto mb-4">
          <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="#dc2626" strokeWidth="1.75">
            <circle cx="12" cy="12" r="10" /><path d="M12 8v4m0 4h.01" />
          </svg>
        </div>
        <h1 className="text-lg font-bold text-slate-900 mb-2">Cannot Start Exam</h1>
        <p className="text-sm text-slate-600">{errorMsg}</p>
      </div>
    </div>
  );
}
