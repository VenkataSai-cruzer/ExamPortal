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
  return <Outlet />;
}
