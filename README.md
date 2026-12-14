# Biospec Group Meeting Scheduler

A small internal web app that shows when the next group meeting is and who presents, lets people swap presenters or move meetings, and keeps everyone's calendar and inbox in step.

- **Frontend:** React (Create React App), in `src/`
- **Backend:** Express, in `server/` (runs as a Vercel serverless function)
- **Storage:** Vercel KV / Upstash Redis in production, JSON files in `server/data/` locally
- **Email:** Brevo SMTP
- **Weekly job:** Vercel Cron, Fridays 07:00 UTC (`vercel.json`)

## What it does

**Everyone (user passcode)**
- See the upcoming schedule
- Swap two presenters, skip a meeting, change a meeting's date

**Admin (admin passcode)**
- Change meeting times, assign/remove presenters, delete meetings
- Manage members and observers, regenerate or refill the schedule
- **Send calendar invites** for selected meetings (see below)
- **Message the group** with a free-text email (title + content)
- Send reminders manually

**Automatically, every Friday**
- If there is a meeting next week: a reminder with the calendar invite goes to everyone
- Otherwise, if there is a meeting the week after: a reminder goes to its presenters
- The full schedule is mailed to `SCHEDULE_REPORT_EMAIL`
- When fewer than 5 meetings are left, a new round is generated

## How emails are sent

Every group email is **one message**: all members in "To", the admin (`ADMIN_EMAIL`) in "Cc". Replies go to the admin.

Every send dialog has two buttons:

- **Send test to me only** — the identical email (and calendar invite) goes to `ADMIN_EMAIL` alone, marked `[TEST]`. Nothing is recorded as sent.
- **Send to everyone** — the real thing, after a confirmation step.

## Calendar invites

Tick meetings in the schedule (or "Select all") and click **Send calendar invites**. One email goes out per meeting, because calendar apps only accept one event per invite email.

Each meeting has a permanent ID that is used as the calendar event's UID. That is what keeps calendars tidy:

| What happened | What the app does | What people see |
| --- | --- | --- |
| Invite sent | Remembers the date and time that were sent | Meeting appears in their calendar |
| Date or time changed afterwards | Row shows **Moved — update not sent**; a banner offers **Review & send updates** | After the update is sent, the *existing* calendar entry moves. No duplicate, no manual cancel. |
| Meeting deleted or skipped afterwards | A cancellation is queued and shown in the same banner | After it is sent, the calendar entry is removed |
| Only presenters changed | Row shows **presenters changed since**; re-sending is optional | The weekly reminder refreshes the entry anyway |

Updates are never sent automatically. Make all your edits first (for example a date change that shifts every following meeting), then send the updates once.

Tip: Brevo's free plan allows 300 deliveries a day and counts every recipient. With 30 people that is about 9 invites a day, so send invites for the next few months rather than the whole list. The dialog warns when a batch would go over `EMAIL_DAILY_LIMIT`.

## Local development

Requires Node.js 18 or newer.

```bash
npm install
cp env.example .env    # then edit .env
npm run dev            # backend on :3001, frontend on :3000
```

Set `EMAIL_DRY_RUN=true` in `.env` to log emails to the console instead of sending them.

## Environment variables

| Variable | Purpose |
| --- | --- |
| `USER_PASSCODE` | Passcode for regular users |
| `ADMIN_PASSCODE` | Passcode for the admin |
| `ADMIN_EMAIL` | Admin address: Cc on group emails, sole recipient of test sends, reply-to. Falls back to `SCHEDULE_REPORT_EMAIL`. |
| `SCHEDULE_REPORT_EMAIL` | Receives the weekly full-schedule report |
| `BREVO_SMTP_USER`, `BREVO_SMTP_KEY` | Brevo SMTP credentials |
| `BREVO_FROM_EMAIL` | Verified sender address |
| `GROUP_ZOOM_LINK` | Zoom link put into invites and reminders |
| `KV_REST_API_URL`, `KV_REST_API_TOKEN` | Vercel KV / Upstash (or `UPSTASH_REDIS_REST_URL` / `_TOKEN`) |
| `CRON_SECRET` | Optional secret for triggering the weekly job by hand |
| `MEETING_DURATION_MINUTES` | Length of the calendar entry (default 120) |
| `EMAIL_DAILY_LIMIT` | Daily delivery allowance used for the warning (default 300) |
| `EMAIL_DRY_RUN` | `true` = log emails instead of sending |

Passcodes live only in environment variables. Never write them into the repository.

## Deployment (Vercel)

1. Push to GitHub and import the repository in Vercel.
2. Add the environment variables above under Project → Settings → Environment Variables.
3. Connect a KV / Upstash Redis store to the project.
4. Deploy. The cron in `vercel.json` calls `/api/admin/run-reminder-check` every Friday.

## Project layout

```
server/index.js        routes, schedule logic, weekly job
server/persistence.js  KV / local-file storage
server/mailer.js       Brevo transport, recipients (To / Cc / test mode)
server/emails.js       email texts
server/ics.js          calendar invite (iCalendar) generation
server/dates.js        date helpers (Europe/Berlin)
src/App.js             the whole UI
```
