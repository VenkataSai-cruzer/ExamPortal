import { FormEvent, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { FieldError } from '../components/Loading';
import { SUPPORT_EMAIL } from '../lib/site';

// Contact: email-first support. The form opens the visitor's mail app with
// the message pre-filled — this website stores nothing.
export default function Contact() {
  const navigate = useNavigate();
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [topic, setTopic] = useState('Using Proctify in our college');
  const [message, setMessage] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});

  function onSubmit(e: FormEvent) {
    e.preventDefault();
    const errs: Record<string, string> = {};
    if (name.trim().length < 2) errs.name = 'Please enter your name.';
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) errs.email = 'Please enter a valid email address.';
    if (message.trim().length < 10) errs.message = 'Please write at least 10 characters.';
    setErrors(errs);
    if (Object.keys(errs).length) return;
    window.location.href = `mailto:${SUPPORT_EMAIL}`
      + `?subject=${encodeURIComponent(`Proctify — ${topic}`)}`
      + `&body=${encodeURIComponent(`${message.trim()}\n\n— ${name.trim()} (${email.trim()})`)}`;
    navigate('/thank-you');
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
            <li><Link to="/guide">Hybrid guide</Link> — how preparation, packages,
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
          <p className="muted">Submitting opens your mail app with the message
            ready to send. Nothing is stored on this website.</p>
          <label>Your name
            <input value={name} onChange={(e) => setName(e.target.value)}
              aria-invalid={!!errors.name}
              aria-describedby={errors.name ? 'contact-name-error' : undefined}
              autoComplete="name" />
          </label>
          <FieldError id="contact-name-error" message={errors.name} />
          <label>Your email
            <input type="email" value={email} onChange={(e) => setEmail(e.target.value)}
              aria-invalid={!!errors.email}
              aria-describedby={errors.email ? 'contact-email-error' : undefined}
              autoComplete="email" />
          </label>
          <FieldError id="contact-email-error" message={errors.email} />
          <label>Topic
            <select value={topic} onChange={(e) => setTopic(e.target.value)}>
              <option>Using Proctify in our college</option>
              <option>Lab setup help</option>
              <option>Faculty Portal access</option>
              <option>Downloads &amp; updates</option>
              <option>Report a problem</option>
              <option>Security or privacy</option>
              <option>Something else</option>
            </select>
          </label>
          <label>Message
            <textarea rows={5} value={message} onChange={(e) => setMessage(e.target.value)}
              aria-invalid={!!errors.message}
              aria-describedby={errors.message ? 'contact-message-error' : undefined} />
          </label>
          <FieldError id="contact-message-error" message={errors.message} />
          <button className="btn" type="submit">Send message</button>
        </form>
      </div>
    </main>
  );
}
