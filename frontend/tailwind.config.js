/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{js,ts,jsx,tsx}'],
  theme: {
    extend: {
      colors: {
        // One dark accent only. Everything else is neutral slate.
        brand: {
          50: '#eef2ff',
          100: '#e0e7ff',
          200: '#c7d2fe',
          300: '#a5b4fc',
          400: '#818cf8',
          500: '#4f5fd6',
          600: '#3346c2',
          700: '#1d2f9e',
          800: '#18267d',
          900: '#141f63',
          950: '#0e1645',
        },
        navy: {
          50: '#f4f5f7',
          100: '#e4e6ec',
          200: '#c8ccd8',
          300: '#9aa1b5',
          400: '#6b748e',
          500: '#4b556f',
          600: '#343d55',
          700: '#252c40',
          800: '#181d2b',
          900: '#0f131d',
          950: '#0a0d14',
        },
        surface: {
          bg: '#f4f5f8',
          0: '#ffffff',
          50: '#f8f9fb',
          100: '#f1f2f5',
          200: '#e4e6eb',
        },
        // Status colours only (never decorative).
        success: {
          50: '#ecfdf3',
          500: '#12b76a',
          600: '#059455',
          700: '#03713f',
        },
        warning: {
          50: '#fffaeb',
          500: '#f79009',
          600: '#b54708',
          700: '#93370d',
        },
        danger: {
          50: '#fef3f2',
          500: '#f04438',
          600: '#d92d20',
          700: '#b42318',
        },
      },
      fontFamily: {
        sans: ['system-ui', '-apple-system', 'Segoe UI', 'Roboto', 'Helvetica Neue', 'Arial', 'sans-serif'],
        mono: ['JetBrains Mono', 'Fira Code', 'monospace'],
      },
      fontSize: {
        'xs': ['0.75rem', { lineHeight: '1rem' }],
        'sm': ['0.875rem', { lineHeight: '1.25rem' }],
        'base': ['1rem', { lineHeight: '1.5rem' }],
        'lg': ['1.125rem', { lineHeight: '1.75rem' }],
        'xl': ['1.25rem', { lineHeight: '1.75rem' }],
        '2xl': ['1.5rem', { lineHeight: '2rem' }],
        '3xl': ['1.875rem', { lineHeight: '2.25rem' }],
        '4xl': ['2.25rem', { lineHeight: '2.5rem' }],
      },
      spacing: {
        '18': '4.5rem',
        '22': '5.5rem',
      },
      // Radius scale: outer surfaces 16px (2xl), inner elements 8px (lg).
      borderRadius: {
        'sm': '4px',
        'md': '6px',
        'lg': '8px',
        'xl': '12px',
        '2xl': '16px',
        '3xl': '20px',
      },
      // Flat surfaces: no glow shadows, only a faint edge lift.
      boxShadow: {
        'card': '0 1px 2px 0 rgba(16,24,40,0.04)',
        'card-lg': '0 1px 3px 0 rgba(16,24,40,0.06)',
        'card-xl': '0 8px 24px -8px rgba(16,24,40,0.16)',
      },
      transitionDuration: {
        '150': '150ms',
        '175': '175ms',
        '200': '200ms',
        '250': '250ms',
      },
      transitionTimingFunction: {
        'out': 'cubic-bezier(0.16, 1, 0.3, 1)',
      },
    },
  },
  plugins: [],
};
