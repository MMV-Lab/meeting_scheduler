// Date helpers. Meeting dates are plain "YYYY-MM-DD" strings and times are
// "HH:MM" strings, both meaning wall-clock time in the group's time zone.
// All arithmetic is done on the strings via UTC so results never depend on the
// time zone of the machine running the server (Vercel runs in UTC, laptops don't).

const TIME_ZONE = 'Europe/Berlin';
const DEFAULT_TIME = '09:00';
const MS_PER_DAY = 86400000;

function pad2(n) { return String(n).padStart(2, '0'); }

function toUTC(ymd) {
  const [y, m, d] = ymd.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d));
}

function fromUTC(date) {
  return `${date.getUTCFullYear()}-${pad2(date.getUTCMonth() + 1)}-${pad2(date.getUTCDate())}`;
}

function isValidDate(ymd) {
  if (typeof ymd !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(ymd)) return false;
  return fromUTC(toUTC(ymd)) === ymd; // rejects e.g. 2026-02-31
}

function isValidTime(hhmm) {
  return typeof hhmm === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(hhmm);
}

// Today's date in the group's time zone.
function today() {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit'
  }).format(new Date());
}

function addDays(ymd, days) {
  return fromUTC(new Date(toUTC(ymd).getTime() + days * MS_PER_DAY));
}

function weekday(ymd) { return toUTC(ymd).getUTCDay(); } // 0 = Sunday

// Snap to the Monday of that week (Sunday moves forward one day).
function alignToMonday(ymd) {
  const day = weekday(ymd);
  return addDays(ymd, day === 0 ? 1 : 1 - day);
}

// First Monday strictly after the given date.
function nextMondayAfter(ymd) {
  const day = weekday(ymd);
  return addDays(ymd, ((8 - day) % 7) || 7);
}

// "Mon, 11 Jan 2027"
function formatDate(ymd) {
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short', year: 'numeric'
  }).format(toUTC(ymd));
}

function formatDateTime(ymd, hhmm) {
  return `${formatDate(ymd)}, ${hhmm || DEFAULT_TIME}`;
}

module.exports = {
  TIME_ZONE, DEFAULT_TIME, pad2, isValidDate, isValidTime, today, addDays, weekday,
  alignToMonday, nextMondayAfter, formatDate, formatDateTime
};
