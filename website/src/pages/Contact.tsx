import { FormEvent, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { CONTACT_EMAIL, OWNER_NAME, SiteFooter } from '../components/LegalLayout';
import { FieldError } from '../components/Loading';

// Contact details live in LegalLayout.tsx.
// No fake address is published. The form opens the visitor's mail app
// (mailto) once a real email is set; until then it explains the placeholder.
export default function Contact() {
  const navigate = useNavigate();
  const [name, setName] = useState(''); const [email, setEmail] = useState('');
  const [message, setMessage] = useState(''); const [errors, setErrors] = useState<Record<string, string>>({});
  const placeholder = CONTACT_EMAIL.startsWith('[');

  function onSubmit(e: FormEvent) {
    e.preventDefault();
    const errs: Record<string, string> = {};
    if (name.trim().length < 2) errs.name = 'Please enter your name.';
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) errs.email = 'Please enter a valid email address.';
    if (message.trim().length < 10) errs.message = 'Please write at least 10 characters.';
    setErrors(errs);
    if (Object.keys(errs).length) return;
    if (!placeholder) {
      window.location.href = `mailto:${CONTACT_EMAIL}?subject=${encodeURIComponent('Proctify enquiry from ' + name.trim())}&body=${encodeURIComponent(message.trim() + '\n\n— ' + name.trim() + ' (' + email.trim() + ')')}`;
    }
    navigate('/thank-you');
  }

  return (
    <main className="container">
      <h1>Contact</h1>
      <div className="card">
        <p><strong>Operator:</strong> {OWNER_NAME}</p>
        <p><strong>Email:</strong> {placeholder ? CONTACT_EMAIL + ' (owner to fill before launch)' : <a href={`mailto:${CONTACT_EMAIL}`}>{CONTACT_EMAIL}</a>}</p>
        <p><strong>Address:</strong> [POSTAL ADDRESS — owner to fill before launch]</p>
        <p className="muted">For lab setup help, include your lab size, Windows version and the exact error message.</p>
      </div>
      <form className="card" style={{ marginTop: 16 }} onSubmit={onSubmit} noValidate>
        <h2>Send a message</h2>
        <label>Your name<input value={name} onChange={(e) => setName(e.target.value)}
          aria-invalid={!!errors.name} aria-describedby={errors.name ? 'contact-name-error' : undefined} autoComplete="name" /></label>
        <FieldError id="contact-name-error" message={errors.name} />
        <label>Your email<input type="email" value={email} onChange={(e) => setEmail(e.target.value)}
          aria-invalid={!!errors.email} aria-describedby={errors.email ? 'contact-email-error' : undefined} autoComplete="email" /></label>
        <FieldError id="contact-email-error" message={errors.email} />
        <label>Message<textarea rows={5} value={message} onChange={(e) => setMessage(e.target.value)}
          aria-invalid={!!errors.message} aria-describedby={errors.message ? 'contact-message-error' : undefined} /></label>
        <FieldError id="contact-message-error" message={errors.message} />
        <button className="btn" type="submit">Send message</button>
      </form>
      <SiteFooter />
    </main>
  );
}
