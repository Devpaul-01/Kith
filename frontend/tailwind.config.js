/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html','./src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        primary:  { DEFAULT:'#2563EB', hover:'#1D4ED8', light:'#DBEAFE' },
        text:     { primary:'#0F172A', secondary:'#475569' },
        border:   '#E2E8F0',
        surface:  { page:'#F8FAFC', card:'#FFFFFF' },
        // DEFAULT is for fills, bars and borders; `text` is the shade that passes AA as small text.
        success:  { DEFAULT:'#22C55E', text:'#15803D' },
        warning:  { DEFAULT:'#F59E0B', text:'#B45309' },
        danger:   { DEFAULT:'#EF4444', text:'#B91C1C' },
        accent:'#7C3AED',
      },
      fontFamily: { sans: ['Plus Jakarta Sans','system-ui','sans-serif'] },
      boxShadow: {
        card: '0 1px 3px 0 rgb(0 0 0/0.07),0 1px 2px -1px rgb(0 0 0/0.07)',
        'card-hover': '0 4px 12px 0 rgb(0 0 0/0.10)',
        dropdown: '0 10px 40px -4px rgb(0 0 0/0.12)',
      },
      // Motion answers a person's action: short, and never looping. See index.css for reduced motion.
      keyframes: {
        'fade-in': { from: { opacity: '0' }, to: { opacity: '1' } },
        'fade-out': { from: { opacity: '1' }, to: { opacity: '0' } },
        'dialog-in': { from: { opacity: '0', transform: 'translate(-50%,-48%) scale(0.97)' }, to: { opacity: '1', transform: 'translate(-50%,-50%) scale(1)' } },
        'dialog-out': { from: { opacity: '1', transform: 'translate(-50%,-50%) scale(1)' }, to: { opacity: '0', transform: 'translate(-50%,-49%) scale(0.98)' } },
      },
      animation: {
        'fade-in': 'fade-in 180ms ease-out',
        'fade-out': 'fade-out 130ms ease-in',
        'dialog-in': 'dialog-in 200ms cubic-bezier(0.16,1,0.3,1)',
        'dialog-out': 'dialog-out 130ms ease-in',
      },
    },
  },
  plugins: [],
};
