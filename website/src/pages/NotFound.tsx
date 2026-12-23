import { Link } from 'react-router-dom';
import { SiteFooter } from '../components/LegalLayout';

export default function NotFound() {
  return (
    <main className="container">
      <p className="eyebrow">404</p>
      <h1>Page not found</h1>
      <p className="muted lead">The page you are looking for does not exist or has moved.
</p>
      <div className="hero-actions">
        <Link className="btn" to="/">Proctify home</Link>
        <Link className="btn secondary" to="/setup">Lab setup guide</Link>
        <Link className="btn secondary" to="/contact">Contact</Link>
      </div>
      <SiteFooter />
    </main>
  );
}
