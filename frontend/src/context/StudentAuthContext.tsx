import { createContext, useContext, useState, ReactNode } from 'react';
import api from '../api/client';
import { Student } from '../types';

interface StudentAuthContextType {
  student: Student | null;
  passwordReset: boolean;
  login: (admissionNumber: string, password: string, assignmentToken?: string) => Promise<void>;
  changePassword: (currentPassword: string, newPassword: string) => Promise<void>;
  logout: () => void;
}

const StudentAuthContext = createContext<StudentAuthContextType | null>(null);

export function StudentAuthProvider({ children }: { children: ReactNode }) {
  const [student, setStudent] = useState<Student | null>(() => {
    const raw = localStorage.getItem('cbt_student');
    return raw ? JSON.parse(raw) : null;
  });
  const [passwordReset, setPasswordReset] = useState<boolean>(() => {
    return localStorage.getItem('cbt_student_password_reset') === '1';
  });

  const login = async (admissionNumber: string, password: string, assignmentToken?: string) => {
    const res = await api.post('/auth/student/login', { admissionNumber, password, assignmentToken });
    localStorage.setItem('cbt_student_token', res.data.token);
    localStorage.setItem('cbt_student', JSON.stringify(res.data.student));
    localStorage.removeItem('cbt_assignment_token');
    setStudent(res.data.student);
    const needsReset = !!res.data.password_reset;
    setPasswordReset(needsReset);
    if (needsReset) {
      localStorage.setItem('cbt_student_password_reset', '1');
    } else {
      localStorage.removeItem('cbt_student_password_reset');
    }
  };

  const changePassword = async (currentPassword: string, newPassword: string) => {
    const res = await api.post('/auth/student/change-password', { currentPassword, newPassword });
    if (res.data.token) {
      localStorage.setItem('cbt_student_token', res.data.token);
    }
    setPasswordReset(false);
    localStorage.removeItem('cbt_student_password_reset');
  };

  const logout = () => {
    api.post('/auth/student/logout').catch(() => {});
    localStorage.removeItem('cbt_student_token');
    localStorage.removeItem('cbt_student');
    localStorage.removeItem('cbt_student_password_reset');
    setStudent(null);
    setPasswordReset(false);
  };

  return (
    <StudentAuthContext.Provider value={{ student, passwordReset, login, changePassword, logout }}>
      {children}
    </StudentAuthContext.Provider>
  );
}

export function useStudentAuth() {
  const ctx = useContext(StudentAuthContext);
  if (!ctx) throw new Error('useStudentAuth must be used within StudentAuthProvider');
  return ctx;
}
