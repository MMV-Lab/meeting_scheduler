// Email transport (Brevo SMTP) and recipient handling.
//
// Group emails go out as ONE message: every member in "To", the admin in "Cc".
// In test mode the same message goes to the admin only.

const nodemailer = require('nodemailer');

const BREVO_SMTP_USER = process.env.BREVO_SMTP_USER;
const BREVO_SMTP_KEY = process.env.BREVO_SMTP_KEY;
const FROM_EMAIL = (process.env.BREVO_FROM_EMAIL || BREVO_SMTP_USER || '').trim();
const FROM_NAME = 'Biospec Group Meetings';
// The admin is CC'd on every group email and is the only recipient in test mode.
const ADMIN_EMAIL = (process.env.ADMIN_EMAIL || process.env.SCHEDULE_REPORT_EMAIL || '').trim();
// EMAIL_DRY_RUN=true logs emails instead of sending them (local development).
const DRY_RUN = /^(1|true|yes)$/i.test(process.env.EMAIL_DRY_RUN || '');
const DAILY_LIMIT = Number(process.env.EMAIL_DAILY_LIMIT) || 300; // Brevo free tier

const EMAIL_RE = /^[^\s@,;<>"]+@[^\s@,;<>"]+\.[^\s@,;<>"]+$/;

function isValidEmail(value) {
  return typeof value === 'string' && EMAIL_RE.test(value.trim());
}

function isConfigured() {
  return DRY_RUN || !!(BREVO_SMTP_USER && BREVO_SMTP_KEY && FROM_EMAIL);
}

let transporter = null;
function getTransporter() {
  if (!transporter) {
    transporter = DRY_RUN
      ? nodemailer.createTransport({ jsonTransport: true })
      : nodemailer.createTransport({
          host: 'smtp-relay.brevo.com',
          port: 587,
          secure: false,
          auth: { user: BREVO_SMTP_USER, pass: BREVO_SMTP_KEY }
        });
  }
  return transporter;
}

// Trim, drop invalid entries, de-duplicate case-insensitively (first spelling wins).
function uniqueEmails(list, exclude = []) {
  const seen = new Set(exclude.map((e) => e.toLowerCase()));
  const out = [];
  for (const raw of list) {
    if (!isValidEmail(raw)) continue;
    const email = raw.trim();
    if (seen.has(email.toLowerCase())) continue;
    seen.add(email.toLowerCase());
    out.push(email);
  }
  return out;
}

class MailError extends Error {}

/**
 * Work out who gets an email.
 * @param {string[]} primary  addresses for the "To" line
 * @param {boolean} testMode  true = admin only
 */
function resolveRecipients(primary, testMode) {
  if (testMode) {
    if (!isValidEmail(ADMIN_EMAIL)) {
      throw new MailError('Test mode needs an admin address. Set ADMIN_EMAIL in the environment variables.');
    }
    return { to: [ADMIN_EMAIL], cc: [] };
  }
  const to = uniqueEmails(primary);
  if (to.length === 0) throw new MailError('There are no recipients with a valid email address.');
  const cc = isValidEmail(ADMIN_EMAIL) ? uniqueEmails([ADMIN_EMAIL], to) : [];
  return { to, cc };
}

/**
 * Send one email.
 * @param {object} mail
 * @param {string[]} mail.to
 * @param {string[]} [mail.cc]
 * @param {string} mail.subject
 * @param {string} mail.text
 * @param {string} [mail.html]
 * @param {{method: string, content: string}} [mail.ics]  calendar invite
 */
async function send(mail) {
  if (!isConfigured()) {
    throw new MailError('Email is not configured (BREVO_SMTP_USER / BREVO_SMTP_KEY / BREVO_FROM_EMAIL).');
  }
  const message = {
    from: { name: FROM_NAME, address: FROM_EMAIL || 'noreply@example.com' },
    to: mail.to,
    cc: mail.cc && mail.cc.length ? mail.cc : undefined,
    // A plain "Reply" goes to the admin rather than to the no-reply sender.
    replyTo: isValidEmail(ADMIN_EMAIL) ? ADMIN_EMAIL : undefined,
    subject: mail.subject,
    text: mail.text,
    html: mail.html
  };
  if (mail.ics) {
    // Sent as a text/calendar alternative (what Outlook/Gmail/Apple Mail read
    // to show the invite inline) plus an .ics attachment as a fallback.
    message.icalEvent = { method: mail.ics.method, content: mail.ics.content, filename: 'invite.ics' };
  }
  const info = await getTransporter().sendMail(message);
  if (DRY_RUN) {
    console.log('[Email:dry-run] ' + JSON.stringify({
      to: mail.to, cc: mail.cc || [], subject: mail.subject, text: mail.text,
      icsMethod: mail.ics ? mail.ics.method : null, ics: mail.ics ? mail.ics.content : null
    }));
  } else {
    console.log(`[Email] Sent "${mail.subject}" to ${mail.to.length} recipient(s), cc ${(mail.cc || []).length}: ${info.messageId}`);
  }
  return info;
}

module.exports = {
  send, resolveRecipients, uniqueEmails, isValidEmail, isConfigured, MailError,
  ADMIN_EMAIL, FROM_EMAIL, FROM_NAME, DRY_RUN, DAILY_LIMIT
};
