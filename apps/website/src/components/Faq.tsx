import { useId, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { SUPPORT_EMAIL } from '../lib/site';

export const FAQS: Array<[string, string]> = [
  ['Is Proctify an online exam system?',
    'No — and that is deliberate. Faculty prepare exams online in the Faculty Portal, but students never write exams online. There is no student login on the internet, no exam link to share, and no way to sit a Proctify exam from home. Every exam runs offline, in the lab, on locked student PCs.'],
  ['What exactly needs the internet, and when?',
    'Only two short sync moments, and only the lab teacher PC needs a connection for them: pulling the published exam package before the exam, and sending the results package back afterwards. Preparation happens in the Faculty Portal wherever faculty have internet. The exam itself — seating, kiosk lobby, questions, autosave, monitoring, submission — runs entirely on the lab network with zero internet.'],
  ['What happens if the internet drops on exam day?',
    'Nothing changes for students. Once the lab has pulled the package, the exam is fully local. If the connection is down after the exam, results stay safely on the lab teacher PC and sync back to the Faculty Portal when connectivity returns. Faculty can also export results PDF/Excel locally at any time.'],
  ['How does automatic seating work — Normal vs Toast?',
    'Normal seating assigns students in roll-number order across the lab PCs in physical order: predictable and easy to verify at the door. Toast seating shuffles the assignment so neighbours are separated, and gives faculty a seating PDF to check who should be sitting where. Either way seating is generated automatically from your class list and lab layout — no spreadsheet juggling.'],
  ['What does the readiness check actually verify?',
    'Before kiosks open, Proctify checks the things that usually break exam morning: the published package is complete and current, every assigned PC is online and approved, seating covers every student, the question count matches the exam, and spare PCs are available. Problems are listed plainly so faculty fix them before students sit down — not during the exam.'],
  ['Where is data stored?',
    'Preparation data (classes, question banks, exam drafts, published packages and returned results) lives in the Faculty Portal under faculty accounts. Live exam data (answers, flags, timings) is created and stored on the lab teacher PC during the exam, then sent back as a results package. Student PCs hold no answer key and keep no exam data after the kiosk closes. See the Privacy Policy and Data Retention pages for the full picture.'],
  ['Can students access the Faculty Portal or the questions early?',
    'No. The Faculty Portal is faculty-only, with individual accounts, so each teacher sees only their own classes, questions and results. Questions travel to the lab inside the published package and are served one at a time during the exam; scoring happens on the lab teacher PC and the answer key never reaches a student device.'],
  ['What do we need to install in the lab?',
    'Two installers, once: Proctify Teacher on the teacher PC and Student Kiosk on each lab PC. Faculty never install databases, containers or detection components by hand. After the one-time lab layout setup, exam day is: pull the package, check readiness, start kiosks, start the exam.'],
  ['Can we run an exam with no internet at all?',
    'Yes. Create the exam directly in the lab Teacher app and run the same flow — seating, kiosk lobby, exam, results PDF/Excel and certificates — entirely on the lab network. Preparing online in the Faculty Portal is an option for convenience, never a requirement.'],
  ['Our lab is Ubuntu, not Windows. Does Proctify work?',
    'Yes. A Linux lab installs the two .deb files — Proctify Teacher on the teacher PC and Student Kiosk on each student PC, double-click to install. The screens, flow and features are the same as the Windows lab, and the same exam package works in either lab.'],
  ['Does Proctify cost anything?',
    'Beta installers are available on the Downloads page. Use is governed by the licence in the repository (currently all rights reserved, with no licence granted except with prior written permission); contact support before a lab rollout so the terms for your college are clear.'],
];

export default function Faq({ limit }: { limit?: number }) {
  const uid = useId().replace(/[^a-zA-Z0-9]/g, '');
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const base = limit ? FAQS.slice(0, limit) : FAQS;
  const items = useMemo(() => {
    const q = query.trim().toLowerCase();
    return q ? base.filter(([question, answer]) => `${question} ${answer}`.toLowerCase().includes(q)) : base;
  }, [base, query]);
  const setAll = (value: boolean) => setOpen(Object.fromEntries(items.map(([q]) => [q, value])));
  return (
    <div>
      {!limit && (
        <div className="faq-tools">
          <label className="faq-search">Search FAQs
            <input type="search" value={query} onChange={(e) => setQuery(e.target.value)}
              placeholder="Search seating, offline, results…" />
          </label>
          <div className="faq-actions">
            <button type="button" className="btn secondary" disabled={!query} onClick={() => setQuery('')}>Clear search</button>
            <button type="button" className="btn secondary" disabled={!items.length || items.every(([q]) => open[q])} onClick={() => setAll(true)}>Expand all</button>
            <button type="button" className="btn secondary" disabled={!items.some(([q]) => open[q])} onClick={() => setAll(false)}>Collapse all</button>
          </div>
          <p className="muted faq-count" role="status">{items.length} of {base.length} questions{query ? ` matching “${query}”` : ''}</p>
        </div>
      )}
      <div className="faq-list">
      {items.map(([q, a], i) => (
        <div className="faq-item" key={q}>
          <button type="button" className="faq-question" id={`${uid}-q${i}`}
            aria-expanded={Boolean(open[q])} aria-controls={`${uid}-a${i}`}
            onClick={() => setOpen((prev) => ({ ...prev, [q]: !prev[q] }))}>
            <span>{q}</span><span className="faq-chevron" aria-hidden="true">{open[q] ? '–' : '+'}</span>
          </button>
          <div className={open[q] ? 'faq-answer open' : 'faq-answer'} id={`${uid}-a${i}`}
            role="region" aria-labelledby={`${uid}-q${i}`} aria-hidden={!open[q]}>
            <p className="muted">{a}</p>
          </div>
        </div>
      ))}
      {items.length === 0 && <p className="card muted" role="status">No FAQ matches “{query}”. Try another word or contact support.</p>}
      {limit ? (
        <p className="muted">More questions? <Link to="/support">Read the full FAQ</Link> or
          email <a href={`mailto:${SUPPORT_EMAIL}`}>{SUPPORT_EMAIL}</a>.</p>
      ) : null}
      </div>
    </div>
  );
}
