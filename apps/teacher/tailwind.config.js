/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{js,ts,jsx,tsx}'],
  theme: {
    extend: {
      colors: {
        // Primary accent: restrained deep blue (website standard #1d4e89)
        // Brand scale
        brand: {
          50:  '#e9eef4',
          100: '#d7e1ec',
          200: '#b3c6da',
          300: '#84a5c2',
          400: '#527fa8',
          500: '#336695',
          600: '#1d4e89',
          700: '#173f6f',
          800: '#123354',
          900: '#0e2a46',
          950: '#0a1f34',
        },
        // Neutral grays (website standard)
        gray: {
          50:  '#fafafa', 100: '#f2f3f5', 200: '#d8dbe0', 300: '#c3c8cf',
          400: '#9aa1ab', 500: '#59616d', 600: '#454c57', 700: '#343a44',
          800: '#262b33', 900: '#20242b', 950: '#17181a',
        },
        blue: {
          50:  '#e9eef4',
          100: '#d7e1ec',
          200: '#b3c6da',
          300: '#84a5c2',
          400: '#527fa8',
          500: '#336695',
          600: '#1d4e89',
          700: '#173f6f',
          800: '#123354',
          900: '#0e2a46',
          950: '#0a1f34',
        },
        emerald: {
          50: '#eef4f0', 100: '#dce9e0', 200: '#b9d2c2', 300: '#8fb49d',
          400: '#5f8f74', 500: '#3f7a5b', 600: '#2e6b4f', 700: '#26573f',
          800: '#1f4634', 900: '#19382a', 950: '#10241b',
        },
        amber: {
          50: '#faf5ea', 100: '#f3e8cf', 200: '#e6d2a3', 300: '#d4b672',
          400: '#bd9648', 500: '#a37c2c', 600: '#8a6620', 700: '#6f511a',
          800: '#594116', 900: '#463313', 950: '#2c200c',
        },
        red: {
          50: '#faf0f0', 100: '#f3dcdc', 200: '#e5b8b8', 300: '#d18d8d',
          400: '#b85c5c', 500: '#a63d3d', 600: '#9b2c2c', 700: '#7f2424',
          800: '#662020', 900: '#511b1b', 950: '#331010',
        },
        // Charcoal (projector / dark surfaces)
        navy: {
          50:  '#f2f3f5', 100: '#e6e8eb', 200: '#c9ccd1', 300: '#a7adb8',
          400: '#7d8590', 500: '#59616d', 600: '#454c57', 700: '#34373d',
          800: '#26282c', 900: '#1f2023', 950: '#17181a',
        },
        // Status colours only
        success: { 50:'#eef4f0', 100:'#dce9e0', 500:'#3f7a5b', 600:'#2e6b4f', 700:'#26573f' },
        warning: { 50:'#faf5ea', 100:'#f3e8cf', 400:'#bd9648', 500:'#a37c2c', 600:'#8a6620', 700:'#6f511a' },
        danger: { 50:'#faf0f0', 100:'#f3dcdc', 500:'#a63d3d', 600:'#9b2c2c', 700:'#7f2424' },
      },
      fontFamily: {
        sans: ['system-ui', '-apple-system', 'BlinkMacSystemFont', '"Segoe UI"', 'Roboto', '"Helvetica Neue"', 'Arial', 'sans-serif'],
        mono: ['"JetBrains Mono"', '"Fira Code"', '"Cascadia Code"', 'monospace'],
      },
      fontSize: {
        'xs':   ['0.75rem',   { lineHeight: '1.125rem' }],
        'sm':   ['0.875rem',  { lineHeight: '1.375rem' }],
        'base': ['1rem',      { lineHeight: '1.625rem' }],
        'lg':   ['1.125rem',  { lineHeight: '1.75rem'  }],
        'xl':   ['1.25rem',   { lineHeight: '1.875rem' }],
        '2xl':  ['1.5rem',    { lineHeight: '2rem'     }],
        '3xl':  ['1.875rem',  { lineHeight: '2.375rem' }],
        '4xl':  ['2.25rem',   { lineHeight: '2.75rem'  }],
        '5xl':  ['3rem',      { lineHeight: '1'        }],
      },
      spacing: {
        '4.5': '1.125rem',
        '18':  '4.5rem',
        '22':  '5.5rem',
      },
      borderRadius: {
        'sm':  '4px',
        'md':  '6px',
        'lg':  '8px',
        'xl':  '8px',
        '2xl': '10px',
        '3xl': '12px',
      },
      boxShadow: {
        'xs':      '0 1px 2px 0 rgba(0,0,0,0.05)',
        'sm':      '0 1px 3px 0 rgba(0,0,0,0.07), 0 1px 2px -1px rgba(0,0,0,0.06)',
        'md':      '0 4px 6px -1px rgba(0,0,0,0.07), 0 2px 4px -2px rgba(0,0,0,0.05)',
        'lg':      '0 10px 15px -3px rgba(0,0,0,0.08), 0 4px 6px -4px rgba(0,0,0,0.05)',
        'xl':      '0 20px 25px -5px rgba(0,0,0,0.10), 0 8px 10px -6px rgba(0,0,0,0.04)',
        '2xl':     '0 25px 50px -12px rgba(0,0,0,0.25)',
        'card':    '0 1px 3px 0 rgba(0,0,0,0.06), 0 1px 2px -1px rgba(0,0,0,0.04)',
        'card-lg': '0 4px 8px -2px rgba(0,0,0,0.08), 0 2px 4px -2px rgba(0,0,0,0.04)',
        'card-xl': '0 12px 32px -4px rgba(0,0,0,0.12), 0 4px 8px -2px rgba(0,0,0,0.06)',
        'inner':   'inset 0 2px 4px 0 rgba(0,0,0,0.05)',
        'none':    'none',
      },
      transitionDuration: {
        '150': '150ms',
        '200': '200ms',
        '250': '250ms',
      },
      transitionTimingFunction: {
        'spring': 'cubic-bezier(0.16, 1, 0.3, 1)',
      },
    },
  },
  plugins: [],
};
