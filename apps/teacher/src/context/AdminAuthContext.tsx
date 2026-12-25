import { createContext, useContext, useState, ReactNode } from 'react';
import api from '../api/client';
import { Admin } from '../types';

interface AdminAuthContextType {
  admin: Admin | null;
  login: (username: string, password: string, totpCode?: string) => Promise<{ requiresTotp?: boolean }>;
  logout: () => void;
  updateAdmin: (patch: Partial<Admin>) => void;
}

const FacultyAuthContext = createContext<AdminAuthContextType | null>(null);

// Faculty token lives in sessionStorage, not localStorage: the Teacher
// portal is reachable from any lab PC, and a token left in localStorage
// on a shared student PC would stay usable by the next student for
// hours. Closing the tab/app now ends the faculty session on that PC.
export function AdminAuthProvider({ children }: { children: ReactNode }) {
  const [admin, setAdmin] = useState<Admin | null>(() => {
    const raw = sessionStorage.getItem('cbt_admin');
    return raw ? JSON.parse(raw) : null;
  });

  const login = async (username: string, password: string, totpCode?: string) => {
    const res = await api.post('/auth/admin/login', { username, password, totpCode });
    if (res.data.requiresTotp) return { requiresTotp: true };
    sessionStorage.setItem('cbt_admin_token', res.data.token);
    sessionStorage.setItem('cbt_admin', JSON.stringify({ ...res.data.admin, school_logo: null }));
    setAdmin(res.data.admin);
    return {};
  };

  const logout = () => {
    sessionStorage.removeItem('cbt_admin_token');
    localStorage.removeItem('cbt_admin_token'); // clear any pre-hardening copy
    sessionStorage.removeItem('cbt_admin');
    localStorage.removeItem('cbt_admin');
    setAdmin(null);
  };

  const updateAdmin = (patch: Partial<Admin>) => {
    setAdmin((prev) => {
      const next = prev ? { ...prev, ...patch } : prev;
      if (next) sessionStorage.setItem('cbt_admin', JSON.stringify({ ...next, school_logo: null }));
      return next;
    });
  };

  return (
    <FacultyAuthContext.Provider value={{ admin, login, logout, updateAdmin }}>
      {children}
    </FacultyAuthContext.Provider>
  );
}

export function useAdminAuth() {
  const ctx = useContext(FacultyAuthContext);
  if (!ctx) throw new Error('useAdminAuth must be used within AdminAuthProvider');
  return ctx;
}
