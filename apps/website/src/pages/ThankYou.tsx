import { Link } from 'react-router-dom';

// Thank-you page after the contact form (which opens the visitor's mail app).
export default function ThankYou() {
  return (
    <main className="container">
      <section className="page-hero">
        <p className="eyebrow">Thank you</p>
        <h1>Message ready to send</h1>
        <p className="muted lead">
          Your mail app should have opened with your message addressed to the
          Proctify team — just press send there. We reply to the email address
          you gave us.
        </p>
        <div className="hero-actions">
          <Link className="btn" to="/">Back to Proctify home</Link>
          <Link className="btn secondary" to="/guide">How it works</Link>
          <Link className="btn secondary" to="/contact">Contact</Link>
        </div>
      </section>
    </main>
  );
}
