import { BrowserRouter, HashRouter, Routes, Route, Navigate } from 'react-router-dom';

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
import Students from './pages/admin/Students';
import StudentImport from './pages/admin/StudentImport';
import Questions from './pages/admin/Questions';
import Exams from './pages/admin/Exams';
import Results from './pages/admin/Results';
import Retention from './pages/admin/Retention';
import Certificates from './pages/admin/Certificates';
import Reports from './pages/admin/Reports';
import Settings from './pages/admin/Settings';
import CCTV from './pages/admin/CCTV';
import Kiosks from './pages/admin/Kiosks';
import Seating from './pages/admin/Seating';
import SystemUpdates from './pages/admin/SystemUpdates';
import LiveMonitoring from './pages/admin/LiveMonitoring';

import StudentDashboard from './pages/student/StudentDashboard';
import ExamTaking from './pages/student/ExamTaking';
import ResultReview from './pages/student/ResultReview';
import ChangePassword from './pages/student/ChangePassword';

export default function App() {
  return (
    <ErrorBoundary>
    <ToastProvider>
      <AdminAuthProvider>
        <StudentAuthProvider>
          <Router>
            <Routes>
              {STUDENT_ONLY ? (
                <>
                  <Route path="/" element={<Navigate to="/student/login" replace />} />
                  <Route path="/student/login" element={<StudentLogin />} />
                  <Route path="/student/change-password" element={<ChangePassword />} />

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
                      <Route path="system-updates" element={<SystemUpdates />} />
                    </Route>
                  </Route>

                  <Route path="*" element={<NotFound />} />
                </>
              )}
            </Routes>
          </Router>
        </StudentAuthProvider>
      </AdminAuthProvider>
    </ToastProvider>
    </ErrorBoundary>
  );
}
