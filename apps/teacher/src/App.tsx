import { BrowserRouter, HashRouter, Routes, Route, Navigate, useLocation } from 'react-router-dom';
import { Suspense, lazy, useEffect } from 'react';

const STUDENT_ONLY = import.meta.env.VITE_STUDENT_ONLY === 'true';
const Router = STUDENT_ONLY ? HashRouter : BrowserRouter;
import { AdminAuthProvider } from './context/AdminAuthContext';
import { StudentAuthProvider } from './context/StudentAuthContext';
import { ToastProvider } from './context/ToastContext';
import { RequireAdmin, RequireStudent } from './components/ProtectedRoutes';
import AdminLayout from './components/AdminLayout';
import ErrorBoundary from './components/ErrorBoundary';
import NotFound from './pages/NotFound';

import RoleSelect from './pages/RoleSelect';
import AdminLogin from './pages/AdminLogin';
import StudentLogin from './pages/StudentLogin';

import Dashboard from './pages/admin/Dashboard';
const Students = lazy(() => STUDENT_ONLY ? Promise.resolve({ default: () => null } as any) : import('./pages/admin/Students'));
const StudentImport = lazy(() => STUDENT_ONLY ? Promise.resolve({ default: () => null } as any) : import('./pages/admin/StudentImport'));
const Questions = lazy(() => STUDENT_ONLY ? Promise.resolve({ default: () => null } as any) : import('./pages/admin/Questions'));
const Exams = lazy(() => STUDENT_ONLY ? Promise.resolve({ default: () => null } as any) : import('./pages/admin/Exams'));
const Results = lazy(() => STUDENT_ONLY ? Promise.resolve({ default: () => null } as any) : import('./pages/admin/Results'));
const Retention = lazy(() => STUDENT_ONLY ? Promise.resolve({ default: () => null } as any) : import('./pages/admin/Retention'));
const Certificates = lazy(() => STUDENT_ONLY ? Promise.resolve({ default: () => null } as any) : import('./pages/admin/Certificates'));
const Reports = lazy(() => STUDENT_ONLY ? Promise.resolve({ default: () => null } as any) : import('./pages/admin/Reports'));
const Settings = lazy(() => STUDENT_ONLY ? Promise.resolve({ default: () => null } as any) : import('./pages/admin/Settings'));
const CCTV = lazy(() => STUDENT_ONLY ? Promise.resolve({ default: () => null } as any) : import('./pages/admin/CCTV'));
const Kiosks = lazy(() => STUDENT_ONLY ? Promise.resolve({ default: () => null } as any) : import('./pages/admin/Kiosks'));
const Seating = lazy(() => STUDENT_ONLY ? Promise.resolve({ default: () => null } as any) : import('./pages/admin/Seating'));
const SystemUpdates = lazy(() => STUDENT_ONLY ? Promise.resolve({ default: () => null } as any) : import('./pages/admin/SystemUpdates'));
const LiveMonitoring = lazy(() => STUDENT_ONLY ? Promise.resolve({ default: () => null } as any) : import('./pages/admin/LiveMonitoring'));
const Sync = lazy(() => STUDENT_ONLY ? Promise.resolve({ default: () => null } as any) : import('./pages/admin/Sync'));
const LabCompanion = lazy(() => STUDENT_ONLY ? Promise.resolve({ default: () => null } as any) : import('./pages/admin/LabCompanion'));

const StudentDashboard = lazy(() => import('./pages/student/StudentDashboard'));
const ExamTaking = lazy(() => import('./pages/student/ExamTaking'));
const ResultReview = lazy(() => import('./pages/student/ResultReview'));

// Titles are derived from the path so the student bundle never ships
// admin section names.
function titleForPath(pathname: string): string {
  if (pathname === '/') return 'Proctify';
  if (pathname.startsWith('/student/exam')) return 'Exam in Progress · Proctify';
  if (pathname === '/student/login') return 'Student Sign In · Proctify';
  if (pathname === '/student/dashboard') return 'My Exams · Proctify';
  if (pathname === '/admin/login') return 'Faculty Sign In · Proctify';
  const segment = pathname.split('/').filter(Boolean).pop() || '';
  const label = segment.replace(/-/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
  return label ? `${label} · Proctify` : 'Proctify';
}

function DocumentTitle() {
  const { pathname } = useLocation();
  useEffect(() => {
    document.title = titleForPath(pathname);
  }, [pathname]);
  return null;
}

export default function App() {
  return (
    <ErrorBoundary>
    <ToastProvider>
      <AdminAuthProvider>
        <StudentAuthProvider>
          <Router>
            <DocumentTitle />
            <Suspense fallback={<div className="min-h-screen grid place-items-center text-sm text-gray-500">Loading…</div>}>
            <Routes>
              {STUDENT_ONLY ? (
                <>
                  <Route path="/" element={<Navigate to="/student/login" replace />} />
                  <Route path="/student/login" element={<StudentLogin />} />

                  <Route element={<RequireStudent />}>
                    <Route path="/student/dashboard" element={<StudentDashboard />} />
                    <Route path="/student/exam/:examId" element={<ExamTaking />} />
                    <Route path="/student/review/:attemptId" element={<ResultReview />} />
                  </Route>
                  <Route path="*" element={<Navigate to="/student/login" replace />} />
                </>
              ) : (
                <>
                  <Route path="/" element={<RoleSelect />} />
                  <Route path="/admin/login" element={<AdminLogin />} />

                  <Route element={<RequireAdmin />}>
                    <Route path="/admin" element={<AdminLayout />}>
                      <Route index element={<Navigate to="dashboard" replace />} />
                      <Route path="dashboard" element={<Dashboard />} />
                      <Route path="students" element={<Students />} />
                      <Route path="students/import" element={<StudentImport />} />
                      <Route path="questions" element={<Questions />} />
                      <Route path="exams" element={<Exams />} />
                      <Route path="live" element={<LiveMonitoring />} />
                      <Route path="results" element={<Results />} />
                      <Route path="retention" element={<Retention />} />
                      <Route path="certificates" element={<Certificates />} />
                      <Route path="reports" element={<Reports />} />
                      <Route path="settings" element={<Settings />} />
                      <Route path="cctv" element={<CCTV />} />
                      <Route path="kiosks" element={<Kiosks />} />
                      <Route path="seating" element={<Seating />} />
                      <Route path="sync" element={<Sync />} />
                      <Route path="lab-companion" element={<LabCompanion />} />
                      <Route path="system-updates" element={<SystemUpdates />} />
                    </Route>
                  </Route>

                  <Route path="*" element={<NotFound />} />
                </>
              )}
            </Routes>
            </Suspense>
          </Router>
        </StudentAuthProvider>
      </AdminAuthProvider>
    </ToastProvider>
    </ErrorBoundary>
  );
}
