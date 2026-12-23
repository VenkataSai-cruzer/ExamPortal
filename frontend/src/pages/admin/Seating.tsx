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
}

interface SeatingAssignment {
  id: number;
  plan_id: number;
  student_id: number;
  device_id: string;
  seat_position: number;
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
  const [mode, setMode] = useState<'normal' | 'random'>('random');
  const [selectedStudents, setSelectedStudents] = useState<number[]>([]);
  const [selectedDevices, setSelectedDevices] = useState<string[]>([]);
  const [assignments, setAssignments] = useState<Record<number, string>>({});

  const [loading, setLoading] = useState(true);
  const [creating, setCreating] = useState(false);
  const [locking, setLocking] = useState(false);
  const [starting, setStarting] = useState(false);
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
    if (!selectedStudents.includes(id)) {
      setAssignments((prev) => ({ ...prev, [id]: '' }));
    } else {
      setAssignments((prev) => {
        const next = { ...prev };
        delete next[id];
        return next;
      });
    }
  };

  const toggleDevice = (deviceId: string) => {
    setSelectedDevices((prev) =>
      prev.includes(deviceId) ? prev.filter((x) => x !== deviceId) : [...prev, deviceId]
    );
  };

  const validateBeforeCreate = (): string | null => {
    if (!examId) return 'Select an exam.';
    if (selectedStudents.length === 0) return 'Select at least one student.';
    if (mode === 'normal') {
      const assignedDevices = selectedStudents.map((sid) => assignments[sid]).filter(Boolean);
      if (assignedDevices.length !== selectedStudents.length) {
        return 'Assign a device to every selected student.';
      }
      if (new Set(assignedDevices).size !== assignedDevices.length) {
        return 'Duplicate device assignment is not allowed.';
      }
      if (new Set(selectedStudents).size !== selectedStudents.length) {
        return 'Duplicate student assignment is not allowed.';
      }
    } else {
      if (selectedDevices.length < selectedStudents.length) {
        return 'Select at least as many devices as students.';
      }
      if (new Set(selectedDevices).size !== selectedDevices.length) {
        return 'Duplicate device selection is not allowed.';
      }
    }
    return null;
  };

  const createPlan = async () => {
    const validationError = validateBeforeCreate();
    if (validationError) { setError(validationError); return; }
    setError('');
    setCreating(true);
    try {
      const studentIds = selectedStudents;
      const deviceIds = mode === 'normal'
        ? Array.from(new Set(selectedStudents.map((sid) => assignments[sid])))
        : selectedDevices;
      const payload: any = {
        exam_id: Number(examId),
        mode,
        student_ids: studentIds,
        device_ids: deviceIds,
      };
      if (mode === 'normal') {
        payload.assignments = selectedStudents.map((sid) => ({
          studentId: sid,
          deviceId: assignments[sid],
        }));
      }
      const res = await api.post('/admin/seating/plans', payload);
      const planId = res.data.planId;
      showToast('Seating saved as draft. Next: Lock Plan, then Publish exam (or Start Kiosk if already published).');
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
      showToast('Seating locked. Next: Publish the exam — kiosks open on these PCs.');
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

  const startKiosk = async () => {
    if (!activePlan) return;
    setStarting(true);
    setError('');
    try {
      const res = await api.post('/admin/kiosks/start', { examId: Number(examId), planId: activePlan.id });
      setStartResults(res.data.results || []);
      showToast('Launch sent — check per-PC results below.');
    } catch (err) {
      setError(apiErrorMessage(err));
    } finally {
      setStarting(false);
    }
  };

  const regeneratePlan = async () => {
    if (!activePlan) return;
    try {
      await api.post(`/admin/seating/plans/${activePlan.id}/regenerate`, {
        student_ids: activeAssignments.map((a) => a.student_id),
        device_ids: approvedDevices.map((d) => d.device_id),
      });
      showToast('Seating plan regenerated with a new random assignment.');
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

  const resumePlan = async () => {
    if (!activePlan) return;
    try {
      await api.post('/admin/seating/resume', { planId: activePlan.id });
      showToast('Seating plan resumed.');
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
        <h1 className="page-title">Seating Management</h1>
        <p className="page-subtitle">Optional: Publish auto-assigns students to approved online PCs. Use this page only for fixed seats or to restart a PC.</p>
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
            <select className="input" value={mode} onChange={(e) => setMode(e.target.value as 'normal' | 'random')}>
              <option value="normal">Manual — I choose each student PC</option>
              <option value="random">Automatic — assign in order (recommended)</option>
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
            <h3 className="font-medium text-gray-800 mb-2">Step 5 · Approved PCs <button type="button" className="btn-ghost btn-sm" onClick={() => setSelectedDevices(approvedDevices.filter((d)=>d.online).map((d)=>d.device_id))}>Select online</button> ( ({mode === 'random' ? `${selectedDevices.length} selected` : `${approvedDevices.length} available`})</h3>
            {approvedDevices.length === 0 ? (
              <p className="text-sm text-gray-400">No approved and active devices.</p>
            ) : mode === 'random' ? (
              <div className="max-h-64 overflow-auto space-y-1">
                {approvedDevices.map((d) => (
                  <label key={d.device_id} className="flex items-center gap-2 text-sm">
                    <input
                      type="checkbox"
                      checked={selectedDevices.includes(d.device_id)}
                      onChange={() => toggleDevice(d.device_id)}
                    />
                    <span>{d.device_label || d.hostname || d.device_id.slice(0, 12)} · {d.ip_address || '—'} {d.online ? '(Online)' : '(Offline)'}</span>
                  </label>
                ))}
              </div>
            ) : (
              <p className="text-sm text-gray-500">Devices are assigned per student below.</p>
            )}
          </div>
        </div>

        {mode === 'normal' && selectedStudents.length > 0 && (
          <div className="border-t border-gray-100 pt-3 p-1">
            <h3 className="font-medium text-gray-800 mb-2">Manual Device Assignment</h3>
            <div className="space-y-2">
              {selectedStudents.map((sid) => {
                const student = students.find((s) => s.id === sid);
                const usedDevices = new Set(selectedStudents.filter((x) => x !== sid).map((x) => assignments[x]).filter(Boolean));
                return (
                  <div key={sid} className="flex items-center gap-3">
                    <span className="text-sm w-48 truncate">{student?.surname} {student?.first_name}</span>
                    <select
                      className="input"
                      value={assignments[sid] || ''}
                      onChange={(e) => setAssignments((prev) => ({ ...prev, [sid]: e.target.value }))}
                    >
                      <option value="">Select device</option>
                      {approvedDevices
                        .filter((d) => !usedDevices.has(d.device_id) || assignments[sid] === d.device_id)
                        .map((d) => (
                          <option key={d.device_id} value={d.device_id}>
                            {d.device_label || d.hostname || d.device_id.slice(0, 12)} · {d.ip_address || '—'}
                          </option>
                        ))}
                    </select>
                  </div>
                );
              })}
            </div>
          </div>
        )}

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
                Exam {activePlan.exam_id} · Mode {activePlan.mode} · Status {activePlan.status}
                {activePlan.locked_at ? ` · Locked ${activePlan.locked_at}` : ''}
              </p>
            </div>
            <div className="flex gap-2">
              {activePlan.status === 'draft' && (<>
                <button className="btn-secondary btn-sm" onClick={regeneratePlan}>Regenerate (random)</button>
                <button className="btn-primary btn-sm" onClick={lockPlan} disabled={locking}>
                  {locking ? 'Locking…' : 'Lock Seating'}
                </button>
              </>)}
              {activePlan.status === 'locked' && (
                <button className="btn-primary btn-sm" onClick={startKiosk} disabled={starting}>
                  {starting ? 'Starting…' : 'Open Kiosks Now'}
                </button>
              )}
            </div>
          </div>

          <div className="table-container">
            <table className="table">
              <thead>
                <tr>
                  <th>Seat</th>
                  <th>Student</th>
                  <th>Admission</th>
                  <th>Device</th>
                  {activePlan.status === 'locked' && <th>Reassign to</th>}
                </tr>
              </thead>
              <tbody>
                {activeAssignments.map((a) => (
                  <tr key={a.id}>
                    <td>{a.seat_position}</td>
                    <td>{a.surname} {a.first_name}</td>
                    <td className="font-mono text-xs">{a.admission_number}</td>
                    <td className="font-mono text-xs">{a.device_id}</td>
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
                  <td><span className="badge-neutral">{p.mode === 'random' ? 'Random' : 'Normal'}</span></td>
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
