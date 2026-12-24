import axios from 'axios';

// In dev, Vite proxies /api to the backend. In production (Electron / built app),
// the backend serves the frontend directly from the same origin, so relative paths work too.
const api = axios.create({ baseURL: '/api', timeout: 30000 });

export function getAdminToken() {
  return localStorage.getItem('cbt_admin_token');
}
export function getStudentToken() {
  return localStorage.getItem('cbt_student_token');
}

api.interceptors.request.use((config) => {
  const url = config.url || '';
  const isStudentRoute =
    url.includes('/exam-session') ||
    url.includes('/auth/student');
  const token = isStudentRoute ? getStudentToken() : getAdminToken();
  if (token) {
    config.headers = config.headers || {};
    config.headers.Authorization = `Bearer ${token}`;
  }
  return config;
});

api.interceptors.response.use(
  (res) => res,
  (err) => {
    if (err.response?.status === 401) {
      const url: string = err.config?.url || '';
      if (url.includes('/exam-session') || url.includes('/auth/student')) {
        localStorage.removeItem('cbt_student_token');
        localStorage.removeItem('cbt_student');
        // Student routes only exist in the Electron-only student app (/student-app).
        // The browser build must not redirect to a browser-based student portal.
        if (location.pathname.startsWith('/student-app')) {
          if (!location.hash.startsWith('#/student/login')) {
            location.href = '/student-app/#/student/login';
          }
        }
      } else if (url.includes('/admin') || url.includes('/students') || url.includes('/questions') || url.includes('/exams') || url.includes('/results') || url.includes('/reports') || url.includes('/meta') || url.includes('/import') || url.includes('/lab')) {
        localStorage.removeItem('cbt_admin_token');
        localStorage.removeItem('cbt_admin');
        if (!location.pathname.startsWith('/admin/login')) {
          location.href = '/admin/login';
        }
      }
    }
    return Promise.reject(err);
  }
);

export default api;

export function apiErrorMessage(err: unknown): string {
  if (axios.isAxiosError(err)) {
    return err.response?.data?.error || err.message || 'Something went wrong. Please try again.';
  }
  return 'Something went wrong. Please try again.';
}
