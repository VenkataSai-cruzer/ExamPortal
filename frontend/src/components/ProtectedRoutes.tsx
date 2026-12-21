import { Navigate, Outlet } from 'react-router-dom';
import { getAdminToken, getStudentToken } from '../api/client';

export function RequireAdmin() {
  const token = getAdminToken();
  if (!token) return <Navigate to="/admin/login" replace />;
  return <Outlet />;
}

export function RequireStudent() {
  const token = getStudentToken();
  if (!token) return <Navigate to="/student/login" replace />;
  const needsReset = localStorage.getItem('cbt_student_password_reset') === '1';
  if (needsReset) return <Navigate to="/student/change-password" replace />;
  return <Outlet />;
}
