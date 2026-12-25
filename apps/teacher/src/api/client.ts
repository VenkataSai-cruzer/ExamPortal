import axios from 'axios';

// In dev, Vite proxies /api to the backend. In production (Electron / built app),
// the backend serves the frontend directly from the same origin, so relative paths work too.
const api = axios.create({ baseURL: '/api', timeout: 30000 });

export function getAdminToken() {
  return sessionStorage.getItem('cbt_admin_token');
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
        sessionStorage.removeItem('cbt_admin_token');
        localStorage.removeItem('cbt_admin_token');
        sessionStorage.removeItem('cbt_admin');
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
    const data = err.response?.data;
    if (data && typeof data === 'object' && !(data instanceof Blob) && data.error) return data.error;
    return err.message || 'Something went wrong. Please try again.';
  }
  if (err instanceof Error && err.message) return err.message;
  return 'Something went wrong. Please try again.';
}

function filenameFromContentDisposition(header: unknown, fallback: string): string {
  const value = typeof header === 'string' ? header : '';
  const utf8 = value.match(/filename\*=UTF-8''([^;]+)/i);
  if (utf8) {
    try { return decodeURIComponent(utf8[1].trim().replace(/^"|"$/g, '')); } catch { /* use fallback below */ }
  }
  const plain = value.match(/filename="?([^";]+)"?/i);
  return plain ? plain[1].trim() : fallback;
}

/**
 * Download a protected file (results PDF/Excel, reports) through the API
 * client so the Authorization: Bearer header is sent. Opening the export
 * URL with window.open cannot set that header — the backend correctly
 * replies "No token provided." — and putting the token in the query
 * string would leak it into browser history/logs, so never do that.
 */
export async function downloadAuthenticated(path: string, fallbackFilename: string): Promise<string> {
  let res;
  try {
    res = await api.get(path, { responseType: 'blob' });
  } catch (err) {
    // Error bodies arrive as a Blob too; surface the server's message
    // instead of a generic failure.
    if (axios.isAxiosError(err) && err.response?.data instanceof Blob) {
      try {
        const parsed = JSON.parse(await err.response.data.text());
        if (parsed?.error) throw new Error(parsed.error);
      } catch (parseErr) {
        if (parseErr instanceof Error && parseErr.message && !(parseErr instanceof SyntaxError)) throw parseErr;
      }
    }
    throw err;
  }
  const blob: Blob = res.data;
  if (blob.type.includes('application/json')) {
    try {
      const parsed = JSON.parse(await blob.text());
      if (parsed?.error) throw new Error(parsed.error);
    } catch (parseErr) {
      if (parseErr instanceof Error && !(parseErr instanceof SyntaxError)) throw parseErr;
    }
    throw new Error('Export failed. Please try again.');
  }
  const filename = filenameFromContentDisposition(
    res.headers?.['content-disposition'] ?? res.headers?.['Content-Disposition'],
    fallbackFilename,
  );
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  return filename;
}
