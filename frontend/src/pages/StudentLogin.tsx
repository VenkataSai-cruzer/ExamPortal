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
    let cancelled = false;
    const attempt = () => {
      const token = readAssignmentToken();
      if (!token) { setStatus('error'); setErrorMsg(''); return; }
      setStatus('loading');
      loginWithToken(token)
        .then(() => { if (!cancelled) navigate('/student/dashboard', { replace: true }); })
        .catch((err: any) => {
          if (cancelled) return;
          // Stale/expired assignment: clear it and go back to waiting so a
          // fresh Publish/Start from the teacher can deliver a new token.
          try { localStorage.removeItem('cbt_assignment_token'); } catch {}
          setStatus('error');
          setErrorMsg(err?.response?.data?.error || 'Could not connect to the exam server yet.');
        });
    };
    attempt();
    const timer = setInterval(attempt, 5000);
    return () => { cancelled = true; clearInterval(timer); };
  }, []);

  if (status === 'loading') {
    return (
      <div className="min-h-screen flex items-center justify-center bg-navy-950 px-4" role="status" aria-live="polite">
        <div className="text-center">
          <div aria-hidden="true" className="w-12 h-12 border-[3px] border-indigo-400/40 border-t-indigo-300 rounded-full animate-spin mx-auto mb-5" />
          <p className="text-sm text-gray-200 font-medium">Connecting to the exam server…</p>
          <p className="text-xs text-gray-300 mt-1">Please wait on this screen.</p>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen flex items-center justify-center bg-navy-950 px-4">
      <div className="card p-8 w-full max-w-md text-center shadow-xl">
        <div className="w-12 h-12 rounded-2xl bg-red-50 flex items-center justify-center mx-auto mb-5">
          <svg aria-hidden="true" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="#DC2626" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
            <circle cx="12" cy="12" r="10" /><path d="M12 8v4m0 4h.01" />
          </svg>
        </div>
        <h1 className="text-lg font-bold text-gray-900 mb-2">Waiting for your exam…</h1>
        <p className="text-sm text-gray-600 leading-relaxed">This system has not received your exam assignment yet. This screen checks again automatically every 5 seconds — please do not close it.</p>
        <ol className="text-left text-sm text-gray-700 leading-relaxed mt-4 space-y-1.5 list-decimal list-inside">
          <li>Wait here — your teacher is setting up the lab systems.</li>
          <li>When your system is ready, your exam opens here automatically. You will check your name and roll number before starting.</li>
          <li>If this screen stays for more than a few minutes, raise your hand — your teacher can move you to a spare system.</li>
        </ol>
        {errorMsg && <p className="text-xs text-amber-900 bg-amber-50 rounded-lg px-3 py-2 mt-4" role="status" aria-live="polite">{errorMsg} Retrying automatically…</p>}
      </div>
    </div>
  );
}
