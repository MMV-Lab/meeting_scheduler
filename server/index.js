require('dotenv').config();

const express = require('express');
const crypto = require('crypto');
const path = require('path');

const { loadState, saveKey, acquireLock, releaseLock, isKVConfigured } = require('./persistence');
const dates = require('./dates');
const { DEFAULT_TIME } = dates;
const { buildIcs } = require('./ics');
const mailer = require('./mailer');
const emails = require('./emails');

const app = express();
const PORT = process.env.PORT || 3001;

app.use(express.json({ limit: '200kb' }));
app.use(express.static(path.join(__dirname, '../build')));

// ---------------------------------------------------------------------------
// Configuration
// ---------------------------------------------------------------------------
const USER_PASSCODE = process.env.USER_PASSCODE || process.env.PASSCODE;
const ADMIN_PASSCODE = process.env.ADMIN_PASSCODE;
const CRON_SECRET = process.env.CRON_SECRET;
const ZOOM_LINK = (process.env.GROUP_ZOOM_LINK || '').trim();
const SCHEDULE_REPORT_EMAIL = (process.env.SCHEDULE_REPORT_EMAIL || '').trim();
const MEETING_DURATION_MINUTES = Number(process.env.MEETING_DURATION_MINUTES) || 120;
const MAX_INVITES_PER_REQUEST = 10;

if (!USER_PASSCODE) console.warn('[Config] USER_PASSCODE is not set — regular users cannot log in.');
if (!ADMIN_PASSCODE) console.warn('[Config] ADMIN_PASSCODE is not set — admin features are disabled.');
if (!mailer.isConfigured()) console.warn('[Config] Brevo SMTP is not configured — emails will fail until it is.');
if (!mailer.ADMIN_EMAIL) console.warn('[Config] ADMIN_EMAIL is not set — no admin CC and no test mode.');
if (mailer.DRY_RUN) console.warn('[Config] EMAIL_DRY_RUN is on — emails are logged, not sent.');

// Used only the very first time the app runs against empty storage.
const SAMPLE_MEMBERS = [
  { name: 'Dr. Alexandra Martinez', email: 'a.martinez@biospec.edu' },
  { name: 'Prof. Benjamin Wong', email: 'b.wong@biospec.edu' },
  { name: 'Dr. Cassandra Patel', email: 'c.patel@biospec.edu' },
  { name: "Prof. Daniel O'Connor", email: 'd.oconnor@biospec.edu' },
  { name: 'Dr. Elena Rodriguez', email: 'e.rodriguez@biospec.edu' },
  { name: 'Prof. Franklin Zhang', email: 'f.zhang@biospec.edu' },
  { name: 'Dr. Gabriella Silva', email: 'g.silva@biospec.edu' },
  { name: 'Prof. Harrison Taylor', email: 'h.taylor@biospec.edu' },
  { name: 'Dr. Isabella Kim', email: 'i.kim@biospec.edu' },
  { name: 'Prof. Jackson Williams', email: 'j.williams@biospec.edu' }
];

// ---------------------------------------------------------------------------
// Authentication
// ---------------------------------------------------------------------------
class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

// Constant-time comparison. An unset or empty secret never matches anything
// (previously an unset ADMIN_PASSCODE matched a request that sent no passcode).
function safeEqual(supplied, secret) {
  if (typeof supplied !== 'string' || typeof secret !== 'string' || !supplied || !secret) return false;
  const a = crypto.createHash('sha256').update(supplied).digest();
  const b = crypto.createHash('sha256').update(secret).digest();
  return crypto.timingSafeEqual(a, b);
}

function suppliedPasscode(req) {
  const body = req.body || {};
  return req.get('x-passcode') || body.adminPasscode || body.passcode || null;
}

function roleOf(req) {
  const passcode = suppliedPasscode(req);
  if (safeEqual(passcode, ADMIN_PASSCODE)) return 'admin';
  if (safeEqual(passcode, USER_PASSCODE)) return 'user';
  return null;
}

function requireUser(req, res, next) {
  req.role = roleOf(req);
  if (!req.role) return res.status(401).json({ success: false, message: 'Please log in again.' });
  next();
}

function requireAdmin(req, res, next) {
  req.role = roleOf(req);
  if (req.role !== 'admin') return res.status(403).json({ success: false, message: 'Admin access required' });
  next();
}

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------
// State is loaded from storage for every request instead of being cached in
// memory: on Vercel several server instances run side by side, and a cached
// copy in one of them would be stale (and would overwrite newer data on save).

function newMeetingId() {
  return `m_${crypto.randomBytes(6).toString('hex')}`;
}

const timeOf = (meeting) => meeting.time || DEFAULT_TIME;
const presentersKey = (meeting) => [meeting.presenter1, meeting.presenter2].filter(Boolean).sort().join(' | ');
const byDate = (a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0);

