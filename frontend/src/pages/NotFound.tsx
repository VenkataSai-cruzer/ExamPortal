import { Link } from 'react-router-dom';

export default function NotFound() {
  return (
    <div className="min-h-screen flex items-center justify-center bg-slate-50 px-4">
      <div className="card p-8 max-w-md text-center">
        <div className="text-4xl font-bold text-brand-600">404</div>
        <h1 className="text-lg font-semibold text-slate-900 mt-2">Page not found</h1>
        <p className="text-sm text-slate-500 mt-2">
          The page you are looking for does not exist or has moved.
        </p>
        <Link to="/" className="btn-primary mt-5 inline-flex">
          Go to home
        </Link>
      </div>
    </div>
  );
}
