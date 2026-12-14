import React, { useState, useEffect, useCallback } from 'react';
import { format, parseISO, nextMonday } from 'date-fns';
import {
  Calendar, Users, X, RotateCcw, Edit3, Trash2, Mail, Send, CalendarPlus, AlertTriangle, Check
} from 'lucide-react';
import './App.css';

// Meeting dates are plain "YYYY-MM-DD" strings; parseISO reads them as local
// dates, so they show the same day in every time zone.
const formatDate = (ymd) => format(parseISO(ymd), 'EEE, MMM d, yyyy');
const timeOf = (meeting) => meeting.time || '09:00';
const presentersOf = (meeting) => [meeting.presenter1, meeting.presenter2].filter(Boolean).join(' and ') || 'No presenters yet';
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

const INVITE_BADGES = {
  not_sent: { label: 'No invite yet', className: 'badge-muted' },
  sent: { label: 'Invite sent', className: 'badge-ok' },
  outdated: { label: 'Moved — update not sent', className: 'badge-warn' },
  presenters_changed: { label: 'Invite sent · presenters changed since', className: 'badge-info' }
};

const INVITE_KINDS = {
  new: { label: 'New invite', className: 'badge-ok' },
  update: { label: 'Update', className: 'badge-warn' },
  resend: { label: 'Re-send', className: 'badge-info' },
  cancel: { label: 'Cancellation', className: 'badge-danger' }
};

