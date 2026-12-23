import { useEffect, useState } from 'react';
import api, { apiErrorMessage } from '../../api/client';
import { Exam } from '../../types';
import { useToast } from '../../context/ToastContext';
import ConfirmDialog from '../../components/ConfirmDialog';
import CertificateTemplates from '../../components/CertificateTemplates';

interface CertRow {
  id: number;
  certificate_number: string;
  status: string;
  student_id: number;
  admission_number: string;
  surname: string;
  first_name: string;
  other_name: string | null;
  exam_title: string;
  scheduled_date: string;
  score: number;
  total_questions: number;
  percentage: number;
  passed: number;
  issued_at: string;
  qr_payload: string | null;
  revoked_at: string | null;
  revoke_reason: string | null;
}

export default function Certificates() {
  const { showToast } = useToast();
  const [exams, setExams] = useState<Exam[]>([]);
  const [examId, setExamId] = useState('');
  const [certs, setCerts] = useState<CertRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [generating, setGenerating] = useState(false);
  const [regenerate, setRegenerate] = useState(false);
  const [revokeTarget, setRevokeTarget] = useState<CertRow | null>(null);
  const [revokeReason, setRevokeReason] = useState('');

  useEffect(() => {
    api.get('/exams').then((res) => {
      setExams(res.data.exams);
      if (res.data.exams.length > 0) setExamId(String(res.data.exams[0].id));
    });
  }, []);

  const loadCerts = () => {
    if (!examId) return;
    setLoading(true);
    api
      .get('/certificates', { params: { examId } })
      .then((res) => setCerts(res.data.certificates))
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    loadCerts();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [examId]);

  const handleGenerate = async () => {
    if (!examId) return;
    setGenerating(true);
    try {
      const res = await api.post('/certificates/generate', { examId: Number(examId), regenerate });
      const g = res.data.generated?.length || 0;
      const s = res.data.skipped?.length || 0;
      const f = res.data.failed?.length || 0;
      showToast(`Generated ${g}, skipped ${s}, failed ${f}.`);
      loadCerts();
    } catch (err) {
      showToast(apiErrorMessage(err), 'error');
    } finally {
      setGenerating(false);
    }
  };

  const downloadOne = async (cert: CertRow) => {
    try {
      const res = await api.get(`/certificates/${cert.id}/download`, { responseType: 'blob' });
      const url = URL.createObjectURL(res.data);
      const a = document.createElement('a');
      a.href = url;
      a.download = `certificate_${cert.certificate_number}.pdf`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      showToast(apiErrorMessage(err), 'error');
    }
  };

  const downloadAll = async () => {
    if (!examId) return;
    try {
      const res = await api.get(`/certificates/exam/${examId}/download-all`, { responseType: 'blob' });
      const url = URL.createObjectURL(res.data);
      const a = document.createElement('a');
      a.href = url;
      a.download = `certificates_exam_${examId}.zip`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      showToast(apiErrorMessage(err), 'error');
    }
  };

  const handleRevoke = async () => {
    if (!revokeTarget) return;
    try {
      await api.post(`/certificates/${revokeTarget.id}/revoke`, { reason: revokeReason || 'Revoked by staff' });
      showToast('Certificate revoked.');
      setRevokeTarget(null);
      setRevokeReason('');
      loadCerts();
    } catch (err) {
      showToast(apiErrorMessage(err), 'error');
    }
  };

  const handleReissue = async (cert: CertRow) => {
    try {
      await api.post(`/certificates/${cert.id}/reissue`, {});
      showToast('Certificate reissued.');
      loadCerts();
    } catch (err) {
      showToast(apiErrorMessage(err), 'error');
    }
  };

  return (
    <div className="page-section">
      <div className="page-header flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="page-title">Certificates</h1>
          <p className="page-subtitle">Certificates are generated automatically when an exam ends (passed students). Download, verify by QR, revoke, or reissue here.</p>
        </div>
        <div className="flex gap-2 items-center">
          <select className="input max-w-xs" value={examId} onChange={(e) => setExamId(e.target.value)}>
            {exams.map((e) => (<option key={e.id} value={e.id}>{e.title}</option>))}
          </select>
        </div>
      </div>

      <div className="card p-3 flex flex-wrap items-center gap-3">
        <label className="flex items-center gap-2 text-sm text-gray-700">
          <input type="checkbox" checked={regenerate} onChange={(e) => setRegenerate(e.target.checked)} className="rounded border-gray-300" />
          Regenerate existing
        </label>
        <button className="btn-secondary btn-sm" onClick={handleGenerate} disabled={generating || !examId}>
          {generating ? 'Generating…' : regenerate ? 'Regenerate Certificates' : 'Generate Missing'}
        </button>
        <button className="btn-secondary btn-sm" onClick={downloadAll} disabled={!examId || certs.filter((c) => c.status === 'issued').length === 0}>
          Download All (ZIP)
        </button>
      </div>

      <div className="table-container">
        <table className="table">
          <thead>
            <tr>
              <th>Cert No.</th>
              <th>Student</th>
              <th>Score</th>
              <th>%</th>
              <th>Status</th>
              <th>Issued</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
              {loading ? (
                <tr><td colSpan={7} className="py-10 text-center text-gray-400">Loading…</td></tr>
              ) : certs.length === 0 ? (
                <tr><td colSpan={7} className="py-10 text-center text-gray-400">No certificates for this exam yet. They are generated automatically on End Exam for passed students (practice exams excluded).</td></tr>
              ) : (
                certs.map((c) => (
                  <tr key={c.id}>
                    <td className="font-mono text-xs">{c.certificate_number}</td>
                    <td className="text-gray-800">{c.surname} {c.first_name} ({c.admission_number})</td>
                    <td className="text-gray-700">{c.score}/{c.total_questions}</td>
                    <td className="font-medium text-gray-800">{c.percentage}%</td>
                    <td>
                      <span className={c.status === 'issued' ? 'badge-success' : 'badge-danger'}>
                        {c.status.toUpperCase()}
                      </span>
                    </td>
                    <td className="text-gray-400 text-xs">{c.issued_at}</td>
                    <td className="text-right">
                      <div className="flex justify-end gap-1">
                        {c.status === 'issued' && (
                          <button className="btn-ghost btn-sm" onClick={() => downloadOne(c)}>Download</button>
                        )}
                        {c.status === 'issued' && c.qr_payload && (
                          <button className="btn-ghost btn-sm" onClick={() => window.open(c.qr_payload as string, '_blank')}>Verify</button>
                        )}
                        <button className="btn-ghost btn-sm" onClick={() => handleReissue(c)}>Reissue</button>
                        {c.status === 'issued' && (
                          <button className="btn-ghost btn-sm text-red-700" onClick={() => setRevokeTarget(c)}>Revoke</button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))
              )}
          </tbody>
        </table>
      </div>

      <CertificateTemplates />

      <ConfirmDialog
        open={!!revokeTarget}
        title="Revoke Certificate"
        message={`Revoke certificate ${revokeTarget?.certificate_number}?`}
        confirmLabel="Revoke"
        onConfirm={handleRevoke}
        onCancel={() => { setRevokeTarget(null); setRevokeReason(''); }}
      />
      {revokeTarget && (
        <div className="card p-3 max-w-md">
          <label className="label">Revocation reason</label>
          <input className="input" value={revokeReason} onChange={(e) => setRevokeReason(e.target.value)} placeholder="Revoked by staff" />
        </div>
      )}
    </div>
  );
}