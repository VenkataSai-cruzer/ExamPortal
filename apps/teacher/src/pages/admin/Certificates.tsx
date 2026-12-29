import { useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import api, { apiErrorMessage } from '../../api/client';
import { Exam } from '../../types';
import { useToast } from '../../context/ToastContext';
import ConfirmDialog from '../../components/ConfirmDialog';
import Modal from '../../components/Modal';
import CertificateTemplates from '../../components/CertificateTemplates';
import { formatDbDateTime } from '../../utils/dateTime';
import { defaultCertificatesExamId, displayExamTitle, examStageLabel, sortExamsByRecency } from '../../utils/examSelection';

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
  const [searchParams, setSearchParams] = useSearchParams();
  const certsSeq = useRef(0);
  const [exams, setExams] = useState<Exam[]>([]);
  // Honour an explicit deep link (?examId=, legacy ?exam_id=) once it
  // is validated against the exam list below; an unknown id falls
  // back to the eligible default instead of pinning a stale exam.
  const deepLinkId = useRef(searchParams.get('examId') || searchParams.get('exam_id') || '');
  const [examId, setExamId] = useState('');
  const manuallySelected = useRef(false);
  const [certs, setCerts] = useState<CertRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [generating, setGenerating] = useState(false);
  const [regenerate, setRegenerate] = useState(false);
  const [revokeTarget, setRevokeTarget] = useState<CertRow | null>(null);
  const [revokeReason, setRevokeReason] = useState('');
  const [loadError, setLoadError] = useState('');
  const [examsLoading, setExamsLoading] = useState(true);
  const [busyAction, setBusyAction] = useState('');
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [regenerateOpen, setRegenerateOpen] = useState(false);
  const [reissueTarget, setReissueTarget] = useState<CertRow | null>(null);

  const loadExams = (keepSelection = false) => api.get('/exams').then((res) => {
      const list: Exam[] = sortExamsByRecency(res.data.exams || []);
      setExams(list);
      // Valid deep-link wins; otherwise latest ended exam with
      // certificate-eligible submissions — not API list order.
      const fallback = defaultCertificatesExamId(list);
      if (!keepSelection && !manuallySelected.current) {
        setExamId(list.some((e) => String(e.id) === deepLinkId.current) ? deepLinkId.current : fallback);
      }
      if (list.length === 0) setLoading(false);
    }).catch((err) => { setLoadError(apiErrorMessage(err)); setLoading(false); })
      .finally(() => setExamsLoading(false));

  useEffect(() => { loadExams(); // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const loadCerts = () => {
    if (!examId) return;
    const seq = ++certsSeq.current;
    setLoading(true);
    api
      .get('/certificates', { params: { examId } })
      .then((res) => { if (seq === certsSeq.current) { setCerts(res.data.certificates); setLoadError(''); } })
      .catch((err) => { if (seq === certsSeq.current) setLoadError(apiErrorMessage(err)); })
      .finally(() => { if (seq === certsSeq.current) setLoading(false); });
  };

  useEffect(() => {
    // Wait for the exam list so an invalid deep-link never flashes an
    // error/empty table; clear the previous exam's certs immediately.
    if (!examId || examsLoading || !exams.some((e) => String(e.id) === examId)) return;
    if (manuallySelected.current || deepLinkId.current) setSearchParams({ examId }, { replace: true });
    setCerts([]);
    loadCerts();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [examId, examsLoading]);

  const handleGenerate = async () => {
    if (!examId) return;
    setGenerating(true);
    try {
      const res = await api.post('/certificates/generate', { examId: Number(examId), regenerate });
      const g = res.data.generated?.length || 0;
      const s = res.data.skipped?.length || 0;
      const f = res.data.failed?.length || 0;
      showToast(`Generated ${g}, skipped ${s}, failed ${f}.`, f > 0 ? 'error' : 'success');
      loadCerts(); loadExams(true);
    } catch (err) {
      showToast(apiErrorMessage(err), 'error');
    } finally {
      setGenerating(false);
    }
  };

  const downloadOne = async (cert: CertRow) => {
    if (busyAction) return;
    setBusyAction(`download-${cert.id}`);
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
    } finally { setBusyAction(''); }
  };

  const downloadAll = async () => {
    if (!examId || busyAction) return;
    setBusyAction('download-all');
    try {
      const res = await api.get(`/certificates/exam/${examId}/download-all`, { responseType: 'blob' });
      const url = URL.createObjectURL(res.data);
      const a = document.createElement('a');
      a.href = url;
      a.download = `certificates_exam_${examId}.zip`;
      a.click();
      URL.revokeObjectURL(url);
      showToast('Certificates ZIP downloaded.');
    } catch (err) {
      showToast(apiErrorMessage(err), 'error');
    } finally { setBusyAction(''); }
  };

  const handleRevoke = async () => {
    if (!revokeTarget || busyAction) return;
    setBusyAction('revoke');
    try {
      await api.post(`/certificates/${revokeTarget.id}/revoke`, { reason: revokeReason.trim() || 'Revoked by staff' });
      showToast('Certificate revoked.');
      setRevokeTarget(null);
      setRevokeReason('');
      loadCerts();
    } catch (err) {
      showToast(apiErrorMessage(err), 'error');
    } finally { setBusyAction(''); }
  };

  const handleReissue = async (cert: CertRow) => {
    if (busyAction) return;
    setBusyAction('reissue');
    try {
      await api.post(`/certificates/${cert.id}/reissue`, {});
      showToast('Certificate reissued.');
      setReissueTarget(null);
      loadCerts();
    } catch (err) {
      showToast(apiErrorMessage(err), 'error');
    } finally { setBusyAction(''); }
  };

  const visibleCerts = certs.filter((c) =>
    (!statusFilter || c.status === statusFilter) &&
    (!search.trim() || `${c.certificate_number} ${c.surname} ${c.first_name} ${c.admission_number}`.toLowerCase().includes(search.trim().toLowerCase())));

  const selectedExam = exams.find((e) => String(e.id) === examId);
  const eligible = selectedExam?.certificate_eligible_count ?? 0;
  const missing = selectedExam?.certificate_missing_count ?? 0;
  const pendingMarking = selectedExam?.certificate_pending_marking_count ?? 0;
  const generateReason = !selectedExam ? 'Select an exam first.'
    : selectedExam.flow_state !== 'ended' ? 'End the exam first — certificates generate for passed students when it ends.'
    : selectedExam.is_practice ? 'Practice exams do not get certificates.'
    : (selectedExam.submitted_attempt_count ?? 0) === 0 ? 'No submitted attempts yet — no student is eligible for a certificate.'
    : eligible === 0 ? (pendingMarking > 0
      ? 'Manual marking is pending — mark descriptive answers in Results first.'
      : 'No passed students yet — no student is eligible for a certificate.')
    : !regenerate && missing === 0 ? 'All eligible students already have certificates. Tick “Regenerate existing” only if they must be reissued.'
    : '';

  return (
    <div className="page-section">
      <div className="page-header flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="page-title">Certificates</h1>
          <p className="page-subtitle">Certificates are generated automatically when an exam ends (passed students). Download, verify by QR, revoke, or reissue here.</p>
        </div>
        <div className="flex gap-2 items-center">
          <select className="input max-w-xs" aria-label="Select exam" value={examId} onChange={(e) => { manuallySelected.current = true; setExamId(e.target.value); }}>
            {exams.length === 0 && <option value="">{examsLoading ? 'Loading exams…' : 'No exams yet'}</option>}
            {exams.map((e) => (<option key={e.id} value={e.id}>{displayExamTitle(e)} — {examStageLabel(e)}</option>))}
          </select>
        </div>
      </div>

      <div className="card p-3 flex flex-wrap items-center gap-3">
        <label className="flex items-center gap-2 text-sm text-gray-700">
          <input type="checkbox" checked={regenerate} onChange={(e) => setRegenerate(e.target.checked)} className="rounded border-gray-300" />
          Regenerate existing
        </label>
        <button className="btn-primary btn-sm" onClick={() => (regenerate ? setRegenerateOpen(true) : handleGenerate())} disabled={generating || !examId || loading || examsLoading || !!generateReason} title={generateReason || undefined} aria-describedby={generateReason ? 'cert-generate-reason' : undefined}>
          {generating ? 'Generating…' : regenerate ? 'Regenerate Certificates' : 'Generate Missing'}
        </button>
        <button className="btn-secondary btn-sm" onClick={downloadAll} disabled={!examId || loading || examsLoading || busyAction === 'download-all' || certs.filter((c) => c.status === 'issued').length === 0} title={certs.filter((c) => c.status === 'issued').length === 0 ? 'No issued certificates to download yet' : undefined}>
          {busyAction === 'download-all' ? 'Preparing ZIP…' : 'Download All (ZIP)'}
        </button>
        <span className="text-xs text-gray-400">{loading || examsLoading ? 'Loading…' : `${certs.filter((c) => c.status === 'issued').length} issued · ${certs.filter((c) => c.status !== 'issued').length} revoked · ${eligible} eligible`}</span>
        {generateReason && !loading && !examsLoading && (
          <p id="cert-generate-reason" className="w-full text-sm text-amber-700">{generateReason}</p>
        )}
      </div>

      {loadError && (
        <div className="card p-3 flex flex-wrap items-center justify-between gap-3 text-sm text-red-700 bg-red-50 border-red-200/30" role="alert">
          <span>Could not load certificates: {loadError}</span>
          <button className="btn-secondary btn-sm" onClick={loadCerts}>Try again</button>
        </div>
      )}

      <div className="flex flex-wrap gap-2">
        <input className="input max-w-xs" placeholder="Search student or certificate no.…" aria-label="Search certificates" value={search} onChange={(e) => setSearch(e.target.value)} />
        <select className="input w-40" aria-label="Filter by certificate status" value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
          <option value="">All statuses</option>
          <option value="issued">Issued</option>
          <option value="revoked">Revoked</option>
        </select>
        {(search || statusFilter) && (
          <button className="btn-ghost btn-sm" onClick={() => { setSearch(''); setStatusFilter(''); }}>Clear filters</button>
        )}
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
                <tr><td colSpan={7} className="py-10 text-center text-gray-400">{loadError ? 'Certificates could not be loaded.' : 'No certificates for this exam yet. They are generated automatically on End Exam for passed students (practice exams excluded).'}</td></tr>
              ) : visibleCerts.length === 0 ? (
                <tr><td colSpan={7} className="py-10 text-center text-gray-400">No certificates match your filters.</td></tr>
              ) : (
                visibleCerts.map((c) => (
                  <tr key={c.id}>
                    <td className="font-mono text-xs">{c.certificate_number}</td>
                    <td className="text-gray-800">{c.surname} {c.first_name} ({c.admission_number})</td>
                    <td className="text-gray-700">{c.score}/{c.total_questions}</td>
                    <td className="font-medium text-gray-800">{c.percentage}%</td>
                    <td>
                      <span className={c.status === 'issued' ? 'badge-success' : 'badge-danger'}>
                        {c.status === 'issued' ? 'Issued' : 'Revoked'}
                      </span>
                    </td>
                    <td className="text-gray-400 text-xs whitespace-nowrap">{formatDbDateTime(c.issued_at)}</td>
                    <td className="text-right">
                      <div className="flex justify-end gap-1">
                        {c.status === 'issued' && (
                          <button className="btn-ghost btn-sm" disabled={busyAction === `download-${c.id}`} onClick={() => downloadOne(c)}>{busyAction === `download-${c.id}` ? 'Downloading…' : 'Download'}</button>
                        )}
                        {c.status === 'issued' && c.qr_payload && (
                          <button className="btn-ghost btn-sm" onClick={() => window.open(c.qr_payload as string, '_blank')}>Verify</button>
                        )}
                        <button className="btn-ghost btn-sm" onClick={() => setReissueTarget(c)}>Reissue</button>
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

      <Modal open={!!revokeTarget} onClose={() => { if (!busyAction) { setRevokeTarget(null); setRevokeReason(''); } }} title="Revoke certificate" size="sm">
        <div className="space-y-4">
          <p className="text-sm text-gray-600">
            Revoke certificate {revokeTarget?.certificate_number} for {revokeTarget?.surname} {revokeTarget?.first_name}?
            QR verification will show it as revoked. You can reissue a new certificate afterwards.
          </p>
          <div>
            <label className="label" htmlFor="cert-revoke-reason">Revocation reason</label>
            <input id="cert-revoke-reason" className="input" value={revokeReason} onChange={(e) => setRevokeReason(e.target.value)} placeholder="e.g. Score corrected after regrade" />
          </div>
          <div className="flex justify-end gap-2">
            <button className="btn-ghost" disabled={busyAction === 'revoke'} onClick={() => { setRevokeTarget(null); setRevokeReason(''); }}>Cancel</button>
            <button className="btn-danger" disabled={busyAction === 'revoke'} onClick={handleRevoke}>
              {busyAction === 'revoke' ? 'Revoking…' : 'Revoke certificate'}
            </button>
          </div>
        </div>
      </Modal>

      <ConfirmDialog
        open={regenerateOpen}
        title="Regenerate existing certificates?"
        message="Existing certificates for this exam will be regenerated with current scores. Previously downloaded copies will no longer match the new certificate numbers/QR codes."
        confirmLabel="Regenerate"
        busy={generating}
        onConfirm={async () => { setRegenerateOpen(false); await handleGenerate(); }}
        onCancel={() => setRegenerateOpen(false)}
      />
      <ConfirmDialog
        open={!!reissueTarget}
        title="Reissue certificate?"
        message={`Issue a replacement certificate for ${reissueTarget?.surname} ${reissueTarget?.first_name}? The previous certificate (${reissueTarget?.certificate_number}) will be superseded.`}
        confirmLabel="Reissue"
        danger={false}
        busy={busyAction === 'reissue'}
        onConfirm={() => reissueTarget && handleReissue(reissueTarget)}
        onCancel={() => setReissueTarget(null)}
      />
    </div>
  );
}