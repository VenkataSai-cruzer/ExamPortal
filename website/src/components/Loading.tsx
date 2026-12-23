export function Spinner({ label = 'Loading…' }: { label?: string }) {
  return <p className="loading-row" role="status" aria-live="polite"><span className="spinner" aria-hidden="true" /> {label}</p>;
}

export function SkeletonRows({ rows = 4, label = 'Loading…' }: { rows?: number; label?: string }) {
  return (
    <div className="card skeleton-card" role="status" aria-live="polite" aria-label={label}>
      {Array.from({ length: rows }).map((_, i) => <div key={i} className="skeleton-row" aria-hidden="true" />)}
      <span className="sr-only">{label}</span>
    </div>
  );
}

export function FieldError({ id, message }: { id: string; message?: string }) {
  if (!message) return null;
  return <p id={id} className="field-error" role="alert">{message}</p>;
}
