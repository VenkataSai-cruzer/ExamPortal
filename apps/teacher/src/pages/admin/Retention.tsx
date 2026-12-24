import { useEffect, useState } from 'react';
import api, { apiErrorMessage } from '../../api/client';
import { SkeletonRows } from '../../components/ui';
import { useToast } from '../../context/ToastContext';

interface Policy { id: number; entity: string; retention_days: number; enabled: number; updated_at: string; }

export default function Retention() {
  const { showToast } = useToast();
  const [policies, setPolicies] = useState<Policy[]>([]);
  const [preview, setPreview] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [editing, setEditing] = useState<Record<string, number>>({});
  const [planEntity, setPlanEntity] = useState('exam_attempts');
  const [plan, setPlan] = useState<any>(null);
  const [confirmText, setConfirmText] = useState('');

  const load = () => {
    setLoading(true);
    Promise.all([api.get('/admin/retention/policies'), api.get('/admin/retention/preview')])
      .then(([p, pv]) => { setPolicies(p.data.policies); setPreview(pv.data); })
      .catch((err) => showToast(apiErrorMessage(err), 'error'))
      .finally(() => setLoading(false));
  };

  useEffect(load, []);

  const savePolicy = async (entity: string) => {
    try {
      await api.put(`/admin/retention/policies/${entity}`, { retention_days: editing[entity] });
      showToast('Policy updated.');
      load();
    } catch (err) { showToast(apiErrorMessage(err), 'error'); }
  };

  const runPlan = async () => {
    if (confirmText !== 'CONFIRM') { showToast('Type CONFIRM to proceed.', 'error'); return; }
    try {
      const res = await api.post('/admin/retention/plan', { entity: planEntity, confirm: true });
      setPlan(res.data);
    } catch (err) { showToast(apiErrorMessage(err), 'error'); }
  };

  return (
    <div className="page-section">
      <div className="page-header">
        <h1 className="page-title">Data Retention</h1>
        <p className="page-subtitle">Configure retention policies, preview affected records, and run dry-run purge plans. No permanent deletion is performed.</p>
      </div>

      {loading ? <SkeletonRows rows={5} /> : (
        <>
          <div className="card p-2">
            <h2 className="font-semibold text-gray-900 px-2 pt-2 pb-2">Retention Policies</h2>
            <div className="border-t border-gray-100">
              {policies.map((p) => (
                <div key={p.entity} className="flex items-center gap-3 flex-wrap px-2 py-3 border-b border-gray-100 last:border-0">
                  <div className="w-40 text-sm font-medium text-gray-700">{p.entity}</div>
                  <input
                    type="number"
                    className="input input-sm w-24"
                    value={editing[p.entity] ?? p.retention_days}
                    onChange={(e) => setEditing({ ...editing, [p.entity]: Number(e.target.value) })}
                  />
                  <span className="text-xs text-gray-500">days</span>
                  <button className="btn-secondary btn-sm" onClick={() => savePolicy(p.entity)}>Save</button>
                  <span className="text-xs text-gray-500">enabled: {p.enabled ? 'yes' : 'no'}</span>
                </div>
              ))}
            </div>
          </div>

          {preview && (
            <div className="card p-2">
              <h2 className="font-semibold text-gray-900 px-2 pt-2 pb-2">Preview</h2>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 px-2 pb-2">
                {Object.entries(preview.counts).map(([k, v]) => (
                  <div key={k} className="field">
                    <div className="text-gray-500 text-xs">{k}</div>
                    <div className="font-bold text-gray-800 tabular-nums">{String(v)}</div>
                  </div>
                ))}
              </div>
              <div className="px-2 pt-2 pb-2 border-t border-gray-100 text-xs text-gray-500">
                Active exams in progress: {preview.activeExams}. Eligible attempts: {preview.eligible.exam_attempts}.
              </div>
            </div>
          )}

          <div className="card p-2">
            <h2 className="font-semibold text-gray-900 px-2 pt-2 pb-2">Dry-Run Purge Plan</h2>
            <div className="border-t border-gray-100 px-2 pt-3 pb-2 space-y-3">
              <div className="flex items-center gap-3 flex-wrap">
                <select className="input input-sm max-w-xs" value={planEntity} onChange={(e) => setPlanEntity(e.target.value)}>
                  {policies.map((p) => <option key={p.entity} value={p.entity}>{p.entity}</option>)}
                </select>
                <input className="input input-sm max-w-xs" placeholder="Type CONFIRM" value={confirmText} onChange={(e) => setConfirmText(e.target.value)} />
                <button className="btn-secondary btn-sm" onClick={runPlan}>Generate Plan</button>
              </div>
              {plan && (
                <div className="text-sm space-y-1">
                  <div>Entity: {plan.entity}</div>
                  <div>Retention days: {plan.retention_days}</div>
                  <div>Cutoff: {plan.cutoff}</div>
                  <div>Candidate count: {plan.candidate_count}</div>
                  <div className="text-xs text-gray-500 pt-1">{plan.note}</div>
                </div>
              )}
            </div>
          </div>
        </>
      )}
    </div>
  );
}
