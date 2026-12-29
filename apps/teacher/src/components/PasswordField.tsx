import { useState } from 'react';

type Props = {
  id?: string;
  value: string;
  onChange: (value: string) => void;
  autoComplete?: string;
  required?: boolean;
  minLength?: number;
};

export default function PasswordField({ id, value, onChange, autoComplete, required, minLength }: Props) {
  const [show, setShow] = useState(false);
  return (
    <div className="relative">
      <input id={id} className="input pr-20" type={show ? 'text' : 'password'} value={value}
        onChange={(e) => onChange(e.target.value)} autoComplete={autoComplete} required={required} minLength={minLength} />
      <button type="button" onClick={() => setShow(!show)} aria-label={show ? 'Hide password' : 'Show password'} aria-pressed={show}
        className="absolute right-1 top-1/2 -translate-y-1/2 min-h-[40px] px-3 text-sm font-medium text-gray-700 hover:text-gray-900">
        {show ? 'Hide' : 'Show'}
      </button>
    </div>
  );
}
