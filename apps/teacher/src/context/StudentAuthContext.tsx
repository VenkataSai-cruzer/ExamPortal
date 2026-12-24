import { createContext, useContext, useState, ReactNode } from 'react';
import api from '../api/client';
import { Student } from '../types';

interface StudentAuthContextType {
  student: Student | null;
  loginWithToken: (assignmentToken: string) => Promise<void>;
  logout: () => void;
}

const StudentAuthContext = createContext<StudentAuthContextType | null>(null);

export function StudentAuthProvider({ children }: { children: ReactNode }) {
  const [student, setStudent] = useState<Student | null>(() => {
    const raw = localStorage.getItem('cbt_student');
    return raw ? JSON.parse(raw) : null;
  });

  // Kiosk login: send only the assignment token, no password.
  const loginWithToken = async (assignmentToken: string) => {
    const res = await api.post('/auth/student/login', { assignmentToken });
    localStorage.setItem('cbt_student_token', res.data.token);
    localStorage.setItem('cbt_student', JSON.stringify(res.data.student));
    localStorage.setItem('cbt_assignment_token', assignmentToken);
    localStorage.removeItem('cbt_student_password_reset');
    setStudent(res.data.student);
  };

  const logout = () => {
    api.post('/auth/student/logout').catch(() => {});
    localStorage.removeItem('cbt_student_token');
    localStorage.removeItem('cbt_student');
    localStorage.removeItem('cbt_student_password_reset');
    localStorage.removeItem('cbt_assignment_token');
    setStudent(null);
  };

  return (
    <StudentAuthContext.Provider value={{ student, loginWithToken, logout }}>
      {children}
    </StudentAuthContext.Provider>
  );
}

export function useStudentAuth() {
  const ctx = useContext(StudentAuthContext);
  if (!ctx) throw new Error('useStudentAuth must be used within StudentAuthProvider');
  return ctx;
}
