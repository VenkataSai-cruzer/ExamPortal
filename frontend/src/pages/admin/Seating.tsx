import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import api, { apiErrorMessage } from '../../api/client';
import { Exam, Student, ClassItem } from '../../types';
import { useToast } from '../../context/ToastContext';
import { SkeletonRows } from '../../components/ui';

interface Device {
  id: number;
  device_id: string;
  hostname: string | null;
  device_label: string | null;
  ip_address: string | null;
  app_version: string | null;
  is_active: number;
  approved: number;
  online: boolean;
  system_number?: string | null;
  lab_row?: number | null;
  lab_seat?: number | null;
}

interface SeatingAssignment {
  id: number;
  plan_id: number;
  student_id: number;
  device_id: string;
  seat_position: number;
  system_number?: string | null;
  hostname?: string | null;
  lab_row?: number | null;
  lab_seat?: number | null;
  admission_number: string;
  surname: string;
  first_name: string;
  class_id: number | null;
}

interface SeatingPlan {
  id: number;
  exam_id: number;
  mode: 'normal' | 'random';
  status: 'draft' | 'locked';
  generated_by: number;
  locked_by: number | null;
  locked_at: string | null;
  created_at: string;
}

interface StartResult {
  deviceId: string;
  studentId: number;
  status: string;
  reason?: string;
  assignmentToken?: string;
}

