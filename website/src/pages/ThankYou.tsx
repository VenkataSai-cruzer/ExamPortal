import { Link } from 'react-router-dom';
import { SiteFooter } from '../components/LegalLayout';

// Thank-you page after the contact form.
export default function ThankYou() {
  return (
    <main className="container">
      <p className="eyebrow">Thank you</p>
      <h1>Message received</h1>
      <p className="muted lead">Thanks for reaching out. We will reply to the email you gave us.</p>
      <div className="hero-actions">
        <Link className="btn" to="/">Back to Proctify home</Link>
        <Link className="btn secondary" to="/contact">Contact</Link>
      </div>
      <SiteFooter />
    </main>
  );
}
