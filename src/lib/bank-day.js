/** A date as the bank screens say it: "Dec 18", with the year only when it isn't this one. */
export function bankDay(iso, now = new Date()) {
  const day = String(iso || '').slice(0, 10);
  const t = new Date(`${day}T12:00:00`);
  if (Number.isNaN(t.getTime())) return String(iso || '');
  return t.toLocaleDateString('en-CA', { month: 'short', day: 'numeric', ...(t.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }) });
}
