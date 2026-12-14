// iCalendar (RFC 5545 / iTIP RFC 5546) generation for meeting invites.
//
// The one rule that keeps calendars tidy: a meeting keeps the same UID for its
// whole life. Sending a REQUEST with the same UID and a higher SEQUENCE makes
// calendar apps *move* the existing entry instead of adding a second one, and
// a CANCEL with that UID removes it.

const { TIME_ZONE, DEFAULT_TIME, pad2 } = require('./dates');

function escapeText(value) {
  return String(value == null ? '' : value)
    .replace(/\\/g, '\\\\')
    .replace(/\r?\n/g, '\\n')
    .replace(/,/g, '\\,')
    .replace(/;/g, '\\;');
}

// Lines must be at most 75 octets; longer ones continue on the next line
// after a single space.
function foldLine(line) {
  if (Buffer.byteLength(line, 'utf8') <= 75) return line;
  const parts = [];
  let current = '';
  let bytes = 0;
  for (const ch of line) {
    const size = Buffer.byteLength(ch, 'utf8');
    const limit = parts.length === 0 ? 75 : 74; // continuation lines start with a space
    if (bytes + size > limit) {
      parts.push(current);
      current = '';
      bytes = 0;
    }
    current += ch;
    bytes += size;
  }
  parts.push(current);
  return parts.join('\r\n ');
}

function localStamp(dateStr, timeStr, addMinutes = 0) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const [hh, mm] = (timeStr || DEFAULT_TIME).split(':').map(Number);
  // Wall-clock arithmetic (rolls over midnight correctly).
  const t = new Date(Date.UTC(y, m - 1, d, hh, mm + addMinutes));
  return `${t.getUTCFullYear()}${pad2(t.getUTCMonth() + 1)}${pad2(t.getUTCDate())}` +
         `T${pad2(t.getUTCHours())}${pad2(t.getUTCMinutes())}00`;
}

function utcStamp(date = new Date()) {
  return date.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
}

function uidForMeeting(meetingId) {
  return `${meetingId}@biospec-meeting-scheduler`;
}

const VTIMEZONE_BERLIN = [
  'BEGIN:VTIMEZONE',
  `TZID:${TIME_ZONE}`,
  `X-LIC-LOCATION:${TIME_ZONE}`,
  'BEGIN:DAYLIGHT',
  'TZOFFSETFROM:+0100',
  'TZOFFSETTO:+0200',
  'TZNAME:CEST',
  'DTSTART:19700329T020000',
  'RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=-1SU',
  'END:DAYLIGHT',
  'BEGIN:STANDARD',
  'TZOFFSETFROM:+0200',
  'TZOFFSETTO:+0100',
  'TZNAME:CET',
  'DTSTART:19701025T030000',
  'RRULE:FREQ=YEARLY;BYMONTH=10;BYDAY=-1SU',
  'END:STANDARD',
  'END:VTIMEZONE'
];

/**
 * @param {object} o
 * @param {'REQUEST'|'CANCEL'} o.method
 * @param {string} o.meetingId   stable id of the meeting
 * @param {string} o.date        YYYY-MM-DD
 * @param {string} o.time        HH:MM
 * @param {number} o.sequence
 * @param {number} o.durationMinutes
 * @param {string} o.summary
 * @param {string} o.description
 * @param {string} o.location
 * @param {string} [o.url]
 * @param {{name: string, email: string}} o.organizer
 * @param {{name?: string, email: string}[]} o.attendees
 */
function buildIcs(o) {
  const cancel = o.method === 'CANCEL';
  const lines = [
    'BEGIN:VCALENDAR',
    'PRODID:-//Biospec Group//Meeting Scheduler//EN',
    'VERSION:2.0',
    'CALSCALE:GREGORIAN',
    `METHOD:${cancel ? 'CANCEL' : 'REQUEST'}`,
    ...VTIMEZONE_BERLIN,
    'BEGIN:VEVENT',
    `UID:${uidForMeeting(o.meetingId)}`,
    `SEQUENCE:${o.sequence || 0}`,
    `DTSTAMP:${utcStamp()}`,
    `DTSTART;TZID=${TIME_ZONE}:${localStamp(o.date, o.time)}`,
    `DTEND;TZID=${TIME_ZONE}:${localStamp(o.date, o.time, o.durationMinutes)}`,
    `SUMMARY:${escapeText(o.summary)}`,
    `DESCRIPTION:${escapeText(o.description)}`,
    `LOCATION:${escapeText(o.location)}`,
    ...(o.url ? [`URL:${o.url}`] : []),
    `ORGANIZER;CN=${escapeText(o.organizer.name)}:mailto:${o.organizer.email}`,
    // RSVP=FALSE: people get the entry in their calendar without 30 accept/decline
    // mails flowing back to the sender address.
    ...o.attendees.map((a) =>
      `ATTENDEE;CUTYPE=INDIVIDUAL;ROLE=REQ-PARTICIPANT;PARTSTAT=NEEDS-ACTION;RSVP=FALSE;CN="${String(a.name || a.email).replace(/"/g, "'")}":mailto:${a.email}`),
    `STATUS:${cancel ? 'CANCELLED' : 'CONFIRMED'}`,
    'TRANSP:OPAQUE',
    'END:VEVENT',
    'END:VCALENDAR'
  ];
  return lines.map(foldLine).join('\r\n') + '\r\n';
}

module.exports = { buildIcs, uidForMeeting };