export default function Seating() {
  const { showToast } = useToast();
  const [searchParams] = useSearchParams();
  const [exams, setExams] = useState<Exam[]>([]);
  const [classes, setClasses] = useState<ClassItem[]>([]);
  const [students, setStudents] = useState<Student[]>([]);
  const [devices, setDevices] = useState<Device[]>([]);
  const [plans, setPlans] = useState<SeatingPlan[]>([]);

  const [examId, setExamId] = useState('');

  // Auto-select exam from URL ?examId=
  useEffect(() => {
    const id = searchParams.get('examId');
    if (id) setExamId(id);
  }, [searchParams]);
  const [classId, setClassId] = useState('');
  const [mode, setMode] = useState<'normal' | 'toast'>('normal');
  const [selectedStudents, setSelectedStudents] = useState<number[]>([]);
  const [selectedDevices, setSelectedDevices] = useState<string[]>([]);

  const [loading, setLoading] = useState(true);
  const [creating, setCreating] = useState(false);
  const [locking, setLocking] = useState(false);
  const [error, setError] = useState('');

  const [activePlan, setActivePlan] = useState<SeatingPlan | null>(null);
  const [activeAssignments, setActiveAssignments] = useState<SeatingAssignment[]>([]);
  const [startResults, setStartResults] = useState<StartResult[]>([]);

  const approvedDevices = devices.filter((d) => d.approved && d.is_active);

  const loadBase = () => {
    setLoading(true);
    Promise.all([
      api.get('/exams').then((r) => setExams(r.data.exams)),
      api.get('/meta/classes').then((r) => setClasses(r.data.classes)),
      api.get('/admin/kiosks/devices').then((r) => setDevices(r.data.devices)),
    ]).finally(() => setLoading(false));
  };

  useEffect(() => { loadBase(); }, []);

  useEffect(() => {
    const exam = exams.find((e) => e.id === Number(examId));
    if (exam?.class_id) setClassId(String(exam.class_id));
  }, [examId, exams]);

  useEffect(() => {
    if (!classId) { setStudents([]); return; }
    api.get(`/students?classId=${classId}`).then((r) => setStudents(r.data.students));
  }, [classId]);

  useEffect(() => {
    if (!examId) { setPlans([]); return; }
    api.get(`/admin/seating/plans?examId=${examId}`).then((r) => setPlans(r.data.plans));
  }, [examId]);

  const toggleStudent = (id: number) => {
    setSelectedStudents((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
    );
  };

  const toggleDevice = (deviceId: string) => {
    setSelectedDevices((prev) =>
      prev.includes(deviceId) ? prev.filter((x) => x !== deviceId) : [...prev, deviceId]
    );
  };

  const validateBeforeCreate = (): string | null => {
    if (!examId) return 'Select an exam.';
    if (selectedStudents.length === 0) return 'Select at least one student.';
    if (selectedDevices.length < selectedStudents.length) return 'Select at least as many approved PCs as students.';
    return null;
  };

  const createPlan = async () => {
    const validationError = validateBeforeCreate();
    if (validationError) { setError(validationError); return; }
    setError('');
    setCreating(true);
    try {
      const studentIds = selectedStudents;
      const deviceIds = selectedDevices;
      const payload: any = {
        exam_id: Number(examId),
        mode,
        student_ids: studentIds,
        device_ids: deviceIds,
      };
      const res = await api.post('/admin/seating/plans', payload);
      const planId = res.data.planId;
      showToast(mode === 'toast' ? 'Toast seating saved. Download the faculty PDF, then Lock Seating.' : 'Normal seating saved (roll order by physical PC order). Next: Lock Seating.');
      const detail = await api.get(`/admin/seating/plans/${planId}`);
      setActivePlan(detail.data.plan);
      setActiveAssignments(detail.data.assignments);
      setStartResults([]);
      const refreshed = await api.get(`/admin/seating/plans?examId=${examId}`);
      setPlans(refreshed.data.plans);
    } catch (err) {
      setError(apiErrorMessage(err));
    } finally {
      setCreating(false);
    }
  };

  const lockPlan = async () => {
    if (!activePlan) return;
    setLocking(true);
    setError('');
    try {
      await api.post(`/admin/seating/plans/${activePlan.id}/lock`);
      showToast('Seating locked. Next: Exams page -> Publish Seating -> Start Kiosk.');
      const detail = await api.get(`/admin/seating/plans/${activePlan.id}`);
      setActivePlan(detail.data.plan);
      setActiveAssignments(detail.data.assignments);
      const refreshed = await api.get(`/admin/seating/plans?examId=${examId}`);
      setPlans(refreshed.data.plans);
    } catch (err) {
      setError(apiErrorMessage(err));
    } finally {
      setLocking(false);
    }
  };

  const downloadPdf = async () => {
    if (!activePlan) return;
    try {
      const res = await api.get(`/admin/seating/plans/${activePlan.id}/pdf`, { responseType: 'blob' });
      const url = URL.createObjectURL(res.data);
      const a = document.createElement('a'); a.href = url; a.download = `seating-plan-${activePlan.id}.pdf`; a.click();
      URL.revokeObjectURL(url);
    } catch (err) { showToast(apiErrorMessage(err), 'error'); }
  };

  const regeneratePlan = async () => {
    if (!activePlan) return;
    try {
      await api.post(`/admin/seating/plans/${activePlan.id}/regenerate`, {
        student_ids: activeAssignments.map((a) => a.student_id),
        device_ids: approvedDevices.map((d) => d.device_id),
      });
      showToast('Seating plan regenerated.');
      const detail = await api.get(`/admin/seating/plans/${activePlan.id}`);
      setActivePlan(detail.data.plan); setActiveAssignments(detail.data.assignments);
    } catch (err) { showToast(apiErrorMessage(err), 'error'); }
  };

  const reassignSeat = async (studentId: number, newDeviceId: string) => {
    if (!activePlan || !newDeviceId) return;
    try {
      await api.post(`/admin/seating/plans/${activePlan.id}/reassign`, {
        student_id: studentId, new_device_id: newDeviceId,
      });
      showToast('Student reassigned to the new device.');
      const detail = await api.get(`/admin/seating/plans/${activePlan.id}`);
      setActiveAssignments(detail.data.assignments);
    } catch (err) { showToast(apiErrorMessage(err), 'error'); }
  };

  const viewPlan = async (plan: SeatingPlan) => {
    setError('');
    setStartResults([]);
    try {
      const detail = await api.get(`/admin/seating/plans/${plan.id}`);
      setActivePlan(detail.data.plan);
      setActiveAssignments(detail.data.assignments);
    } catch (err) {
      setError(apiErrorMessage(err));
    }
  };

  const deletePlan = async (planId: number) => {
    if (!confirm('Delete this draft seating plan?')) return;
    try {
      await api.delete(`/admin/seating/plans/${planId}`);
      showToast('Plan deleted.');
      api.get(`/admin/seating/plans?examId=${examId}`).then((r) => setPlans(r.data.plans));
    } catch (err) {
      showToast(apiErrorMessage(err), 'error');
    }
  };

  const publishedExams = exams; // seating can be prepared before Publish (recommended) or fixed after

  if (loading) return <SkeletonRows rows={6} />;

  return (
    <div className="page-section">
      <div>
        <h1 className="page-title">Seating Plans</h1>
        <p className="page-subtitle">Select exam, choose Normal or Toast, save and lock. Then Exams: Publish Seating, Start Kiosk, Start Exam.</p>
      </div>

      {error && <div className="text-sm text-red-700 bg-red-50 border border-red-200/30 rounded-lg px-3 py-2">{error}</div>}

      <div className="card p-2 space-y-3">
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
          <div>
            <label className="label">Step 1 · Exam (draft or published)</label>
            <select className="input" value={examId} onChange={(e) => { setExamId(e.target.value); setActivePlan(null); setActiveAssignments([]); setStartResults([]); }}>
              <option value="">Select exam</option>
              {publishedExams.map((e) => (
                <option key={e.id} value={e.id}>
                  {e.title} {e.is_published ? '(Published)' : '(Draft — seat before Publish)'}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="label">Step 2 · Class / Section</label>
            <select className="input" value={classId} onChange={(e) => setClassId(e.target.value)} disabled={!!exams.find((e) => e.id === Number(examId))?.class_id} title={exams.find((e) => e.id === Number(examId))?.class_id ? "Class is locked to the selected exam's class to prevent mismatched assignments." : ''}>
              <option value="">Select class</option>
              {classes.map((c) => (<option key={c.id} value={c.id}>{c.name}</option>))}
            </select>
          </div>
          <div>
            <label className="label">Step 3 · How to assign PCs</label>
            <select className="input" value={mode} onChange={(e) => setMode(e.target.value as 'normal' | 'toast')}>
              <option value="normal">Normal — roll-number order by physical PC order</option>
              <option value="toast">Toast — random allocation (+ faculty PDF)</option>
            </select>
          </div>
        </div>

        <div className="border-t border-gray-100 pt-3 grid grid-cols-1 lg:grid-cols-2 gap-3">
          <div className="p-1">
            <h3 className="font-medium text-gray-800 mb-2">Step 4 · Students ({selectedStudents.length} selected) <button type="button" className="btn-ghost btn-sm" onClick={() => setSelectedStudents(students.filter((x)=>x.active).map((x)=>x.id))}>Select all</button></h3>
            {students.length === 0 ? (
              <p className="text-sm text-gray-400">No students found for this class.</p>
            ) : (
              <div className="max-h-64 overflow-auto space-y-1">
                {students.filter((s) => s.active).map((s) => (
                  <label key={s.id} className="flex items-center gap-2 text-sm">
                    <input
                      type="checkbox"
                      checked={selectedStudents.includes(s.id)}
                      onChange={() => toggleStudent(s.id)}
                    />
                    <span>{s.surname} {s.first_name} ({s.admission_number})</span>
                  </label>
                ))}
              </div>
            )}
          </div>

          <div className="p-1">
            <h3 className="font-medium text-gray-800 mb-2">Step 5 · Approved PCs <button type="button" className="btn-ghost btn-sm" onClick={() => setSelectedDevices(approvedDevices.filter((d)=>d.online).map((d)=>d.device_id))}>Select online</button> ( ({selectedDevices.length} selected)</h3>
            {approvedDevices.length === 0 ? (
              <p className="text-sm text-gray-400">No approved PCs. Approve PCs in Laboratory first.</p>
            ) : (
              <div className="max-h-64 overflow-auto space-y-1">
                {approvedDevices.map((d) => (
                  <label key={d.device_id} className="flex items-center gap-2 text-sm">
                    <input
                      type="checkbox"
                      checked={selectedDevices.includes(d.device_id)}
                      onChange={() => toggleDevice(d.device_id)}
                    />
                    <span><b>{d.system_number || 'No system no.'}</b>{d.lab_row ? ` · Row ${d.lab_row} Seat ${d.lab_seat || '-'}` : ''} · {d.device_label || d.hostname || ''} {d.online ? '(Online)' : '(Offline)'}</span>
                  </label>
                ))}
              </div>
            )}
          </div>
        </div>


        <div className="flex gap-2">
          <button className="btn-primary" onClick={createPlan} disabled={creating}>
            {creating ? 'Saving…' : 'Save Seating (draft)'}
          </button>
        </div>
      </div>

      {activePlan && (
        <div className="card p-2 space-y-3">
          <div className="flex items-center justify-between gap-3">
            <div>
              <h3 className="font-semibold text-gray-900">Seating Plan #{activePlan.id}</h3>
              <p className="text-sm text-gray-500">
                Exam {activePlan.exam_id} · {activePlan.mode === 'random' ? 'Toast (random)' : 'Normal (roll order)'} · Status {activePlan.status}
                {activePlan.locked_at ? ` · Locked ${activePlan.locked_at}` : ''}
              </p>
            </div>
            <div className="flex gap-2">
              {activePlan.status === 'draft' && (<>
                <button className="btn-secondary btn-sm" onClick={regeneratePlan}>Regenerate</button>
                <button className="btn-primary btn-sm" onClick={lockPlan} disabled={locking}>
                  {locking ? 'Locking…' : 'Lock Seating'}
                </button>
              </>)}
              <button className="btn-secondary btn-sm" onClick={downloadPdf}>Faculty Seating PDF</button>
            </div>
          </div>

          <div className="table-container">
            <table className="table">
              <thead>
                <tr>
                  <th>Seat</th>
                  <th>Student</th>
                  <th>Admission</th>
                  <th>Assigned System</th>
                  {activePlan.status === 'locked' && <th>Reassign to</th>}
                </tr>
              </thead>
              <tbody>
                {activeAssignments.map((a) => (
                  <tr key={a.id}>
                    <td>{a.seat_position}</td>
                    <td>{a.surname} {a.first_name}</td>
                    <td className="font-mono text-xs">{a.admission_number}</td>
                    <td className="font-semibold">{a.system_number || a.hostname || a.device_id.slice(0, 12)}{a.lab_row ? ` (Row ${a.lab_row}, Seat ${a.lab_seat || '-'})` : ''}</td>
                    {activePlan.status === 'locked' && (
                      <td>
                        <select className="input !py-1 text-xs" value="" onChange={(e) => reassignSeat(a.student_id, e.target.value)}>
                          <option value="">Choose device…</option>
                          {approvedDevices.filter((d) => d.device_id !== a.device_id).map((d) => (
                            <option key={d.device_id} value={d.device_id}>{d.hostname || d.device_id}</option>
                          ))}
                        </select>
                      </td>
                    )}
                  </tr>
                ))}
                {activeAssignments.length === 0 && (
                  <tr><td colSpan={4} className="py-8 text-center text-gray-400">No assignments.</td></tr>
                )}
              </tbody>
            </table>
          </div>

          {startResults.length > 0 && (
            <div className="space-y-1">
              <h4 className="font-medium text-gray-800">Kiosk Start Results</h4>
              {startResults.map((r, i) => (
                <div key={i} className={`text-sm rounded-lg px-3 py-2 ${r.status === 'sent' ? 'bg-emerald-50 text-emerald-700' : 'bg-amber-50 text-amber-700'}`}>
                  Device {r.deviceId?.slice(0, 12)}… · Student {r.studentId} · {r.status}
                  {r.reason ? ` · ${r.reason}` : ''}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {plans.length > 0 && (
        <div className="table-container">
          <table className="table">
            <thead>
              <tr>
                <th>Plan ID</th>
                <th>Mode</th>
                <th>Status</th>
                <th>Created</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {plans.map((p) => (
                <tr key={p.id}>
                  <td>#{p.id}</td>
                  <td><span className="badge-neutral">{p.mode === 'random' ? 'Toast' : 'Normal'}</span></td>
                  <td>
                    <span className={p.status === 'locked' ? 'badge-success' : 'badge-warning'}>
                      <span className={p.status === 'locked' ? 'status-dot-green' : 'status-dot-amber'} aria-hidden="true" />
                      {p.status}
                    </span>
                  </td>
                  <td className="text-xs">{p.created_at}</td>
                  <td className="text-right">
                    <div className="flex justify-end gap-2">
                      <button className="btn-ghost btn-sm" onClick={() => viewPlan(p)}>View</button>
                      {p.status === 'draft' && (
                        <button className="btn-ghost btn-sm text-red-700" onClick={() => deletePlan(p.id)}>Delete</button>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
