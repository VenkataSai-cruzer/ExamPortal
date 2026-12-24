import { Link } from 'react-router-dom';

export default function NotFound() {
  return (
    <main className="container">
      <section className="page-hero">
        <p className="eyebrow">404</p>
        <h1>Page not found</h1>
        <p className="muted lead">The page you are looking for does not exist or has moved.</p>
        <div className="hero-actions">
          <Link className="btn" to="/">Proctify home</Link>
          <Link className="btn secondary" to="/guide">How it works</Link>
          <Link className="btn secondary" to="/downloads">Downloads</Link>
          <Link className="btn secondary" to="/support">Support</Link>
        </div>
      </section>
    </main>
  );
}
