// Email content. Every builder returns { subject, text, html }.

const { formatDateTime, DEFAULT_TIME } = require('./dates');

const GROUP = 'Biospec Group';
const SIGNATURE = `${GROUP} Meeting Scheduler`;

function escapeHtml(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function presenterNames(meeting) {
  const names = [meeting.presenter1, meeting.presenter2].filter(Boolean);
  return names.length ? names.join(' and ') : 'To be announced';
}

function layout(title, color, bodyHtml) {
  return `<div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; color: #1f2933; line-height: 1.6;">
  <h2 style="color: ${color}; margin-bottom: 12px;">${escapeHtml(title)}</h2>
  ${bodyHtml}
  <p style="margin-top: 24px;">Best,<br />${escapeHtml(SIGNATURE)}</p>
</div>`;
}

function factsText(facts) {
  return facts.map(([label, value]) => `${label}: ${value}`).join('\n');
}

function factsHtml(facts, zoomLink) {
  return facts.map(([label, value]) => {
    const shown = label === 'Zoom link' && zoomLink
      ? `<a href="${escapeHtml(zoomLink)}" style="color: #3498db;">${escapeHtml(zoomLink)}</a>`
      : escapeHtml(value);
    return `<p style="margin: 4px 0;"><strong>${escapeHtml(label)}:</strong> ${shown}</p>`;
  }).join('\n  ');
}

function meetingFacts(meeting, zoomLink) {
  return [
    ['When', formatDateTime(meeting.date, meeting.time || DEFAULT_TIME)],
    ['Presenters', presenterNames(meeting)],
    ['Zoom link', zoomLink || 'Not configured']
  ];
}

// Prefix an email so a test send is unmistakable and shows who the real
// send would reach.
function asTest(email, audience) {
  const note = `TEST — this copy went only to the admin. The real email would go to: ${audience}.`;
  return {
    subject: `[TEST] ${email.subject}`,
    text: `*** ${note} ***\n\n${email.text}`,
    html: `<div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto 16px; padding: 10px 14px; background: #fff8e1; border: 1px solid #f0c36d; border-radius: 6px; color: #7a5200;">${escapeHtml(note)}</div>${email.html}`
  };
}

/**
 * Calendar invite email.
 * kind: 'new' | 'update' (date/time moved) | 'resend' (details refreshed) | 'cancel'
 * previous: { date, time } of the invite people already have (for 'update')
 */
function inviteEmail({ kind, meeting, previous, zoomLink }) {
  const when = formatDateTime(meeting.date, meeting.time || DEFAULT_TIME);
  const facts = meetingFacts(meeting, zoomLink);

  if (kind === 'cancel') {
    const intro = `The ${GROUP} meeting on ${when} has been cancelled. Your calendar entry should be removed automatically; if it is still there, you can delete it.`;
    return {
      subject: `Cancelled: ${GROUP} Meeting – ${when}`,
      text: `${intro}\n\nBest,\n${SIGNATURE}`,
      html: layout('Meeting cancelled', '#c0392b', `<p>${escapeHtml(intro)}</p>`)
    };
  }

  if (kind === 'update') {
    const was = formatDateTime(previous.date, previous.time);
    const intro = `The ${GROUP} meeting originally planned for ${was} has moved. Your existing calendar entry should update itself — there is no need to delete the old one.`;
    const moved = [['New time', when], ['Previously', was], ...facts.slice(1)];
    return {
      subject: `Updated: ${GROUP} Meeting – now ${when} (was ${was})`,
      text: `${intro}\n\n${factsText(moved)}\n\nBest,\n${SIGNATURE}`,
      html: layout('Meeting rescheduled', '#d35400', `<p>${escapeHtml(intro)}</p>\n  ${factsHtml(moved, zoomLink)}`)
    };
  }

  const intro = kind === 'resend'
    ? `Here are the current details for the ${GROUP} meeting. The date and time are unchanged; this refreshes your existing calendar entry.`
    : `Please reserve this slot for the ${GROUP} meeting. The attached invite adds it to your calendar.`;
  const outro = 'Presenters can still change — the scheduler always shows the current line-up. If the date or time changes you will get an update that moves this same calendar entry.';
  return {
    subject: `Invitation: ${GROUP} Meeting – ${when}`,
    text: `${intro}\n\n${factsText(facts)}\n\n${outro}\n\nBest,\n${SIGNATURE}`,
    html: layout(`${GROUP} Meeting`, '#2c3e50', `<p>${escapeHtml(intro)}</p>\n  ${factsHtml(facts, zoomLink)}\n  <p>${escapeHtml(outro)}</p>`)
  };
}

function meetingReminderEmail({ meeting, zoomLink }) {
  const when = formatDateTime(meeting.date, meeting.time || DEFAULT_TIME);
  const facts = meetingFacts(meeting, zoomLink);
  const intro = `This is a reminder for the upcoming ${GROUP} meeting.`;
  const outro = 'The attached calendar invite carries the meeting time and the same Zoom link. If the meeting is already in your calendar, it simply refreshes that entry.';
  return {
    subject: `Reminder: ${GROUP} Meeting – ${when}`,
    text: `${intro}\n\n${factsText(facts)}\n\n${outro}\n\nBest,\n${SIGNATURE}`,
    html: layout(`${GROUP} Meeting Reminder`, '#2c3e50', `<p>${escapeHtml(intro)}</p>\n  ${factsHtml(facts, zoomLink)}\n  <p>${escapeHtml(outro)}</p>`)
  };
}

function presenterReminderEmail({ meeting, zoomLink }) {
  const when = formatDateTime(meeting.date, meeting.time || DEFAULT_TIME);
  const facts = meetingFacts(meeting, zoomLink);
  const intro = `This is a reminder that you are scheduled to present at the upcoming ${GROUP} meeting.`;
  const outro = 'Please prepare your talk and slides in advance. The attached calendar invite carries the meeting time and the same Zoom link.';
  return {
    subject: `Presenter Reminder: ${GROUP} Meeting – ${when}`,
    text: `${intro}\n\n${factsText(facts)}\n\n${outro}\n\nBest,\n${SIGNATURE}`,
    html: layout('Presenter Reminder', '#e74c3c', `<p>${escapeHtml(intro)}</p>\n  ${factsHtml(facts, zoomLink)}\n  <p>${escapeHtml(outro)}</p>`)
  };
}

// Free-text message from the admin to the whole group.
function groupMessageEmail({ subject, message }) {
  const paragraphs = String(message).replace(/\r\n/g, '\n').trim();
  return {
    subject,
    text: `${paragraphs}\n\n--\nSent via the ${SIGNATURE}`,
    html: `<div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; color: #1f2933; line-height: 1.6;">
  <div style="white-space: pre-wrap;">${escapeHtml(paragraphs)}</div>
  <p style="margin-top: 24px; color: #8a94a0; font-size: 12px;">Sent via the ${escapeHtml(SIGNATURE)}</p>
</div>`
  };
}

function scheduleReportText(schedule) {
  const lines = [`${GROUP}: Full Schedule`, '', `Generated at: ${new Date().toISOString()}`, ''];
  for (const m of schedule) {
    lines.push(`${m.date} ${m.time || DEFAULT_TIME}  -  ${[m.presenter1, m.presenter2].filter(Boolean).join(', ') || 'TBD'}`);
  }
  lines.push('', `Total meetings: ${schedule.length}`);
  return lines.join('\n');
}

module.exports = {
  GROUP, presenterNames, asTest, inviteEmail, meetingReminderEmail, presenterReminderEmail,
  groupMessageEmail, scheduleReportText
};
