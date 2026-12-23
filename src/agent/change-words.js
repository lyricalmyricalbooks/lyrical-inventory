// The small readers every change shares (change-rules.js, bank-rules.js, settings-rules.js): what the AI wrote, made safe
// and plain, and how a card words an old value beside a new one. Pure.
import { fmt, getSym, roundCents } from '../lib/money.js';

export const text = (v, max = 120) => String(v ?? '').replace(/[\u0000-\u001F\u007F\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]+/g, ' ').trim().slice(0, max);
/** An address, an email or a phone number has no place in what the AI wrote. */
const PRIVATE = /[^\s@]+@[^\s@]+\.[^\s@]+|\+?\d[\d\s().-]{8,}\d/g;
export const words = (v, max) => text(String(v ?? '').replace(PRIVATE, ''), max);
export const key = (v) => text(v).toLowerCase().replace(/[’‘]/g, "'").replace(/\s+/g, ' ');
export const day = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) && !Number.isNaN(Date.parse(v)) ? String(v) : '');
export const given = (v) => v !== null && v !== undefined && v !== '' && Number.isFinite(Number(v));
export const money = (v) => (given(v) && Number(v) > 0 ? roundCents(Number(v)) : null);
export const shortDay = (d) => (d ? new Date(`${String(d).slice(0, 10)}T12:00:00`).toLocaleDateString('en-CA', { month: 'short', day: 'numeric', year: 'numeric' }).replace('.', '') : 'no date');
export const cash = (n, code) => fmt(n, getSym(code || 'CAD'));
export const change = (label, was, now) => (String(was ?? '') === String(now ?? '') ? '' : `${label} ${was === '' || was == null ? 'none' : was} to ${now === '' ? 'none' : now}`);
export const STOP = (stop) => ({ stop });
