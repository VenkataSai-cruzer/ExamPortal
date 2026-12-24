import { FormEvent, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { FieldError } from '../components/Loading';
import { SUPPORT_EMAIL } from '../lib/site';

// Contact: email-first support. The form opens the visitor's mail app with
// the message pre-filled — this website stores nothing.
export default function Contact() {
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [topic, setTopic] = useState('Using Proctify in our college');
  const [message, setMessage] = useState('');
  const [privacyAccepted, setPrivacyAccepted] = useState(false);
  const [subject, setSubject] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const nameRef = useRef<HTMLInputElement>(null);
  const emailRef = useRef<HTMLInputElement>(null);
  const messageRef = useRef<HTMLTextAreaElement>(null);
  const privacyRef = useRef<HTMLInputElement>(null);

  const validate = (field?: string) => {
    const errs: Record<string, string> = {};
    if (name.trim().length < 2) errs.name = 'Please enter your name.';
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) errs.email = 'Please enter a valid email address.';
    if (message.trim().length < 10) errs.message = 'Please write at least 10 characters.';
    if (!privacyAccepted) errs.privacy = 'Please confirm you understand how your message will be used.';
    setErrors(field ? { ...errors, [field]: errs[field] || '' } : errs);
    return errs;
  };
  function onSubmit(e: FormEvent) {
    e.preventDefault();
    const errs = validate();
    if (Object.keys(errs).length) {
      const first = errs.name ? nameRef : errs.email ? emailRef : errs.message ? messageRef : privacyRef;
      first.current?.focus();
      first.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      return;
    }
    window.location.href = `mailto:${SUPPORT_EMAIL}`
      + `?subject=${encodeURIComponent(subject.trim() || `Proctify — ${topic}`)}`
      + `&body=${encodeURIComponent(`${message.trim()}\n\n— ${name.trim()} (${email.trim()})`)}`;
  }

  return (
    <main className="container wide">
      <section className="page-hero">
        <p className="eyebrow">Contact</p>
        <h1>Talk to the Proctify team</h1>
        <p className="muted lead">
          Adopting Proctify for your college, setting up your first lab, or
          reporting a problem — email{' '}
          <a href={`mailto:${SUPPORT_EMAIL}`}>{SUPPORT_EMAIL}</a> or use the form
          below. For setup help, include your lab size, operating system
          version and the exact error message.
        </p>
      </section>

      <div className="grid2 contact-grid">
        <div className="card">
          <h2>Before you write</h2>
          <ul className="check-list dark">
            <li><Link to="/guide">How it works</Link> — how preparation, packages,
              seating, readiness and offline exams fit together.</li>
            <li><Link to="/setup">Lab setup guide</Link> — installers, layout and
              the exam-day routine.</li>
            <li><Link to="/support">Support &amp; FAQ</Link> — common problems and
              quick fixes.</li>
          </ul>
          <p className="muted">
            Questions about a specific student’s exam or result should go to the
            faculty/institution that ran the exam — they control that data.
          </p>
          <p><strong>Email:</strong>{' '}
            <a href={`mailto:${SUPPORT_EMAIL}`}>{SUPPORT_EMAIL}</a></p>
        </div>

        <form className="card" onSubmit={onSubmit} noValidate>
          <h2>Send a message</h2>
          <p className="muted">Fields marked * are required. Submitting opens your mail app with the message ready to send. Nothing is stored on this website; the email you send is used only to reply.</p>
          <label>Your name *
            <input ref={nameRef} required maxLength={100} value={name} onChange={(e) => setName(e.target.value)} onBlur={() => validate('name')}
              aria-invalid={!!errors.name}
              aria-describedby={errors.name ? 'contact-name-error' : undefined}
              autoComplete="name" />
          </label>
          <FieldError id="contact-name-error" message={errors.name} />
          <label>Your email *
            <input ref={emailRef} required maxLength={254} type="email" value={email} onChange={(e) => setEmail(e.target.value)} onBlur={() => validate('email')}
              aria-invalid={!!errors.email}
              aria-describedby={errors.email ? 'contact-email-error' : undefined}
              autoComplete="email" />
          </label>
          <FieldError id="contact-email-error" message={errors.email} />
          <label>Topic *
            <select required value={topic} onChange={(e) => setTopic(e.target.value)}>
              <option>Using Proctify in our college</option>
              <option>Lab setup help</option>
              <option>Faculty Portal access</option>
              <option>Downloads &amp; updates</option>
              <option>Report a problem</option>
              <option>Security or privacy</option>
              <option>Something else</option>
            </select>
          </label>
          <label>Email subject
            <input maxLength={120} value={subject} onChange={(e) => setSubject(e.target.value)}
              placeholder={`Proctify — ${topic}`} />
            <span className="muted small">Leave blank to use the topic as the subject.</span>
          </label>
          <label>Message *
            <textarea ref={messageRef} required minLength={10} maxLength={4000} rows={5} value={message} onChange={(e) => setMessage(e.target.value)} onBlur={() => validate('message')}
              aria-invalid={!!errors.message}
              aria-describedby={errors.message ? 'contact-message-error' : undefined} />
          </label>
          <FieldError id="contact-message-error" message={errors.message} />
          <label className="consent-check">
            <input ref={privacyRef} type="checkbox" required checked={privacyAccepted}
              onChange={(e) => setPrivacyAccepted(e.target.checked)}
              aria-invalid={!!errors.privacy}
              aria-describedby={errors.privacy ? 'contact-privacy-error' : undefined} />
            <span>I understand my name, email and message will be sent by email and used only to reply, as described in the <Link to="/privacy">Privacy Policy</Link>. *</span>
          </label>
          <FieldError id="contact-privacy-error" message={errors.privacy} />
          <button className="btn" type="submit">Open mail app to send</button>
        </form>
      </div>
    </main>
  );
}