function shuffle(list) {
  const out = [...list];
  for (let i = out.length - 1; i > 0; i--) {
    const j = crypto.randomInt(i + 1);
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

// One round: every non-observer presents once, two per meeting, every two weeks.
function generateSchedule(members, startDate) {
  const presenters = shuffle(members.filter((m) => !m.isObserver));
  const schedule = [];
  for (let i = 0; i < presenters.length; i += 2) {
    const second = presenters[i + 1] || null;
    schedule.push({
      id: newMeetingId(),
      date: dates.addDays(startDate, (i / 2) * 14),
      time: DEFAULT_TIME,
      presenter1: presenters[i].name,
      presenter1Email: presenters[i].email,
      presenter2: second ? second.name : null,
      presenter2Email: second ? second.email : null
    });
  }
  return schedule;
}

function cleanMember(member) {
  return { name: String(member.name).trim(), email: String(member.email).trim(), isObserver: !!member.isObserver };
}

async function getState() {
  const raw = await loadState();
  const today = dates.today();
  const dirty = new Set();

  let members = raw.members;
  if (!Array.isArray(members)) {
    console.log('[State] No members in storage yet — seeding sample members');
    members = SAMPLE_MEMBERS.map(cleanMember);
    dirty.add('members');
  }

  let schedule = raw.schedule;
  if (!Array.isArray(schedule)) {
    console.log('[State] No schedule in storage yet — generating the first round');
    schedule = generateSchedule(members, dates.nextMondayAfter(today));
    dirty.add('schedule');
  } else {
    const before = JSON.stringify(schedule);
    schedule = schedule
      .filter((m) => m && dates.isValidDate(m.date) && m.date >= today) // drop past meetings
      .map((m) => ({
        ...m,
        id: m.id || newMeetingId(), // meetings created before invites existed
        presenter1: m.presenter1 && m.presenter1 !== 'TBD' ? m.presenter1 : null,
        presenter2: m.presenter2 && m.presenter2 !== 'TBD' ? m.presenter2 : null
      }))
      .sort(byDate);
    if (JSON.stringify(schedule) !== before) dirty.add('schedule');
  }

  let cancellations = Array.isArray(raw.cancellations) ? raw.cancellations : [];
  const liveCancellations = cancellations.filter((c) => c && c.date >= today); // past events need no cancelling
  if (liveCancellations.length !== cancellations.length) dirty.add('cancellations');
  cancellations = liveCancellations;

  const state = { members, schedule, cancellations, today };
  if (dirty.size) await save(state, [...dirty]);
  return state;
}

async function save(state, keys) {
  state.schedule.sort(byDate);
  await Promise.all(keys.map((key) => saveKey(key, state[key])));
}

// Requests are handled one at a time per server instance so two edits cannot
// interleave between load and save.
let queue = Promise.resolve();
function serialized(task) {
  const run = queue.then(task, task);
  queue = run.catch(() => {});
  return run;
}

// Wraps a handler: loads fresh state, and turns thrown errors into JSON
// responses. If saving fails the client is told so — it is never reported
// as success.
function route(handler) {
  return (req, res) => serialized(async () => {
    let state;
    try {
      state = await getState();
    } catch (error) {
      console.error('[State] Failed to load from storage:', error);
      return res.status(503).json({
        success: false,
        message: 'Storage is temporarily unavailable. Nothing was changed — please try again in a moment.'
      });
    }
    try {
      await handler(req, res, state);
    } catch (error) {
      if (!(error instanceof HttpError) && !(error instanceof mailer.MailError)) {
        console.error(`[${req.method} ${req.path}]`, error);
      }
      if (res.headersSent) return;
      if (error instanceof HttpError) return res.status(error.status).json({ success: false, message: error.message });
      if (error instanceof mailer.MailError) return res.status(400).json({ success: false, message: error.message });
      res.status(500).json({ success: false, message: `Something went wrong: ${error.message}` });
    }
  });
}

// ---------------------------------------------------------------------------
// Calendar invite bookkeeping
// ---------------------------------------------------------------------------
// meeting.invite = { sentAt, date, time, seq, presenters } describes the invite
// the group currently has in their calendars (absent = never sent).

function inviteStatus(meeting) {
  const invite = meeting.invite;
  if (!invite) return 'not_sent';
  if (invite.date !== meeting.date || invite.time !== timeOf(meeting)) return 'outdated';
  if (invite.presenters !== presentersKey(meeting)) return 'presenters_changed';
  return 'sent';
}

// Sequence number for the next invite: goes up only when date/time changed.
function nextInviteSeq(meeting) {
  if (!meeting.invite) return 0;
  return meeting.invite.seq + (inviteStatus(meeting) === 'outdated' ? 1 : 0);
}

function markInviteSent(meeting, seq) {
  meeting.invite = {
    sentAt: new Date().toISOString(),
    date: meeting.date,
    time: timeOf(meeting),
    seq,
    presenters: presentersKey(meeting)
  };
}

// A meeting is leaving the schedule. If people have it in their calendars,
// remember that a cancellation still has to go out.
function queueCancellation(state, meeting, reason) {
  const invite = meeting.invite;
  if (!invite || invite.date < state.today) return false;
  state.cancellations.push({
    id: meeting.id,
    date: invite.date,
    time: invite.time,
    seq: invite.seq,
    presenters: invite.presenters,
    reason,
    removedAt: new Date().toISOString()
  });
  return true;
}

// Swap in a newly generated schedule. A new meeting landing on the date of an
// old one inherits its identity (so the calendar entry people already have
// stays valid); old meetings that disappear get a pending cancellation.
function replaceSchedule(state, newSchedule, reason) {
  const oldByDate = new Map(state.schedule.map((m) => [m.date, m]));
  for (const meeting of newSchedule) {
    const old = oldByDate.get(meeting.date);
    if (!old) continue;
    meeting.id = old.id;
    meeting.time = timeOf(old);
    if (old.invite) meeting.invite = old.invite;
    oldByDate.delete(meeting.date);
  }
  for (const old of oldByDate.values()) queueCancellation(state, old, reason);
  state.schedule = newSchedule;
}

function decorate(meeting) {
  return { ...meeting, inviteStatus: inviteStatus(meeting) };
}

function payload(req, state, extra = {}) {
  const body = { success: true, schedule: state.schedule.map(decorate), ...extra };
  if (req.role === 'admin') body.pendingCancellations = state.cancellations;
  return body;
}

// ---------------------------------------------------------------------------
// Email helpers
// ---------------------------------------------------------------------------
const memberEmails = (state) => state.members.map((m) => m.email);

function describeAudience(state) {
  const { to, cc } = mailer.resolveRecipients(memberEmails(state), false);
  return `${to.length} member${to.length === 1 ? '' : 's'} (To)${cc.length ? ` + ${cc[0]} (Cc)` : ''}`;
}

function presenterEmails(state, meeting) {
  return ['presenter1', 'presenter2'].map((slot) => {
    if (!meeting[slot]) return null;
    const member = state.members.find((m) => m.name === meeting[slot]);
    return member ? member.email : meeting[`${slot}Email`];
  }).filter(Boolean);
}

// The calendar event always lists the whole group (plus the admin), whoever
// the email itself goes to — so a test invite is identical to the real one.
function meetingIcs(state, { method, id, date, time, seq, presenters }) {
  const attendees = [];
  const seen = new Set();
  for (const person of [...state.members, { name: 'Admin', email: mailer.ADMIN_EMAIL }]) {
    if (!mailer.isValidEmail(person.email) || seen.has(person.email.toLowerCase())) continue;
    seen.add(person.email.toLowerCase());
    attendees.push({ name: person.name, email: person.email.trim() });
  }
  return {
    method,
    content: buildIcs({
      method,
      meetingId: id,
      date,
      time,
      sequence: seq,
      durationMinutes: MEETING_DURATION_MINUTES,
      summary: `${emails.GROUP} Meeting`,
      description: `${emails.GROUP} meeting.\nPresenters: ${presenters}\nZoom link: ${ZOOM_LINK || 'Not configured'}`,
      location: ZOOM_LINK || 'Zoom',
      url: ZOOM_LINK || undefined,
      organizer: { name: emails.GROUP, email: mailer.FROM_EMAIL || 'noreply@example.com' },
      attendees
    })
  };
}

// Send (or re-send) the invite for one meeting.
// Returns the kind of invite that went out: 'new' | 'update' | 'resend'.
async function sendMeetingInvite(state, meeting, testMode) {
  const status = inviteStatus(meeting);
  const kind = status === 'not_sent' ? 'new' : status === 'outdated' ? 'update' : 'resend';
  const seq = nextInviteSeq(meeting);
  const recipients = mailer.resolveRecipients(memberEmails(state), testMode);
  let email = emails.inviteEmail({ kind, meeting, previous: meeting.invite, zoomLink: ZOOM_LINK });
  if (testMode) email = emails.asTest(email, describeAudience(state));
  await mailer.send({
    ...recipients,
    ...email,
    ics: meetingIcs(state, {
      method: 'REQUEST', id: meeting.id, date: meeting.date, time: timeOf(meeting), seq,
      presenters: emails.presenterNames(meeting)
    })
  });
  if (!testMode) markInviteSent(meeting, seq);
  return kind;
}

async function sendCancellation(state, cancellation, testMode) {
  const recipients = mailer.resolveRecipients(memberEmails(state), testMode);
  let email = emails.inviteEmail({ kind: 'cancel', meeting: cancellation, zoomLink: ZOOM_LINK });
  if (testMode) email = emails.asTest(email, describeAudience(state));
  await mailer.send({
    ...recipients,
    ...email,
    ics: meetingIcs(state, {
      method: 'CANCEL', id: cancellation.id, date: cancellation.date, time: cancellation.time,
      seq: cancellation.seq + 1, presenters: cancellation.presenters || 'n/a'
    })
  });
  if (!testMode) state.cancellations = state.cancellations.filter((c) => c !== cancellation);
}

// Reminder about one meeting.
// audience: 'everyone' (all members To, admin Cc) | 'presenters' (presenters To, admin Cc) | 'admin'
async function sendReminder(state, meeting, audience) {
  const forPresenters = audience === 'presenters';
  const recipients = audience === 'admin'
    ? mailer.resolveRecipients([], true)
    : mailer.resolveRecipients(forPresenters ? presenterEmails(state, meeting) : memberEmails(state), false);
  const build = forPresenters ? emails.presenterReminderEmail : emails.meetingReminderEmail;
  const seq = nextInviteSeq(meeting);
  await mailer.send({
    ...recipients,
    ...build({ meeting, zoomLink: ZOOM_LINK }),
    ics: meetingIcs(state, {
      method: 'REQUEST', id: meeting.id, date: meeting.date, time: timeOf(meeting), seq,
      presenters: emails.presenterNames(meeting)
    })
  });
  // A reminder to everyone carries the invite, so it also counts as the
  // invite (or its update) having been sent.
  if (audience === 'everyone') {
    markInviteSent(meeting, seq);
    await save(state, ['schedule']);
  }
  return recipients;
}

// ---------------------------------------------------------------------------
// Weekly reminder job (Vercel Cron, Fridays)
// ---------------------------------------------------------------------------
async function runWeeklyCheck(state) {
  const today = state.today;
  const nextMonday = dates.nextMondayAfter(today);
  const inWeekOf = (monday) => state.schedule.find((m) => m.date >= monday && m.date <= dates.addDays(monday, 6));
  console.log(`[Weekly] Today ${today}; next week starts ${nextMonday}; ${state.schedule.length} upcoming meetings`);

  // One run per week: Vercel may retry a cron invocation, and that must not
  // send the reminders twice.
  const lockKey = `cron-lock:${dates.alignToMonday(today)}`;
  const firstRunThisWeek = await acquireLock(lockKey, 6 * 86400);
  const summary = { reminder: 'none', extended: 0 };

  if (!firstRunThisWeek) {
    console.log(`[Weekly] ${lockKey} already taken — reminders were already sent this week`);
    summary.reminder = 'skipped (already ran this week)';
  } else {
    try {
      // Any day of next week counts, not only Monday (meetings can be moved).
      const meetingNextWeek = inWeekOf(nextMonday);
      const meetingWeekAfter = inWeekOf(dates.addDays(nextMonday, 7));
      if (meetingNextWeek) {
        await sendReminder(state, meetingNextWeek, 'everyone');
        summary.reminder = `everyone, for ${meetingNextWeek.date}`;
      } else if (meetingWeekAfter && presenterEmails(state, meetingWeekAfter).length) {
        await sendReminder(state, meetingWeekAfter, 'presenters');
        summary.reminder = `presenters, for ${meetingWeekAfter.date}`;
      }
    } catch (error) {
      // Let a retry (or a manual run) try again instead of losing the week.
      await releaseLock(lockKey).catch(() => {});
      throw error;
    }
    if (SCHEDULE_REPORT_EMAIL) {
      try {
        await mailer.send({
          to: [SCHEDULE_REPORT_EMAIL],
          subject: 'Biospec Full Schedule (Weekly Report)',
          text: emails.scheduleReportText(state.schedule)
        });
      } catch (error) {
        console.warn('[Weekly] Failed to send the schedule report:', error.message);
      }
    }
  }

  // Start a new round when the schedule is running low.
  if (state.schedule.length > 0 && state.schedule.length < 5) {
    const lastDate = state.schedule[state.schedule.length - 1].date;
    const round = generateSchedule(state.members, dates.alignToMonday(dates.addDays(lastDate, 14)));
    state.schedule.push(...round);
    await save(state, ['schedule']);
    summary.extended = round.length;
    console.log(`[Weekly] Fewer than 5 meetings left — added a new round of ${round.length}`);
  }
  console.log('[Weekly] Done:', summary);
  return summary;
}

// ---------------------------------------------------------------------------
// Routes: everyone
// ---------------------------------------------------------------------------
app.post('/api/login', (req, res) => {
  const passcode = req.body && req.body.passcode;
  if (safeEqual(passcode, ADMIN_PASSCODE)) return res.json({ success: true, message: 'Admin login successful', userType: 'admin' });
  if (safeEqual(passcode, USER_PASSCODE)) return res.json({ success: true, message: 'Login successful', userType: 'user' });
  res.status(401).json({ success: false, message: 'Invalid passcode' });
});

app.get('/api/health', (req, res) => {
  res.json({ ok: true, now: new Date().toISOString() });
});

const noStore = (req, res, next) => {
  res.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  next();
};

app.get('/api/schedule', noStore, requireUser, route(async (req, res, state) => {
  res.json(state.schedule.map(decorate));
}));

app.get('/api/members', noStore, requireUser, route(async (req, res, state) => {
  res.json(state.members);
}));

function findMeeting(state, date) {
  const meeting = state.schedule.find((m) => m.date === date);
  if (!meeting) throw new HttpError(404, 'Meeting date not found');
  return meeting;
}

app.post('/api/swap-presenters', requireUser, route(async (req, res, state) => {
  const { date1, presenter1, date2, presenter2 } = req.body;
  if (!date1 || !date2 || !presenter1 || !presenter2) {
    throw new HttpError(400, 'Pick a date and a presenter for both meetings.');
  }
  const meeting1 = findMeeting(state, date1);
  const meeting2 = findMeeting(state, date2);
  const slotOf = (meeting, name) => (meeting.presenter1 === name ? 'presenter1' : meeting.presenter2 === name ? 'presenter2' : null);
  const slot1 = slotOf(meeting1, presenter1);
  const slot2 = slotOf(meeting2, presenter2);
  if (!slot1) throw new HttpError(400, `${presenter1} is not presenting on ${date1}`);
  if (!slot2) throw new HttpError(400, `${presenter2} is not presenting on ${date2}`);

  const swapped = [meeting1[slot1], meeting1[`${slot1}Email`]];
  meeting1[slot1] = meeting2[slot2];
  meeting1[`${slot1}Email`] = meeting2[`${slot2}Email`];
  [meeting2[slot2], meeting2[`${slot2}Email`]] = swapped;
  await save(state, ['schedule']);

  // Tell the admin when a regular user changes the line-up.
  if (req.role !== 'admin' && mailer.ADMIN_EMAIL && mailer.isConfigured()) {
    const line = (m) => `${m.date} ${timeOf(m)} - ${[m.presenter1, m.presenter2].filter(Boolean).join(', ') || 'TBD'}`;
    try {
      await mailer.send({
        to: [mailer.ADMIN_EMAIL],
        subject: 'Biospec Swap Notification',
        text: [
          'A presenter swap was made by a regular user.', '',
          `First selection: ${presenter1} on ${date1}`,
          `Second selection: ${presenter2} on ${date2}`, '',
          'Updated meetings:', line(meeting1), line(meeting2)
        ].join('\n')
      });
    } catch (error) {
      console.warn('[Email] Failed to send swap notification:', error.message);
    }
  }
  res.json(payload(req, state));
}));

app.post('/api/skip-meeting', requireUser, route(async (req, res, state) => {
  const skipped = findMeeting(state, req.body.date);
  const index = state.schedule.indexOf(skipped);
  const lineUp = (m) => ({
    presenter1: m.presenter1, presenter1Email: m.presenter1Email,
    presenter2: m.presenter2, presenter2Email: m.presenter2Email
  });

  // The date is dropped; its presenters take the next slot, pushing everyone
  // after them one slot later. Each date keeps its own time.
  state.schedule.splice(index, 1);
  const cancellationQueued = queueCancellation(state, skipped, 'skipped');
  let carry = lineUp(skipped);
  for (let i = index; i < state.schedule.length; i++) {
    const next = lineUp(state.schedule[i]);
    Object.assign(state.schedule[i], carry);
    carry = next;
  }
  const lastDate = state.schedule.length ? state.schedule[state.schedule.length - 1].date : skipped.date;
  state.schedule.push({
    id: newMeetingId(),
    date: dates.alignToMonday(dates.addDays(lastDate, 14)),
    time: DEFAULT_TIME,
    ...carry
  });

  await save(state, ['schedule', 'cancellations']);
  res.json(payload(req, state, { cancellationQueued }));
}));

app.post('/api/change-date', requireUser, route(async (req, res, state) => {
  const { oldDate, newDate, applyToFollowing } = req.body;
  if (!dates.isValidDate(newDate)) throw new HttpError(400, 'Please pick a valid date.');
  if (newDate < state.today) throw new HttpError(400, 'The new date is in the past.');
  const meeting = findMeeting(state, oldDate);
  const index = state.schedule.indexOf(meeting);
  const cascade = applyToFollowing !== false;

  // Work out all new dates first so nothing is changed if the result is invalid.
  const newDates = state.schedule.map((m) => m.date);
  newDates[index] = newDate;
  if (cascade) {
    // Following meetings return to Mondays, two weeks apart.
    for (let i = index + 1; i < newDates.length; i++) {
      newDates[i] = dates.alignToMonday(dates.addDays(newDates[i - 1], 14));
    }
  }
  if (new Set(newDates).size !== newDates.length) {
    throw new HttpError(400, 'Another meeting is already scheduled on that date.');
  }
  state.schedule.forEach((m, i) => { m.date = newDates[i]; });
  await save(state, ['schedule']);
  res.json(payload(req, state, { applyToFollowing: cascade }));
}));

// ---------------------------------------------------------------------------
// Routes: admin — schedule
// ---------------------------------------------------------------------------
app.post('/api/change-time', requireAdmin, route(async (req, res, state) => {
  const meeting = findMeeting(state, req.body.date);
  const newTime = String(req.body.newTime || '').padStart(5, '0');
  if (!dates.isValidTime(newTime)) throw new HttpError(400, 'Invalid time format. Use HH:MM (e.g., 09:00, 14:30)');
  meeting.time = newTime;
  await save(state, ['schedule']);
  res.json(payload(req, state));
}));

function parseSlot(slot) {
  if (slot !== 'presenter1' && slot !== 'presenter2') throw new HttpError(400, 'slot must be presenter1 or presenter2');
  return slot;
}

app.post('/api/admin/remove-presenter', requireAdmin, route(async (req, res, state) => {
  const slot = parseSlot(req.body.slot);
  const meeting = findMeeting(state, req.body.date);
  meeting[slot] = null;
  meeting[`${slot}Email`] = null;
  await save(state, ['schedule']);
  res.json(payload(req, state));
}));

app.post('/api/admin/assign-presenter', requireAdmin, route(async (req, res, state) => {
  const slot = parseSlot(req.body.slot);
  const meeting = findMeeting(state, req.body.date);
  const member = state.members.find((m) => m.name === req.body.memberName);
  if (!member) throw new HttpError(404, 'Member not found');
  if (member.isObserver) throw new HttpError(400, 'Observer members cannot be assigned as presenters');
  meeting[slot] = member.name;
  meeting[`${slot}Email`] = member.email;
  await save(state, ['schedule']);
  res.json(payload(req, state));
}));

app.post('/api/admin/delete-meeting', requireAdmin, route(async (req, res, state) => {
  const meeting = findMeeting(state, req.body.date);
  state.schedule = state.schedule.filter((m) => m !== meeting);
  const cancellationQueued = queueCancellation(state, meeting, 'deleted');
  await save(state, ['schedule', 'cancellations']);
  res.json(payload(req, state, { message: `Meeting on ${meeting.date} deleted`, cancellationQueued }));
}));

// Put members who are not on the schedule into empty slots, then add
// meetings at the end for whoever is left.
app.post('/api/admin/refill-schedule', requireAdmin, route(async (req, res, state) => {
  const scheduled = new Set(state.schedule.flatMap((m) => [m.presenter1, m.presenter2]).filter(Boolean));
  const waiting = state.members.filter((m) => !m.isObserver && !scheduled.has(m.name));

  for (const meeting of state.schedule) {
    for (const slot of ['presenter1', 'presenter2']) {
      if (!meeting[slot] && waiting.length) {
        const member = waiting.shift();
        meeting[slot] = member.name;
        meeting[`${slot}Email`] = member.email;
      }
    }
  }
  let date = state.schedule.length
    ? state.schedule[state.schedule.length - 1].date
    : dates.addDays(dates.nextMondayAfter(state.today), -14);
  while (waiting.length) {
    date = dates.alignToMonday(dates.addDays(date, 14));
    const first = waiting.shift();
    const second = waiting.shift() || null;
    state.schedule.push({
      id: newMeetingId(), date, time: DEFAULT_TIME,
      presenter1: first.name, presenter1Email: first.email,
      presenter2: second ? second.name : null, presenter2Email: second ? second.email : null
    });
  }
  await save(state, ['schedule']);
  res.json(payload(req, state));
}));

app.post('/api/admin/regenerate-schedule', requireAdmin, route(async (req, res, state) => {
  const startDate = req.body.startDate || dates.nextMondayAfter(state.today);
  if (!dates.isValidDate(startDate)) throw new HttpError(400, 'Invalid start date. Use YYYY-MM-DD');
  if (startDate < state.today) throw new HttpError(400, 'The start date is in the past.');
  replaceSchedule(state, generateSchedule(state.members, startDate), 'schedule regenerated');
  await save(state, ['schedule', 'cancellations']);
  res.json(payload(req, state, { message: 'Schedule regenerated successfully' }));
}));

// ---------------------------------------------------------------------------
// Routes: admin — members
// ---------------------------------------------------------------------------
function validateMember(member) {
  if (!member || typeof member.name !== 'string' || !member.name.trim() || typeof member.email !== 'string') {
    throw new HttpError(400, 'Each member needs a name and an email');
  }
  if (!mailer.isValidEmail(member.email)) throw new HttpError(400, `"${member.email}" is not a valid email address`);
  return cleanMember(member);
}

function clearFromSchedule(state, name) {
  for (const meeting of state.schedule) {
    for (const slot of ['presenter1', 'presenter2']) {
      if (meeting[slot] === name) {
        meeting[slot] = null;
        meeting[`${slot}Email`] = null;
      }
    }
  }
}

app.post('/api/admin/add-member', requireAdmin, route(async (req, res, state) => {
  const member = validateMember(req.body.member);
  const clash = state.members.some((m) => m.name === member.name || m.email.toLowerCase() === member.email.toLowerCase());
  if (clash) throw new HttpError(400, 'Member with same name or email already exists');
  state.members.push(member);
  await save(state, ['members']);
  res.json(payload(req, state, { members: state.members }));
}));

app.post('/api/admin/remove-member', requireAdmin, route(async (req, res, state) => {
  const { name } = req.body;
  if (!state.members.some((m) => m.name === name)) throw new HttpError(404, 'Member not found');
  state.members = state.members.filter((m) => m.name !== name);
  clearFromSchedule(state, name);
  await save(state, ['members', 'schedule']);
  res.json(payload(req, state, { members: state.members }));
}));

app.post('/api/admin/set-member-observer', requireAdmin, route(async (req, res, state) => {
  const { name, isObserver } = req.body;
  if (typeof isObserver !== 'boolean') throw new HttpError(400, 'isObserver must be true or false');
  const member = state.members.find((m) => m.name === name);
  if (!member) throw new HttpError(404, 'Member not found');
  member.isObserver = isObserver;
  if (isObserver) clearFromSchedule(state, name);
  await save(state, ['members', 'schedule']);
  res.json(payload(req, state, { members: state.members }));
}));

// Replace the whole member list and build a fresh schedule from it.
app.post('/api/admin/update-members', requireAdmin, route(async (req, res, state) => {
  const { members } = req.body;
  if (!Array.isArray(members) || members.length === 0) throw new HttpError(400, 'Invalid members data');
  const cleaned = members.map(validateMember);
  const emailsSeen = new Set(cleaned.map((m) => m.email.toLowerCase()));
  const namesSeen = new Set(cleaned.map((m) => m.name));
  if (emailsSeen.size !== cleaned.length || namesSeen.size !== cleaned.length) {
    throw new HttpError(400, 'Two members share the same name or email');
  }
  const startDate = state.schedule.length ? state.schedule[0].date : dates.nextMondayAfter(state.today);
  state.members = cleaned;
  replaceSchedule(state, generateSchedule(cleaned, startDate), 'schedule regenerated');
  await save(state, ['members', 'schedule', 'cancellations']);
  res.json(payload(req, state, { message: 'Members updated and schedule regenerated', members: state.members }));
}));

app.get('/api/admin/export-members', requireAdmin, route(async (req, res, state) => {
  res.json({ success: true, members: state.members, exportDate: new Date().toISOString() });
}));

app.get('/api/admin/schedule-full', requireAdmin, route(async (req, res, state) => {
  res.json({ success: true, schedule: state.schedule, exportDate: new Date().toISOString() });
}));

// ---------------------------------------------------------------------------
// Routes: admin — calendar invites and group email
// ---------------------------------------------------------------------------

// What the admin needs to know before sending: who receives group emails and
// which cancellations are waiting.
app.get('/api/admin/invite-status', noStore, requireAdmin, route(async (req, res, state) => {
  let recipients = { to: 0, cc: 0 };
  try {
    const resolved = mailer.resolveRecipients(memberEmails(state), false);
    recipients = { to: resolved.to.length, cc: resolved.cc.length };
  } catch (_) { /* no valid recipients yet */ }
  res.json({
    success: true,
    pendingCancellations: state.cancellations,
    recipients,
    adminEmail: mailer.ADMIN_EMAIL || null,
    emailConfigured: mailer.isConfigured(),
    dryRun: mailer.DRY_RUN,
    dailyLimit: mailer.DAILY_LIMIT
  });
}));

// Send calendar invites for the chosen meetings and/or pending cancellations.
// One email per meeting (a calendar invite can only carry one event), each to
// the whole group at once. testMode sends the identical emails to the admin
// only and records nothing.
app.post('/api/admin/send-invites', requireAdmin, route(async (req, res, state) => {
  const meetingIds = Array.isArray(req.body.meetingIds) ? req.body.meetingIds : [];
  const cancellationIds = Array.isArray(req.body.cancellationIds) ? req.body.cancellationIds : [];
  const testMode = req.body.testMode === true;
  const total = meetingIds.length + cancellationIds.length;
  if (total === 0) throw new HttpError(400, 'Select at least one meeting.');
  if (total > MAX_INVITES_PER_REQUEST) throw new HttpError(400, `Send at most ${MAX_INVITES_PER_REQUEST} invites per request.`);
  mailer.resolveRecipients(memberEmails(state), testMode); // fail early if nobody to send to

  const results = [];
  for (const id of meetingIds) {
    const meeting = state.schedule.find((m) => m.id === id);
    if (!meeting) {
      results.push({ id, type: 'invite', ok: false, error: 'Meeting no longer exists' });
      continue;
    }
    try {
      const kind = await sendMeetingInvite(state, meeting, testMode);
      // Saved after every email so an interruption never loses track of what was sent.
      if (!testMode) await save(state, ['schedule']);
      results.push({ id, type: 'invite', kind, date: meeting.date, ok: true });
    } catch (error) {
      console.error(`[Invites] Failed for meeting ${meeting.date}:`, error.message);
      results.push({ id, type: 'invite', date: meeting.date, ok: false, error: error.message });
    }
  }
  for (const id of cancellationIds) {
    const cancellation = state.cancellations.find((c) => c.id === id);
    if (!cancellation) {
      results.push({ id, type: 'cancellation', ok: false, error: 'Cancellation no longer pending' });
      continue;
    }
    try {
      await sendCancellation(state, cancellation, testMode);
      if (!testMode) await save(state, ['cancellations']);
      results.push({ id, type: 'cancellation', kind: 'cancel', date: cancellation.date, ok: true });
    } catch (error) {
      console.error(`[Invites] Failed for cancellation ${cancellation.date}:`, error.message);
      results.push({ id, type: 'cancellation', date: cancellation.date, ok: false, error: error.message });
    }
  }
  res.json(payload(req, state, { success: results.every((r) => r.ok), testMode, results }));
}));

// Drop a pending cancellation without emailing anyone.
app.post('/api/admin/dismiss-cancellation', requireAdmin, route(async (req, res, state) => {
  const before = state.cancellations.length;
  state.cancellations = state.cancellations.filter((c) => c.id !== req.body.id);
  if (state.cancellations.length === before) throw new HttpError(404, 'Cancellation not found');
  await save(state, ['cancellations']);
  res.json(payload(req, state));
}));

// Free-text message to the whole group: one email, members in To, admin in Cc.
app.post('/api/admin/send-group-message', requireAdmin, route(async (req, res, state) => {
  const subject = String(req.body.subject || '').replace(/[\r\n]+/g, ' ').trim();
  const message = String(req.body.message || '').trim();
  const testMode = req.body.testMode === true;
  if (!subject) throw new HttpError(400, 'Please enter a title.');
  if (!message) throw new HttpError(400, 'Please enter a message.');
  if (subject.length > 200) throw new HttpError(400, 'The title is too long (max 200 characters).');
  if (message.length > 20000) throw new HttpError(400, 'The message is too long (max 20,000 characters).');

  const recipients = mailer.resolveRecipients(memberEmails(state), testMode);
  let email = emails.groupMessageEmail({ subject, message });
  if (testMode) email = emails.asTest(email, describeAudience(state));
  await mailer.send({ ...recipients, ...email });
  res.json({ success: true, testMode, recipients: { to: recipients.to.length, cc: recipients.cc.length } });
}));

// Manual reminders for the next upcoming meeting.
function manualReminder(audience) {
  return route(async (req, res, state) => {
    const upcoming = state.schedule[0];
    if (!upcoming) throw new HttpError(404, 'No upcoming meeting found');
    if (audience === 'presenters' && presenterEmails(state, upcoming).length === 0) {
      throw new HttpError(400, 'The next meeting has no presenters assigned.');
    }
    const recipients = await sendReminder(state, upcoming, audience);
    res.json(payload(req, state, { recipients: { to: recipients.to.length, cc: recipients.cc.length } }));
  });
}
app.post('/api/admin/send-presenter-reminder', requireAdmin, manualReminder('presenters'));
app.post('/api/admin/send-everyone-reminder', requireAdmin, manualReminder('everyone'));
app.post('/api/admin/send-admin-reminder', requireAdmin, manualReminder('admin'));

// ---------------------------------------------------------------------------
// Weekly job trigger (Vercel Cron, or manually by the admin)
// ---------------------------------------------------------------------------
function isCronAuthorized(req) {
  // Vercel adds this header to cron invocations.
  if (req.headers['x-vercel-cron'] === '1') return true;
  const bearer = (req.get('authorization') || '').replace(/^Bearer\s+/i, '');
  const secret = bearer || (req.body && req.body.cronSecret) || req.query.cronSecret;
  if (safeEqual(secret, CRON_SECRET)) return true;
  return safeEqual(suppliedPasscode(req) || req.query.adminPasscode, ADMIN_PASSCODE);
}

const weeklyCheckHandler = (req, res, next) => {
  if (!isCronAuthorized(req)) {
    console.log('[Weekly] Unauthorized trigger attempt');
    return res.status(403).json({ success: false, message: 'Unauthorized - Admin access or Vercel Cron required' });
  }
  return route(async (_req, _res, state) => {
    const summary = await runWeeklyCheck(state);
    res.json({ success: true, message: 'Reminder check completed', summary, timestamp: new Date().toISOString() });
  })(req, res, next);
};
app.post('/api/admin/run-reminder-check', weeklyCheckHandler);
app.get('/api/admin/run-reminder-check', weeklyCheckHandler);

// ---------------------------------------------------------------------------
app.use('/api', (req, res) => res.status(404).json({ success: false, message: 'Not found' }));

// Serve the React app
app.get('*', (req, res) => {
  res.sendFile(path.join(__dirname, '../build/index.html'));
});

app.listen(PORT, () => {
  console.log(`Server running on port ${PORT} (storage: ${isKVConfigured() ? 'KV' : 'local files'})`);
});
