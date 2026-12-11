# Email reports

A Google Apps Script, attached to a Google Sheet. Every morning (6–7 am Pacific) it:

1. **Emails every admin the full report** (addressed to you, with the other admins
   in BCC, so no one sees anyone else's address): the total, and jaaps since yesterday
   compared with the day before; active, new and total people; the goal; the top 10
   since the last report; totals by organization; new people; all-time leaders; and
   the number of email subscribers.
2. **Emails each subscriber whose turn it is.** Subscribers sign up on the site and
   choose daily, every 3 days or weekly. Their email is shorter: the total and how
   much it grew since their last email, their own jaaps and total (not their place), goal
   progress, and the top 5. Every one has an unsubscribe link.
3. **Saves a snapshot** of everyone's count to the Sheet, which is used to work out
   the "since" numbers.
4. **Refreshes the Dashboard tab:** formats every tab and rebuilds the stats and charts.

The Dashboard's numbers (total, people, organizations, top 10, goal) also refresh
**every hour** with live numbers from Firebase. The daily charts and the history
tabs change only with the morning report.

The admin list and the goal are managed on the **admin dashboard**
(`…/jaap-counter/#/admin`). Subscriber emails live in a private part of the
database that only admins and this script can read.

## One-time setup

### A. Firebase (about 5 minutes)

1. **Publish the new rules.** In Realtime Database → **Rules**, replace everything
   with the contents of [`database.rules.json`](../../database.rules.json) and click
   **Publish**. Do this *before* the new website goes live.
2. **Turn on Google sign-in.** Go to **Authentication** → **Get started** →
   **Sign-in method** → **Google** → **Enable**, pick a support email, and click
   **Save**.
3. **Allow the website to sign in.** Go to Authentication → **Settings** →
   **Authorized domains** → **Add domain**, and enter `jsdhillon8.github.io`.
4. **Add yourself as the first admin.** In Realtime Database → **Data**, hover over
   the top line and click **+**:
   - Key: `admins`. Then add a child with **+**:
   - Key: your Google email in lowercase **with every `.` replaced by `,`**, for
     example `harsh,gill@gmail,com`.
   - Value: `true` (with no quotes)

   After this, add or remove other admins from the admin dashboard; no more console
   steps are needed.

### B. Google Sheet and script (about 10 minutes)

Use the **same Google account that owns the Firebase project**. The script reads the
private data as you.

1. Go to [sheets.new](https://sheets.new) and name the Sheet **Jaap Counter Reports**.
2. Open **Extensions → Apps Script**.
3. Click **Project Settings** (gear icon on the left) and tick **Show
   "appsscript.json" manifest file in editor**.
4. Back in **Editor** (`< >` icon):
   - Open `appsscript.json`, replace everything with [`appsscript.json`](appsscript.json)
     from this folder, and save.
   - Open `Code.gs`, replace everything with [`Code.gs`](Code.gs), and save.
5. Choose **`setup`** in the function menu at the top and click **Run**. Approve
   Google's prompt: choose your account, then **Advanced → Go to … (unsafe) →
   Allow**. Google calls it "unsafe" only because it hasn't reviewed your personal
   script. The script asks to edit this Sheet, read your Firebase database, send
   email as you, and run on a timer.
6. **Turn on unsubscribe links.** Click **Deploy → New deployment**, then the gear
   next to "Select type" → **Web app**:
   - Execute as: **Me**
   - Who has access: **Anyone**

   Then click **Deploy**, and authorize again if asked. You don't need to copy the
   URL, because the script finds it by itself.
7. Choose **`sendTestEmail`** and click **Run**. You'll get two emails marked
   "[Test]": the admin report, and a sample subscriber email. Neither saves
   anything.

Done. The Sheet now has these tabs:

| Tab | What's in it |
|---|---|
| **Dashboard** | Stat tiles (total, last report, last 7 and 30 days, best day, people, active, subscribers), goal progress, and charts: jaaps per day, total over time, share by organization, and average by day of the week. Also tables by organization and the top 10. Rebuilt every morning: don't edit it by hand |
| **Daily** | One row per morning: total, jaaps since the day before, people |
| **Snapshots** | Everyone's count each morning (the last 30 days) |
| **Subscribers** | Who's subscribed, how often, and when they last got an email |
| **Settings** | `Send admin email when no new jaaps`: set it to `no` to skip quiet days |

## Good to know

- **Turning on the hourly refresh** (if you set the script up before it existed):
  paste the new `Code.gs`, save, then choose **`setup`** and click **Run**. That
  adds the hourly timer next to the morning one; your data and emails are
  unchanged.
- **Refreshing the Sheet:** the dashboard updates itself every hour. To bring
  everything up to date now, use **Jaap Counter → Refresh everything** in the Sheet
  (the menu appears after you reload the Sheet), or run `refreshSpreadsheet` in
  Apps Script. It updates the Subscribers tab with new sign-ups and cancellations,
  reformats every tab and rebuilds the dashboard. **Refresh dashboard** does only
  the dashboard. Neither sends email or saves a snapshot, so the daily history and
  the emails' numbers are unaffected. The first time, Google may ask you to approve
  the script again.
- **"Last 7 days" and the daily charts** need a few mornings of reports before they
  fill in. Between reports they also include the jaaps done since the last one
  (the "Now" bar in "Jaaps per day").
- **Resetting or lowering the Universal count** (admin page) doesn't lose jaaps in
  the Sheet: when the count goes down, each person's new jaaps are added up instead.
- **Deleting old data:** **Jaap Counter → Delete old data…** asks for a date
  (YYYY-MM-DD) and deletes the Daily and Snapshots rows up to and including it, after
  showing how many and asking you to confirm. Firebase and the Subscribers tab
  aren't touched. To clear all history for a fresh start, enter today's date.
  Undo with **File → Version history** if needed.

- **Sending limit:** a regular Gmail account can send to about **100 people a day**
  (a Google Workspace account about 1,500). Admins are emailed first. If the limit is
  hit, the remaining subscribers get their email the next morning.
- **One email per address:** if someone signs up twice with the same email, only
  their newest sign-up is used.
- **Changing the send time:** edit `sendHour` near the top of `Code.gs`, save, and run
  `setup` again. Running `setup` again is always safe.
- **Updating the script later:** paste the new `Code.gs` and save. If it says the web
  app changed, go to **Deploy → Manage deployments → Edit (pencil) → Version: New
  version → Deploy**.
- **Stopping all emails:** in Apps Script open **Triggers** (the alarm-clock icon)
  and delete `sendDailyReport`. To stop the hourly dashboard refresh, delete
  `refreshDashboardHourly` there. Running `setup` again brings both back.

## Troubleshooting

- **No email:** in Apps Script open **Executions** (on the left) to see each run and
  any error.
- **"Firebase … HTTP 401":** the Google account running the script must be an
  **Owner** of the Firebase project (Firebase → Project settings → Users and
  permissions), and `appsscript.json` must include the `firebase.database` scope.
- **"Unsubscribe" link missing in emails:** do step B6 (deploy as a web app).
