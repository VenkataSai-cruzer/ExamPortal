import api from './client';

/**
 * Single source of truth for every student-import API path.
 *
 * The axios client uses `baseURL: '/api'`, and the backend mounts the router at
 * `/api/admin/students/import`. Every call therefore starts with
 * `/admin/students/import`; the wizard must never build its own paths.
 */

export const STUDENT_IMPORT_BASE = '/admin/students/import';

const DOUBLED_ADMIN_PREFIX = '/admin/admin';

/**
 * Build an import path. Refuses the doubled `/admin/admin` prefix and any
 * suffix that tries to re-include the base path (a full URL passed by mistake).
 */
export function importPath(suffix = ''): string {
  const full = `${STUDENT_IMPORT_BASE}${suffix}`;
  if (full.includes(DOUBLED_ADMIN_PREFIX) || /^\/admin(\/|$)/.test(suffix)) {
    throw new Error(`Refusing to call an invalid student import path: ${full}`);
  }
  return full;
}

export function previewPath(previewId: number | string, suffix = ''): string {
  return importPath(`/preview/${previewId}${suffix}`);
}

export interface ImportModeBody {
  confirm: true;
  mode: string;
  idempotency_key: string;
}

export const studentImportApi = {
  createPreview: (body: { filename: string; source_format: string }) =>
    api.post(importPath('/preview'), body),
  getPreview: (previewId: number) => api.get(previewPath(previewId)),
  getSummary: (previewId: number, mode?: string) =>
    api.get(importPath(`/preview/${previewId}/summary`), { params: mode ? { mode } : undefined }),
  getSource: (previewId: number) => api.get(previewPath(previewId, '/source')),
  uploadSource: (previewId: number, form: FormData) =>
    api.post(previewPath(previewId, '/source'), form, {
      headers: { 'Content-Type': 'multipart/form-data' },
    }),
  updateMapping: (previewId: number, payload: unknown) =>
    api.put(previewPath(previewId, '/mapping'), payload),
  validate: (previewId: number) => api.post(previewPath(previewId, '/validate'), {}),
  getRows: (previewId: number, status?: string) =>
    api.get(previewPath(previewId, '/rows'), {
      params: status ? { status, page_size: 200 } : { page_size: 200 },
    }),
  correctRow: (previewId: number, rowNumber: number, values: Record<string, unknown>) =>
    api.put(previewPath(previewId, `/rows/${rowNumber}`), { values }),
  rowAction: (previewId: number, rowNumber: number, action: 'exclude' | 'include') =>
    api.post(importPath(`/preview/${previewId}/rows/${rowNumber}/${action}`), {}),
  setMode: (previewId: number, mode: string) =>
    api.put(previewPath(previewId, '/mode'), { mode }),
  confirm: (previewId: number, body: ImportModeBody) =>
    api.post(previewPath(previewId, '/confirm'), body),
  cancel: (previewId: number) => api.post(previewPath(previewId, '/cancel'), {}),
  getResult: (previewId: number) => api.get(previewPath(previewId, '/result')),
};

export default studentImportApi;