function App() {
  const [isAuthenticated, setIsAuthenticated] = useState(false);
  const [isAdmin, setIsAdmin] = useState(false);
  const [passcode, setPasscode] = useState('');
  const [schedule, setSchedule] = useState([]);
  const [members, setMembers] = useState([]);
  const [showSwapModal, setShowSwapModal] = useState(false);
  const [showSkipModal, setShowSkipModal] = useState(false);
  const [showDateChangeModal, setShowDateChangeModal] = useState(false);
  const [showAdminModal, setShowAdminModal] = useState(false);
  const [selectedMeeting, setSelectedMeeting] = useState(null);
  const [swapData, setSwapData] = useState({ date1: '', presenter1: '', date2: '', presenter2: '' });
  const [newDate, setNewDate] = useState('');
  const [applyToFollowing, setApplyToFollowing] = useState(true);
  const [showTimeChangeModal, setShowTimeChangeModal] = useState(false);
  const [newTime, setNewTime] = useState('');
  const [errorMessage, setErrorMessage] = useState('');
  const [successMessage, setSuccessMessage] = useState('');
  const [isLoading, setIsLoading] = useState(false);

  // Calendar invites
  const [selectedIds, setSelectedIds] = useState([]);
  const [pendingCancellations, setPendingCancellations] = useState([]);
  const [mailInfo, setMailInfo] = useState(null); // recipients, admin address, limits
  const [inviteBatch, setInviteBatch] = useState(null); // items in the open "send invites" dialog
  const [sending, setSending] = useState(null); // { testMode, done, total }
  const [sendResults, setSendResults] = useState({}); // item key -> { ok, error, testMode }
  const [confirmRealSend, setConfirmRealSend] = useState(false);

  // Group message
  const [showMessageModal, setShowMessageModal] = useState(false);
  const [messageSubject, setMessageSubject] = useState('');
  const [messageBody, setMessageBody] = useState('');
  const [messageStatus, setMessageStatus] = useState(null); // { ok, text }
  const [messageSending, setMessageSending] = useState(false);
  const [confirmMessageSend, setConfirmMessageSend] = useState(false);

  const presentableMembers = members.filter((member) => !member.isObserver);

  const flash = (message, ms = 4000) => {
    setErrorMessage('');
    setSuccessMessage(message);
    setTimeout(() => setSuccessMessage((current) => (current === message ? '' : current)), ms);
  };

  // All API calls go through here: the passcode travels in a header (never in
  // the URL), and anything other than a success response becomes an Error.
  const request = useCallback(async (path, body) => {
    const response = await fetch(path, {
      method: body === undefined ? 'GET' : 'POST',
      cache: 'no-store',
      headers: { 'Content-Type': 'application/json', 'x-passcode': passcode },
      body: body === undefined ? undefined : JSON.stringify(body)
    });
    let data = null;
    try { data = await response.json(); } catch (_) { /* non-JSON error page */ }
    if (response.status === 401) {
      setIsAuthenticated(false);
      throw new Error('Please log in again.');
    }
    if (!response.ok && !(data && data.results)) {
      throw new Error((data && data.message) || `Request failed (${response.status})`);
    }
    return data;
  }, [passcode]);

  // Most endpoints answer with the updated schedule (and friends).
  const applyData = (data) => {
    if (!data) return;
    if (Array.isArray(data.schedule)) {
      setSchedule(data.schedule);
      setSelectedIds((ids) => ids.filter((id) => data.schedule.some((m) => m.id === id)));
    }
    if (Array.isArray(data.members)) setMembers(data.members);
    if (Array.isArray(data.pendingCancellations)) setPendingCancellations(data.pendingCancellations);
  };

  // Run an action with the shared loading flag and error handling.
  const run = async (action, fallbackError) => {
    setIsLoading(true);
    try {
      await action();
    } catch (error) {
      setErrorMessage(error.message || fallbackError);
    } finally {
      setIsLoading(false);
    }
  };

  const refresh = useCallback(async () => {
    setIsLoading(true);
    try {
      const [scheduleData, membersData] = await Promise.all([request('/api/schedule'), request('/api/members')]);
      setSchedule(scheduleData);
      setMembers(membersData);
      if (isAdmin) {
        const info = await request('/api/admin/invite-status');
        setMailInfo(info);
        setPendingCancellations(info.pendingCancellations || []);
      }
    } catch (error) {
      setErrorMessage(error.message || 'Failed to fetch schedule. Please try again.');
    } finally {
      setIsLoading(false);
    }
  }, [request, isAdmin]);

  useEffect(() => {
    if (isAuthenticated) refresh();
  }, [isAuthenticated, refresh]);

  const handleLogin = async (e) => {
    e.preventDefault();
    try {
      const response = await fetch('/api/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ passcode })
      });
      const data = await response.json();
      if (data.success) {
        setIsAdmin(data.userType === 'admin');
        setIsAuthenticated(true);
        setErrorMessage('');
      } else {
        setErrorMessage('Invalid passcode. Please try again.');
      }
    } catch (error) {
      setErrorMessage('An error occurred. Please try again.');
    }
  };

  // After a schedule edit, tell the admin if calendars are now out of step.
  const inviteHint = (data) => {
    if (!isAdmin || !data) return '';
    const outdated = (data.schedule || []).filter((m) => m.inviteStatus === 'outdated').length;
    const cancelled = (data.pendingCancellations || []).length;
    if (!outdated && !cancelled) return '';
    return ' Calendar invites are now out of date — send the updates when you have finished editing.';
  };

  const handleSwapPresenters = () => run(async () => {
    const data = await request('/api/swap-presenters', swapData);
    applyData(data);
    setShowSwapModal(false);
    setSwapData({ date1: '', presenter1: '', date2: '', presenter2: '' });
    flash('Presenters swapped successfully!');
  }, 'An error occurred while swapping presenters.');

  const handleSkipMeeting = () => run(async () => {
    if (!selectedMeeting) return;
    const data = await request('/api/skip-meeting', { date: selectedMeeting.date });
    applyData(data);
    setShowSkipModal(false);
    setSelectedMeeting(null);
    flash(`Meeting skipped. Presenters have been shifted to the following meetings.${inviteHint(data)}`, 7000);
  }, 'An error occurred while skipping the meeting.');

  const handleChangeDate = () => run(async () => {
    if (!selectedMeeting || !newDate) return;
    const data = await request('/api/change-date', { oldDate: selectedMeeting.date, newDate, applyToFollowing });
    applyData(data);
    setShowDateChangeModal(false);
    setSelectedMeeting(null);
    setNewDate('');
    flash(`${applyToFollowing ? 'Date changed and following meetings adjusted.' : 'Date changed for this meeting.'}${inviteHint(data)}`, 7000);
  }, 'An error occurred while changing the date.');

  const handleChangeTime = () => run(async () => {
    const data = await request('/api/change-time', { date: selectedMeeting.date, newTime });
    applyData(data);
    setShowTimeChangeModal(false);
    setSelectedMeeting(null);
    setNewTime('');
    flash(`Meeting time updated.${inviteHint(data)}`, 7000);
  }, 'An error occurred while updating the meeting time.');

  // ---- Admin: members and schedule ----
  const updateMembers = (newMembers) => run(async () => {
    const data = await request('/api/admin/update-members', { members: newMembers });
    applyData(data);
    setShowAdminModal(false);
    flash(`Members updated and schedule regenerated.${inviteHint(data)}`, 7000);
  }, 'An error occurred while updating members.');

  const regenerateSchedule = (startDate) => run(async () => {
    const data = await request('/api/admin/regenerate-schedule', { startDate });
    applyData(data);
    flash(`Schedule regenerated.${inviteHint(data)}`, 7000);
  }, 'An error occurred while regenerating schedule.');

  const addMember = (member) => run(async () => {
    applyData(await request('/api/admin/add-member', { member }));
    const nameEl = document.getElementById('newMemberName');
    const emailEl = document.getElementById('newMemberEmail');
    if (nameEl) nameEl.value = '';
    if (emailEl) emailEl.value = '';
    flash('Member added');
  }, 'An error occurred while adding member.');

  const removeMember = (name) => run(async () => {
    if (!window.confirm(`Remove ${name} from the group? Their presenter slots will be emptied.`)) return;
    applyData(await request('/api/admin/remove-member', { name }));
    flash('Member removed');
  }, 'An error occurred while removing member.');

  const setMemberObserver = (name, isObserver) => run(async () => {
    applyData(await request('/api/admin/set-member-observer', { name, isObserver }));
    flash(`${name} updated as ${isObserver ? 'observer' : 'presenter-eligible'} member`);
  }, 'An error occurred while updating observer status.');

  const refillSchedule = () => run(async () => {
    applyData(await request('/api/admin/refill-schedule', {}));
    flash('Schedule refilled');
  }, 'An error occurred while refilling schedule.');

  const sendReminder = (kind, label) => run(async () => {
    const data = await request(`/api/admin/send-${kind}-reminder`, {});
    applyData(data);
    const { to = 0, cc = 0 } = data.recipients || {};
    flash(`${label} sent (${plural(to, 'recipient')}${cc ? ' + admin in Cc' : ''}).`);
  }, 'An error occurred while sending the reminder.');

  const exportMembers = () => run(async () => {
    const data = await request('/api/admin/export-members');
    await navigator.clipboard.writeText(JSON.stringify(data.members, null, 2));
    flash('Members exported and copied to clipboard!');
  }, 'Failed to export members.');

  const removePresenter = (meeting, slot) => run(async () => {
    applyData(await request('/api/admin/remove-presenter', { date: meeting.date, slot }));
    flash(`Removed ${slot === 'presenter1' ? 'Presenter 1' : 'Presenter 2'} from ${formatDate(meeting.date)}`);
  }, 'An error occurred while removing presenter.');

  const assignPresenter = (meeting, slot, memberName) => run(async () => {
    applyData(await request('/api/admin/assign-presenter', { date: meeting.date, slot, memberName }));
    flash(`Assigned ${memberName} on ${formatDate(meeting.date)}`);
  }, 'An error occurred while assigning presenter.');

  const deleteMeeting = (meeting) => run(async () => {
    const confirmed = window.confirm(
      `Delete the meeting on ${formatDate(meeting.date)}?\n\nPresenters: ${presentersOf(meeting)}\n\nThis cannot be undone.`
    );
    if (!confirmed) return;
    const data = await request('/api/admin/delete-meeting', { date: meeting.date });
    applyData(data);
    flash(`Meeting on ${formatDate(meeting.date)} deleted.${inviteHint(data)}`, 7000);
  }, 'An error occurred while deleting meeting.');

  // ---- Admin: calendar invites ----
  const outdatedMeetings = schedule.filter((m) => m.inviteStatus === 'outdated');
  const allSelected = schedule.length > 0 && selectedIds.length === schedule.length;

  const toggleSelected = (id) => {
    setSelectedIds((ids) => (ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id]));
  };

  const meetingItem = (meeting) => ({
    key: `m:${meeting.id}`,
    id: meeting.id,
    type: 'invite',
    kind: meeting.inviteStatus === 'not_sent' ? 'new' : meeting.inviteStatus === 'outdated' ? 'update' : 'resend',
    date: meeting.date,
    time: timeOf(meeting),
    previous: meeting.inviteStatus === 'outdated' ? meeting.invite : null,
    presenters: presentersOf(meeting)
  });

  const cancellationItem = (cancellation) => ({
    key: `c:${cancellation.id}`,
    id: cancellation.id,
    type: 'cancellation',
    kind: 'cancel',
    date: cancellation.date,
    time: cancellation.time,
    reason: cancellation.reason
  });

  const openInviteBatch = (items) => {
    setInviteBatch(items);
    setSendResults({});
    setSending(null);
    setConfirmRealSend(false);
    setErrorMessage('');
    // Recipient counts may have changed since login (members added/removed).
    request('/api/admin/invite-status').then(setMailInfo).catch(() => {});
  };

  const openSelectedInvites = () => {
    openInviteBatch(schedule.filter((m) => selectedIds.includes(m.id)).map(meetingItem));
  };

  // Everything needed to bring calendars back in line with the schedule.
  const openPendingUpdates = () => {
    openInviteBatch([...outdatedMeetings.map(meetingItem), ...pendingCancellations.map(cancellationItem)]);
  };

  const closeInviteBatch = () => {
    if (sending) return;
    setInviteBatch(null);
  };

  // Emails are sent one meeting at a time so progress is visible and a
  // failure in the middle does not hide what already went out.
  const sendInviteBatch = async (testMode) => {
    const items = inviteBatch.filter((item) => !(sendResults[item.key] && sendResults[item.key].ok && !sendResults[item.key].testMode));
    setConfirmRealSend(false);
    setSending({ testMode, done: 0, total: items.length });
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      let result;
      try {
        const data = await request('/api/admin/send-invites', {
          meetingIds: item.type === 'invite' ? [item.id] : [],
          cancellationIds: item.type === 'cancellation' ? [item.id] : [],
          testMode
        });
        const outcome = (data.results || [])[0] || { ok: false, error: data.message || 'No result' };
        result = { ok: outcome.ok, error: outcome.error, testMode };
        if (!testMode) applyData(data);
      } catch (error) {
        result = { ok: false, error: error.message, testMode };
      }
      setSendResults((results) => ({ ...results, [item.key]: result }));
      setSending({ testMode, done: i + 1, total: items.length });
    }
    setSending(null);
    if (!testMode) setSelectedIds([]);
  };

  const dismissCancellation = (item) => run(async () => {
    const confirmed = window.confirm(
      `Discard the cancellation for ${formatDate(item.date)} without telling anyone?\n\nThe meeting will stay in people's calendars.`
    );
    if (!confirmed) return;
    applyData(await request('/api/admin/dismiss-cancellation', { id: item.id }));
    setInviteBatch((items) => (items ? items.filter((x) => x.key !== item.key) : items));
  }, 'Could not discard the cancellation.');

  // ---- Admin: group message ----
  const openMessageModal = () => {
    setShowMessageModal(true);
    setMessageStatus(null);
    setConfirmMessageSend(false);
    setErrorMessage('');
    request('/api/admin/invite-status').then(setMailInfo).catch(() => {});
  };

  const sendGroupMessage = async (testMode) => {
    setConfirmMessageSend(false);
    setMessageSending(true);
    setMessageStatus(null);
    try {
      const data = await request('/api/admin/send-group-message', { subject: messageSubject, message: messageBody, testMode });
      if (testMode) {
        setMessageStatus({ ok: true, text: `Test sent to ${mailInfo && mailInfo.adminEmail ? mailInfo.adminEmail : 'the admin'} only. Check your inbox, then send to everyone.` });
      } else {
        setMessageStatus({ ok: true, text: `Sent to ${plural(data.recipients.to, 'member')}${data.recipients.cc ? ' with the admin in Cc' : ''}.` });
        setMessageSubject('');
        setMessageBody('');
      }
    } catch (error) {
      setMessageStatus({ ok: false, text: error.message });
    } finally {
      setMessageSending(false);
    }
  };

  const openSwapModal = () => { setShowSwapModal(true); setErrorMessage(''); };
  const openSkipModal = (meeting) => { setSelectedMeeting(meeting); setShowSkipModal(true); setErrorMessage(''); };
  const openDateChangeModal = (meeting) => {
    setSelectedMeeting(meeting);
    setNewDate(meeting.date);
    setApplyToFollowing(true);
    setShowDateChangeModal(true);
    setErrorMessage('');
  };
  const openTimeChangeModal = (meeting) => {
    setSelectedMeeting(meeting);
    setNewTime(timeOf(meeting));
    setShowTimeChangeModal(true);
    setErrorMessage('');
  };

  if (!isAuthenticated) {
    return (
      <div className="login-container">
        <h1 className="app-title">Biospec Group Meeting Schedule</h1>
        <form className="passcode-form" onSubmit={handleLogin}>
          <input
            type="password"
            className="passcode-input"
            placeholder="Enter passcode"
            value={passcode}
            onChange={(e) => setPasscode(e.target.value)}
            required
          />
          <button type="submit" className="login-button">Access Schedule</button>
          {errorMessage && <div className="error-message">{errorMessage}</div>}
        </form>
      </div>
    );
  }

  const recipientsTo = mailInfo ? mailInfo.recipients.to : 0;
  const recipientsCc = mailInfo ? mailInfo.recipients.cc : 0;
  const adminEmail = mailInfo && mailInfo.adminEmail;
  const emailReady = !mailInfo || mailInfo.emailConfigured;
  const audienceText = `${plural(recipientsTo, 'member')} in "To"${recipientsCc ? `, ${adminEmail} in "Cc"` : ''}`;

  const renderPresenter = (meeting, slot) => (
    <div className="table-cell presenter-cell">
      <Users size={18} />
      <span className="presenter-name">
        {meeting[slot] || <em style={{ opacity: 0.7 }}>Empty</em>}
        {isAdmin && (meeting[slot] ? (
          <button className="action-btn" title="Remove presenter" onClick={() => removePresenter(meeting, slot)}>
            <X size={14} />
          </button>
        ) : (
          <select className="form-select" onChange={(e) => e.target.value && assignPresenter(meeting, slot, e.target.value)} value="">
            <option value="" disabled>Assign...</option>
            {presentableMembers.map((m) => (
              <option key={m.email} value={m.name}>{m.name}</option>
            ))}
          </select>
        ))}
      </span>
    </div>
  );

  const renderSwapSide = (dateKey, presenterKey, title) => {
    const meeting = schedule.find((m) => m.date === swapData[dateKey]);
    return (
      <div className="swap-row">
        <div className="swap-row-title">{title}</div>
        <div className="swap-grid">
          <div className="form-group">
            <label className="form-label">Date</label>
            <select
              className="form-select"
              value={swapData[dateKey]}
              onChange={(e) => setSwapData({ ...swapData, [dateKey]: e.target.value, [presenterKey]: '' })}
            >
              <option value="">Select a date</option>
              {schedule.map((m) => (
                <option key={m.id} value={m.date}>{formatDate(m.date)}</option>
              ))}
            </select>
          </div>
          <div className="form-group">
            <label className="form-label">Presenter</label>
            <select
              className="form-select"
              value={swapData[presenterKey]}
              onChange={(e) => setSwapData({ ...swapData, [presenterKey]: e.target.value })}
            >
              <option value="">Select a presenter</option>
              {meeting && [meeting.presenter1, meeting.presenter2].filter(Boolean).map((name) => (
                <option key={name} value={name}>{name}</option>
              ))}
            </select>
          </div>
        </div>
      </div>
    );
  };

  // ---- "Send calendar invites" dialog ----
  const renderInviteBatch = () => {
    const items = inviteBatch;
    const remaining = items.filter((item) => !(sendResults[item.key] && sendResults[item.key].ok && !sendResults[item.key].testMode));
    const allSentForReal = items.length > 0 && remaining.length === 0;
    const testedOk = items.some((item) => sendResults[item.key] && sendResults[item.key].ok && sendResults[item.key].testMode);
    const emailCount = remaining.length * (recipientsTo + recipientsCc);
    const overLimit = mailInfo && emailCount > mailInfo.dailyLimit;

    return (
      <div className="modal-overlay" onClick={closeInviteBatch}>
        <div className="modal modal-wide" onClick={(e) => e.stopPropagation()}>
          <div className="modal-header">
            <h3 className="modal-title">Send calendar invites</h3>
            <button className="close-button" onClick={closeInviteBatch} disabled={!!sending}><X size={24} /></button>
          </div>

          {items.length === 0 ? (
            <p>Nothing to send.</p>
          ) : (
            <ul className="invite-list">
              {items.map((item) => {
                const result = sendResults[item.key];
                const kind = INVITE_KINDS[item.kind];
                return (
                  <li key={item.key} className="invite-item">
                    <span className={`badge ${kind.className}`}>{kind.label}</span>
                    <div className="invite-item-body">
                      <strong>{formatDate(item.date)}, {item.time}</strong>
                      {item.previous && (
                        <div className="invite-item-note">
                          Calendars currently show {formatDate(item.previous.date)}, {item.previous.time} — the existing entry will move.
                        </div>
                      )}
                      {item.kind === 'resend' && <div className="invite-item-note">Same date and time — refreshes the existing calendar entry.</div>}
                      {item.type === 'cancellation' && <div className="invite-item-note">Removed from the schedule ({item.reason}) — the calendar entry will be cancelled.</div>}
                      {item.presenters && <div className="invite-item-note">{item.presenters}</div>}
                      {result && !result.ok && <div className="invite-item-error">Failed: {result.error}</div>}
                    </div>
                    <div className="invite-item-state">
                      {result && result.ok && (
                        <span className="invite-ok"><Check size={16} /> {result.testMode ? 'Test sent' : 'Sent'}</span>
                      )}
                      {!sending && !(result && result.ok && !result.testMode) && (
                        item.type === 'cancellation' ? (
                          <button className="link-button" onClick={() => dismissCancellation(item)} title="Drop this cancellation without emailing anyone">Discard</button>
                        ) : (
                          <button className="link-button" onClick={() => setInviteBatch(items.filter((x) => x.key !== item.key))} title="Leave this meeting out">Leave out</button>
                        )
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}

          {!allSentForReal && items.length > 0 && (
            <div className="invite-summary">
              <p>
                <strong>{plural(remaining.length, 'email')}</strong> — one per meeting, each sent once to the whole group
                ({audienceText}). Calendar apps only accept one event per invite, which is why meetings are not combined.
              </p>
              {overLimit && (
                <p className="invite-warning">
                  <AlertTriangle size={16} /> That is about {emailCount} deliveries; your email plan allows {mailInfo.dailyLimit} per day.
                  Send fewer meetings at a time (the nearest ones first).
                </p>
              )}
              {!emailReady && <p className="invite-warning"><AlertTriangle size={16} /> Email is not configured on the server yet.</p>}
              {mailInfo && mailInfo.dryRun && <p className="invite-warning"><AlertTriangle size={16} /> Dry-run mode: emails are logged on the server, not delivered.</p>}
              {mailInfo && !adminEmail && <p className="invite-warning"><AlertTriangle size={16} /> Set ADMIN_EMAIL on the server to enable test sends and the admin Cc.</p>}
            </div>
          )}

          {sending && (
            <div className="success-message">
              {sending.testMode ? 'Sending test' : 'Sending'} {Math.min(sending.done + 1, sending.total)} of {sending.total}…
            </div>
          )}
          {!sending && testedOk && !allSentForReal && (
            <div className="success-message">
              Test sent to {adminEmail} only. Check that the invite looks right in your inbox and calendar, then send to everyone.
            </div>
          )}
          {allSentForReal && <div className="success-message">All done — sent to the whole group.</div>}

          {confirmRealSend ? (
            <div className="modal-actions confirm-bar">
              <span>Send {plural(remaining.length, 'email')} to {recipientsTo + recipientsCc} people now? This cannot be undone.</span>
              <button className="btn btn-secondary" onClick={() => setConfirmRealSend(false)}>No, go back</button>
              <button className="btn btn-primary" onClick={() => sendInviteBatch(false)}><Send size={18} /> Yes, send</button>
            </div>
          ) : (
            <div className="modal-actions">
              <button className="btn btn-plain" onClick={closeInviteBatch} disabled={!!sending}>{allSentForReal ? 'Close' : 'Cancel'}</button>
              {!allSentForReal && (
                <>
                  <button
                    className="btn btn-secondary"
                    onClick={() => sendInviteBatch(true)}
                    disabled={!!sending || remaining.length === 0 || !adminEmail || !emailReady}
                    title="Sends exactly the same emails, but only to the admin address"
                  >
                    <Mail size={18} /> Send test to me only
                  </button>
                  <button
                    className="btn btn-primary"
                    onClick={() => setConfirmRealSend(true)}
                    disabled={!!sending || remaining.length === 0 || !emailReady}
                  >
                    <Send size={18} /> Send to everyone
                  </button>
                </>
              )}
            </div>
          )}
        </div>
      </div>
    );
  };

  return (
    <div className="container">
      <div className="schedule-container">
        <div className="schedule-header">
          <h1 className="schedule-title">Biospec Group Meeting Schedule</h1>
          <div className="action-buttons">
            <button className="btn btn-primary" onClick={openSwapModal}>
              <Users size={20} />
              Swap Presenters
            </button>
            <button className="btn btn-secondary" onClick={refresh} disabled={isLoading}>
              <RotateCcw size={20} />
              {isLoading ? 'Refreshing...' : 'Refresh Schedule'}
            </button>
            {isAdmin && (
              <>
                <button className="btn btn-secondary" onClick={openMessageModal}>
                  <Mail size={20} />
                  Message Group
                </button>
                <button className="btn btn-primary" onClick={() => { setShowAdminModal(true); setErrorMessage(''); }}>
                  <Users size={20} />
                  Admin Panel
                </button>
              </>
            )}
          </div>
        </div>

        {successMessage && <div className="success-message">{successMessage}</div>}
        {errorMessage && <div className="error-message">{errorMessage}</div>}

        <div className="briefing">
          <strong>Briefing:</strong> Schedule has {plural(schedule.length, 'meeting')}.
          {schedule.length > 0 && ` Next meeting: ${formatDate(schedule[0].date)} at ${timeOf(schedule[0])} with ${presentersOf(schedule[0])}.`}
          <br />
          <small style={{ opacity: 0.8 }}>Access Level: {isAdmin ? '🛡️ Admin' : '👤 User'}</small>
        </div>

        {isAdmin && (outdatedMeetings.length > 0 || pendingCancellations.length > 0) && (
          <div className="pending-banner">
            <AlertTriangle size={20} />
            <div>
              <strong>People's calendars are out of date.</strong>{' '}
              {outdatedMeetings.length > 0 && `${plural(outdatedMeetings.length, 'meeting')} moved after the invite was sent. `}
              {pendingCancellations.length > 0 && `${plural(pendingCancellations.length, 'removed meeting')} still in calendars. `}
              Finish your edits, then send the updates in one go.
            </div>
            <button className="btn btn-primary" onClick={openPendingUpdates}>Review &amp; send updates</button>
          </div>
        )}

        <div className="schedule-table">
          <div className="table-header">
            <h2>🚀 Presentation Schedule 🕐</h2>
          </div>

          {isAdmin && schedule.length > 0 && (
            <div className="invite-toolbar">
              <label className="select-all">
                <input
                  type="checkbox"
                  checked={allSelected}
                  onChange={() => setSelectedIds(allSelected ? [] : schedule.map((m) => m.id))}
                />
                Select all
              </label>
              <span className="invite-toolbar-count">
                {selectedIds.length > 0 ? `${selectedIds.length} selected` : 'Tick meetings to send their calendar invites'}
              </span>
              <button className="btn btn-primary" onClick={openSelectedInvites} disabled={selectedIds.length === 0}>
                <CalendarPlus size={18} />
                Send calendar invite{selectedIds.length === 1 ? '' : 's'}
              </button>
            </div>
          )}

          {schedule.length === 0 && !isLoading && <div className="table-empty">No upcoming meetings.</div>}

          {schedule.map((meeting) => {
            const badge = INVITE_BADGES[meeting.inviteStatus] || INVITE_BADGES.not_sent;
            return (
              <div key={meeting.id} className={`table-row${isAdmin ? ' table-row-admin' : ''}`}>
                {isAdmin && (
                  <div className="table-cell select-cell">
                    <input
                      type="checkbox"
                      aria-label={`Select meeting on ${formatDate(meeting.date)}`}
                      checked={selectedIds.includes(meeting.id)}
                      onChange={() => toggleSelected(meeting.id)}
                    />
                  </div>
                )}
                <div className="table-cell date-cell">
                  <Calendar size={18} />
                  <div>
                    {formatDate(meeting.date)}
                    {isAdmin && (
                      <div
                        className={`badge ${badge.className}`}
                        title={meeting.inviteStatus === 'outdated'
                          ? `Calendars still show ${formatDate(meeting.invite.date)}, ${meeting.invite.time}`
                          : undefined}
                      >
                        {badge.label}
                      </div>
                    )}
                  </div>
                </div>
                <div className="table-cell time-cell">
                  <span className="time-display">⏰ {timeOf(meeting)}</span>
                  {isAdmin && (
                    <button className="time-edit-btn" onClick={() => openTimeChangeModal(meeting)} title="Change meeting time">
                      <Edit3 size={14} />
                    </button>
                  )}
                </div>
                {renderPresenter(meeting, 'presenter1')}
                {renderPresenter(meeting, 'presenter2')}
                <div className="table-cell action-cell">
                  <button className="action-btn" onClick={() => openSkipModal(meeting)} title="Skip this meeting">
                    <X size={16} />
                  </button>
                  <button className="action-btn" onClick={() => openDateChangeModal(meeting)} title="Change date">
                    <Edit3 size={16} />
                  </button>
                  {isAdmin && (
                    <button
                      className="action-btn"
                      onClick={() => deleteMeeting(meeting)}
                      title="Delete this meeting (Admin only)"
                      style={{ color: '#ff4444' }}
                    >
                      <Trash2 size={16} />
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {inviteBatch && renderInviteBatch()}

      {/* Group Message Modal */}
      {showMessageModal && (
        <div className="modal-overlay" onClick={() => !messageSending && setShowMessageModal(false)}>
          <div className="modal modal-wide" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <h3 className="modal-title">Message the group</h3>
              <button className="close-button" onClick={() => setShowMessageModal(false)} disabled={messageSending}><X size={24} /></button>
            </div>

            <div className="form-group">
              <label className="form-label" htmlFor="messageSubject">Title</label>
              <input
                id="messageSubject"
                className="form-input"
                value={messageSubject}
                maxLength={200}
                placeholder="Email subject"
                onChange={(e) => { setMessageSubject(e.target.value); setConfirmMessageSend(false); }}
              />
            </div>
            <div className="form-group">
              <label className="form-label" htmlFor="messageBody">Content</label>
              <textarea
                id="messageBody"
                className="form-input"
                rows="10"
                value={messageBody}
                placeholder="Write your message…"
                onChange={(e) => { setMessageBody(e.target.value); setConfirmMessageSend(false); }}
              />
            </div>

            <div className="invite-summary">
              <p>Goes out as one email: {audienceText}. Replies go to {adminEmail || 'the sender address'}.</p>
              {!emailReady && <p className="invite-warning"><AlertTriangle size={16} /> Email is not configured on the server yet.</p>}
              {mailInfo && mailInfo.dryRun && <p className="invite-warning"><AlertTriangle size={16} /> Dry-run mode: emails are logged on the server, not delivered.</p>}
              {mailInfo && !adminEmail && <p className="invite-warning"><AlertTriangle size={16} /> Set ADMIN_EMAIL on the server to enable test sends and the admin Cc.</p>}
            </div>

            {messageStatus && (
              <div className={messageStatus.ok ? 'success-message' : 'error-message'}>{messageStatus.text}</div>
            )}

            {confirmMessageSend ? (
              <div className="modal-actions confirm-bar">
                <span>Send this message to {recipientsTo + recipientsCc} people now? This cannot be undone.</span>
                <button className="btn btn-secondary" onClick={() => setConfirmMessageSend(false)}>No, go back</button>
                <button className="btn btn-primary" onClick={() => sendGroupMessage(false)}><Send size={18} /> Yes, send</button>
              </div>
            ) : (
              <div className="modal-actions">
                <button className="btn btn-plain" onClick={() => setShowMessageModal(false)} disabled={messageSending}>Close</button>
                <button
                  className="btn btn-secondary"
                  onClick={() => sendGroupMessage(true)}
                  disabled={messageSending || !messageSubject.trim() || !messageBody.trim() || !adminEmail || !emailReady}
                  title="Sends exactly the same email, but only to the admin address"
                >
                  <Mail size={18} /> Send test to me only
                </button>
                <button
                  className="btn btn-primary"
                  onClick={() => setConfirmMessageSend(true)}
                  disabled={messageSending || !messageSubject.trim() || !messageBody.trim() || !emailReady}
                >
                  <Send size={18} /> {messageSending ? 'Sending…' : 'Send to everyone'}
                </button>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Swap Presenters Modal */}
      {showSwapModal && (
        <div className="modal-overlay" onClick={() => setShowSwapModal(false)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <h3 className="modal-title">Swap Presenters</h3>
              <button className="close-button" onClick={() => setShowSwapModal(false)}><X size={24} /></button>
            </div>

            {renderSwapSide('date1', 'presenter1', 'First Meeting')}
            {renderSwapSide('date2', 'presenter2', 'Second Meeting')}

            {errorMessage && <div className="error-message">{errorMessage}</div>}

            <div className="modal-actions">
              <button className="btn btn-secondary" onClick={() => setShowSwapModal(false)}>Cancel</button>
              <button
                className="btn btn-primary"
                onClick={handleSwapPresenters}
                disabled={isLoading || !swapData.date1 || !swapData.presenter1 || !swapData.date2 || !swapData.presenter2}
              >
                Swap Confirmation
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Skip Meeting Modal */}
      {showSkipModal && selectedMeeting && (
        <div className="modal-overlay" onClick={() => setShowSkipModal(false)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <h3 className="modal-title">Skip Meeting</h3>
              <button className="close-button" onClick={() => setShowSkipModal(false)}><X size={24} /></button>
            </div>

            <p>Are you sure you want to skip the meeting on {formatDate(selectedMeeting.date)}?</p>
            <p>
              That date is dropped. Its presenters move to the next meeting, everyone after them moves one meeting
              later, and a new meeting is added at the end. The other meeting dates do not change.
            </p>

            {errorMessage && <div className="error-message">{errorMessage}</div>}

            <div className="modal-actions">
              <button className="btn btn-secondary" onClick={() => setShowSkipModal(false)}>Cancel</button>
              <button className="btn btn-primary" onClick={handleSkipMeeting} disabled={isLoading}>Skip Meeting</button>
            </div>
          </div>
        </div>
      )}

      {/* Change Date Modal */}
      {showDateChangeModal && selectedMeeting && (
        <div className="modal-overlay" onClick={() => setShowDateChangeModal(false)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <h3 className="modal-title">Change Meeting Date</h3>
              <button className="close-button" onClick={() => setShowDateChangeModal(false)}><X size={24} /></button>
            </div>

            <p style={{ marginBottom: '1rem' }}>Currently {formatDate(selectedMeeting.date)}.</p>

            <div className="form-group">
              <label className="form-label" htmlFor="newDateInput">New Date</label>
              <input
                id="newDateInput"
                type="date"
                className="form-input"
                value={newDate}
                onChange={(e) => setNewDate(e.target.value)}
              />
            </div>

            <div className="form-group">
              <label className="radio-option">
                <input type="radio" name="cascade" checked={applyToFollowing} onChange={() => setApplyToFollowing(true)} />
                <span>
                  <strong>This and all following meetings</strong><br />
                  Later meetings are re-spaced two weeks apart after the new date, on Mondays.
                </span>
              </label>
              <label className="radio-option">
                <input type="radio" name="cascade" checked={!applyToFollowing} onChange={() => setApplyToFollowing(false)} />
                <span>
                  <strong>Only this meeting</strong><br />
                  All other meetings stay where they are.
                </span>
              </label>
            </div>

            {errorMessage && <div className="error-message">{errorMessage}</div>}

            <div className="modal-actions">
              <button className="btn btn-secondary" onClick={() => setShowDateChangeModal(false)}>Cancel</button>
              <button className="btn btn-primary" onClick={handleChangeDate} disabled={isLoading || !newDate || newDate === selectedMeeting.date}>
                Change Date
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Change Time Modal */}
      {showTimeChangeModal && selectedMeeting && (
        <div className="modal-overlay" onClick={() => setShowTimeChangeModal(false)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <h3 className="modal-title">Change Meeting Time</h3>
              <button className="close-button" onClick={() => setShowTimeChangeModal(false)}><X size={24} /></button>
            </div>

            <div className="form-group">
              <label className="form-label" htmlFor="newTimeInput">New Time for {formatDate(selectedMeeting.date)}</label>
              <input
                id="newTimeInput"
                type="time"
                className="form-input"
                value={newTime}
                onChange={(e) => setNewTime(e.target.value)}
              />
            </div>

            <p>Changing this time will only affect the selected meeting.</p>

            {errorMessage && <div className="error-message">{errorMessage}</div>}

            <div className="modal-actions">
              <button className="btn btn-secondary" onClick={() => setShowTimeChangeModal(false)}>Cancel</button>
              <button className="btn btn-primary" onClick={handleChangeTime} disabled={isLoading || !newTime}>Change Time</button>
            </div>
          </div>
        </div>
      )}

      {/* Admin Panel Modal */}
      {showAdminModal && (
        <div className="modal-overlay" onClick={() => setShowAdminModal(false)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <h3 className="modal-title">Admin Panel</h3>
              <button className="close-button" onClick={() => setShowAdminModal(false)}><X size={24} /></button>
            </div>

            <div className="admin-section">
              <h4>📊 Current Status</h4>
              <p><strong>Members:</strong> {members.length}</p>
              <p><strong>Observers:</strong> {members.filter((m) => m.isObserver).length}</p>
              <p><strong>Meetings:</strong> {schedule.length}</p>
              <p><strong>Current Round:</strong> {schedule.length > 0 && presentableMembers.length > 0 ? Math.ceil(schedule.length / (presentableMembers.length / 2)) : 0}</p>
            </div>

            <div className="admin-section">
              <h4>👥 Update Members</h4>
              <p>Paste your member list in JSON format:</p>
              <textarea
                className="form-input"
                rows="8"
                placeholder={`[
  {"name": "Dr. Real Name 1", "email": "real.email1@institution.edu"},
  {"name": "Prof. Real Name 2", "email": "real.email2@institution.edu"}
]`}
                id="membersInput"
              />
              <button
                className="btn btn-primary"
                onClick={() => {
                  let newMembers;
                  try {
                    newMembers = JSON.parse(document.getElementById('membersInput').value);
                  } catch (error) {
                    setErrorMessage('Invalid JSON format. Please check your data.');
                    return;
                  }
                  if (window.confirm('This replaces the member list AND builds a completely new schedule. Continue?')) {
                    updateMembers(newMembers);
                  }
                }}
                style={{ marginTop: '1rem' }}
              >
                Update Members & Regenerate Schedule
              </button>
            </div>

            <div className="admin-section">
              <h4>📅 Regenerate Schedule</h4>
              <p>Start date for new schedule:</p>
              <input
                type="date"
                className="form-input"
                id="startDateInput"
                defaultValue={format(schedule.length ? parseISO(schedule[0].date) : nextMonday(new Date()), 'yyyy-MM-dd')}
              />
              <button
                className="btn btn-secondary"
                onClick={() => {
                  const startDate = document.getElementById('startDateInput').value;
                  if (window.confirm('This replaces the whole schedule with a new random one. Continue?')) {
                    regenerateSchedule(startDate);
                  }
                }}
                style={{ marginTop: '1rem' }}
              >
                Regenerate Schedule
              </button>
            </div>

            <div className="admin-section">
              <h4>📤 Export/Import</h4>
              <button className="btn btn-secondary" onClick={exportMembers}>
                Copy Current Members to Clipboard
              </button>
            </div>

            <div className="admin-section">
              <h4>👥 Current Members</h4>
              <ul style={{ listStyle: 'none', paddingLeft: 0 }}>
                {members.map((m) => (
                  <li key={m.email} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '0.25rem 0' }}>
                    <span>
                      {m.name} — <span style={{ opacity: 0.7 }}>{m.email}</span>
                      {m.isObserver && <span style={{ marginLeft: '0.5rem', opacity: 0.8 }}>(Observer)</span>}
                    </span>
                    <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center' }}>
                      <label style={{ display: 'flex', alignItems: 'center', gap: '0.25rem' }}>
                        <input
                          type="checkbox"
                          checked={!!m.isObserver}
                          onChange={(e) => setMemberObserver(m.name, e.target.checked)}
                        />
                        Observer
                      </label>
                      <button className="btn btn-secondary" onClick={() => removeMember(m.name)}>Remove</button>
                    </div>
                  </li>
                ))}
              </ul>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr auto', gap: '0.5rem', marginTop: '0.5rem' }}>
                <input className="form-input" placeholder="Full name" id="newMemberName" />
                <input className="form-input" placeholder="Email" id="newMemberEmail" />
                <button className="btn btn-primary" onClick={() => {
                  const name = document.getElementById('newMemberName').value.trim();
                  const email = document.getElementById('newMemberEmail').value.trim();
                  if (!name || !email) { setErrorMessage('Name and email are required'); return; }
                  addMember({ name, email });
                }}>Add</button>
              </div>
            </div>

            <div className="admin-section">
              <h4>🔄 Maintenance</h4>
              <p>Reminders are for the next meeting{schedule.length > 0 ? ` (${formatDate(schedule[0].date)})` : ''}. Each goes out as a single email with the admin in Cc.</p>
              <div className="admin-button-row">
                <button className="btn btn-secondary" onClick={refillSchedule} disabled={isLoading}>Refill Schedule</button>
                <button className="btn btn-plain" onClick={() => sendReminder('presenter', 'Presenter reminder')} disabled={isLoading}>Remind Presenters</button>
                <button className="btn btn-plain" onClick={() => sendReminder('everyone', 'Reminder to everyone')} disabled={isLoading}>Remind Everyone</button>
                <button className="btn btn-plain" onClick={() => sendReminder('admin', 'Test reminder')} disabled={isLoading}>Send Reminder to Me Only</button>
              </div>
            </div>

            {errorMessage && <div className="error-message">{errorMessage}</div>}
            {successMessage && <div className="success-message">{successMessage}</div>}
          </div>
        </div>
      )}
    </div>
  );
}

export default App;
