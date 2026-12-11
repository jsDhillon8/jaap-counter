/**
 * Jaap Counter: email reports (Google Apps Script).
 *
 * Lives in a Google Sheet (Extensions → Apps Script). Every morning it:
 *   1. reads the live counter, goal, admin list and email subscribers from
 *      Firebase (signed in as you, so it can read the private parts),
 *   2. emails the full report to every admin,
 *   3. saves a snapshot of everyone's count to the Sheet,
 *   4. emails each subscriber whose turn it is (daily, every 3 days or
 *      weekly) a shorter personal overview.
 *
 * It also formats the tabs and rebuilds the Dashboard tab (stats and charts),
 * and refreshes the Dashboard's live numbers every hour.
 *
 * Run `setup` once. Deploy it as a web app so the unsubscribe links work.
 * `sendTestEmail` previews both emails to you without saving anything.
 * `refreshSpreadsheet` (also in the Sheet's "Jaap Counter" menu) brings the
 * whole Sheet up to date on demand; `refreshDashboard` does just the dashboard.
 * Setup steps: README.md.
 */

const CONFIG = {
  firebaseUrl: "https://jaap-program-default-rtdb.firebaseio.com",
  siteUrl: "https://jsdhillon8.github.io/jaap-counter/",
  timeZone: "America/Vancouver",
  sendHour: 6, // 6 am in timeZone (Google runs it some time within that hour)
  topCount: 10, // admin email: most jaaps since last report
  leaderCount: 5, // all-time leaders shown in both emails
  keepSnapshotDays: 30, // older per-person snapshots are pruned (Daily totals are kept)
};

const FREQUENCIES = { 1: "daily", 3: "every-3-days", 7: "weekly" };
const FREQUENCY_TITLES = { 1: "daily", 3: "3-day", 7: "weekly" };
const DAY_MS = 24 * 60 * 60 * 1000;
// A subscriber is due when this much of their period has passed, so the
// daily run's small timing drift never skips a send.
const DUE_SLACK_MS = 3 * 60 * 60 * 1000;

const SHEETS = { dashboard: "Dashboard", settings: "Settings", daily: "Daily", snapshots: "Snapshots", subscribers: "Subscribers" };
const DAILY_HEADERS = ["Report time", "Total jaaps", "Jaaps since last report", "Active people", "New people", "Total people"];
const SNAPSHOT_HEADERS = ["Report time", "Name key", "Name", "Organization", "Count"];
const SUBSCRIBER_HEADERS = ["Subscription id", "Email", "Frequency", "Name key", "Subscribed", "Last sent"];
const SETTINGS_HEADERS = ["Setting", "Value", "Notes"];

/* ------------------------------------------------------------------ */
/* Entry points (run these from the Apps Script editor)               */
/* ------------------------------------------------------------------ */

/** One-time setup: tabs, settings, a starting snapshot and the daily timer. */
function setup() {
  const ss = SpreadsheetApp.getActive();
  ensureSheet_(ss, SHEETS.daily, DAILY_HEADERS);
  ensureSheet_(ss, SHEETS.snapshots, SNAPSHOT_HEADERS);
  ensureSheet_(ss, SHEETS.subscribers, SUBSCRIBER_HEADERS);
  const settings = ensureSheet_(ss, SHEETS.settings, SETTINGS_HEADERS);
  if (settings.getLastRow() < 2) {
    settings.getRange(2, 1, 1, 3).setValues([
      ["Send admin email when no new jaaps", "yes", "yes or no. Admins, goal and subscribers are managed on the website."],
    ]);
  }
  const blank = ss.getSheetByName("Sheet1");
  if (blank && blank.getLastRow() === 0 && ss.getSheets().length > 1) ss.deleteSheet(blank);

  ScriptApp.getProjectTriggers()
    .filter((t) => t.getHandlerFunction() === "sendDailyReport")
    .forEach((t) => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger("sendDailyReport")
    .timeBased()
    .everyDays(1)
    .atHour(CONFIG.sendHour)
    .inTimezone(CONFIG.timeZone)
    .create();

  ScriptApp.getProjectTriggers()
    .filter((t) => t.getHandlerFunction() === "refreshDashboardHourly")
    .forEach((t) => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger("refreshDashboardHourly").timeBased().everyHours(1).create();

  // Check Firebase access now, so a problem shows up during setup.
  const live = fetchLive_();
  // Starting point, so the first emails can show real "since" numbers.
  if (!readHistory_().length) {
    const report = buildReport(live, null, { date: "", since: "" });
    saveSnapshot_(new Date(), live, report);
  }
  refreshDashboard_(live);
  Logger.log(
    `Set up. Emails go out daily at ${CONFIG.sendHour}:00 (${CONFIG.timeZone}); the dashboard refreshes hourly. ` +
      `${live.admins.length} admin(s), ${live.subscriptions.length} subscriber(s).`,
  );
}

/** Adds a "Jaap Counter" menu to the Sheet. Runs whenever the Sheet is opened. */
function onOpen() {
  SpreadsheetApp.getUi()
    .createMenu("Jaap Counter")
    .addItem("Refresh everything", "refreshSpreadsheet")
    .addItem("Refresh dashboard", "refreshDashboard")
    .addItem("Send test email", "sendTestEmail")
    .addSeparator()
    .addItem("Delete old data…", "deleteOldData")
    .addToUi();
}

/**
 * Menu: deletes the Daily and Snapshots rows up to and including a date you type,
 * after showing how many rows that is and asking you to confirm. The live
 * data in Firebase and the Subscribers tab are not touched. Type today's
 * date to clear all history (e.g. for a fresh start after a reset); the next
 * morning's report then starts again from scratch.
 */
function deleteOldData() {
  const ui = SpreadsheetApp.getUi();
  const today = formatDate_(new Date(), "yyyy-MM-dd");
  const answer = ui.prompt(
    "Delete old data",
    `Delete Daily and Snapshots rows up to and including which date? Type it as YYYY-MM-DD.\n` +
      `Type today's date (${today}) to delete everything, including today's rows.\n` +
      "Live jaap counts in Firebase and the Subscribers tab are not affected.",
    ui.ButtonSet.OK_CANCEL,
  );
  if (answer.getSelectedButton() !== ui.Button.OK) return;
  const text = answer.getResponseText().trim();
  const day = parseDay_(text);
  // Up to and including that day: the cutoff is midnight at the start of the next day.
  const cutoff = day && parseDay_(formatDate_(new Date(day.getTime() + 36 * 60 * 60 * 1000), "yyyy-MM-dd"));
  if (!cutoff) {
    ui.alert("Delete old data", `"${text}" isn't a date like ${today}. Nothing was deleted.`, ui.ButtonSet.OK);
    return;
  }

  const plan = withLock_("Delete old data", () => countOldRows_(cutoff));
  if (!plan.daily && !plan.snapshots) {
    ui.alert("Delete old data", `There's nothing from ${text} or earlier.`, ui.ButtonSet.OK);
    return;
  }
  const sure = ui.alert(
    "Delete old data",
    `This deletes ${fmt_(plan.daily)} Daily row(s) and ${fmt_(plan.snapshots)} Snapshots row(s) from ${text} and earlier. ` +
      "The charts and the emails' \"since last report\" numbers will no longer include them. This can't be undone " +
      "(except with File → Version history). Delete?",
    ui.ButtonSet.YES_NO,
  );
  if (sure !== ui.Button.YES) return;

  const done = withLock_("Delete old data", () => ({
    daily: deleteRowsBefore_(SHEETS.daily, DAILY_HEADERS.length, cutoff),
    snapshots: deleteRowsBefore_(SHEETS.snapshots, SNAPSHOT_HEADERS.length, cutoff),
  }));
  refreshDashboard_(undefined);
  ui.alert("Delete old data", `Deleted ${fmt_(done.daily)} Daily and ${fmt_(done.snapshots)} Snapshots row(s), and refreshed the Dashboard.`, ui.ButtonSet.OK);
}

/** Midnight (in CONFIG.timeZone) at the start of a "YYYY-MM-DD" day, or null. */
function parseDay_(text) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return null;
  try {
    const date = Utilities.parseDate(text, CONFIG.timeZone, "yyyy-MM-dd");
    return formatDate_(date, "yyyy-MM-dd") === text ? date : null; // rejects e.g. 2026-02-31
  } catch (e) {
    return null;
  }
}

/** How many Daily and Snapshots rows are from before `cutoff`. */
function countOldRows_(cutoff) {
  const count = (name, width) => readDataRows_(name, width).filter((r) => isBefore_(r[0], cutoff)).length;
  return { daily: count(SHEETS.daily, DAILY_HEADERS.length), snapshots: count(SHEETS.snapshots, SNAPSHOT_HEADERS.length) };
}

function readDataRows_(name, width) {
  const sheet = SpreadsheetApp.getActive().getSheetByName(name);
  return sheet && sheet.getLastRow() > 1 ? sheet.getRange(2, 1, sheet.getLastRow() - 1, width).getValues() : [];
}

function isBefore_(value, cutoff) {
  const t = new Date(value).getTime();
  return !isNaN(t) && t < cutoff.getTime();
}

/**
 * Removes a tab's data rows dated before `cutoff`, keeping the rest in order
 * (works even if the tab was sorted by hand). Returns how many were removed.
 */
function deleteRowsBefore_(name, width, cutoff) {
  const sheet = SpreadsheetApp.getActive().getSheetByName(name);
  const rows = readDataRows_(name, width);
  const keep = rows.filter((r) => !isBefore_(r[0], cutoff));
  const removed = rows.length - keep.length;
  if (!removed) return 0;
  sheet.getRange(2, 1, rows.length, width).clearContent();
  if (keep.length) sheet.getRange(2, 1, keep.length, width).setValues(keep);
  // Delete the now-empty rows at the bottom; a sheet must keep one unfrozen row.
  const deletable = Math.min(removed, sheet.getMaxRows() - 2);
  if (deletable > 0) sheet.deleteRows(2 + keep.length, deletable);
  return removed;
}

/**
 * Brings the whole Sheet up to date now: reads Firebase, updates the
 * Subscribers tab (new sign-ups appear, cancelled ones go; "Last sent" is
 * kept), formats every tab and rebuilds the Dashboard with live numbers.
 * Safe to run any time: it sends no email and saves no snapshot, so the
 * Daily and Snapshots history (and the emails' "since" numbers) are unchanged.
 */
function refreshSpreadsheet() {
  const live = fetchLive_();
  withLock_("Subscribers tab", () => {
    const state = readSubscriberState_();
    writeSubscriberState_(dedupeSubscriptions(live.subscriptions).map((sub) => subscriberRow_(sub, state.get(sub.id) || null)));
  });
  refreshDashboard_(live);
  Logger.log(`Sheet refreshed: ${fmt_(live.total)} jaaps, ${live.users.length} people, ${live.subscriptions.length} subscription(s).`);
}

/**
 * Formats the Daily, Snapshots, Subscribers and Settings tabs and rebuilds the
 * Dashboard tab with live numbers. Sends nothing.
 */
function refreshDashboard() {
  refreshDashboard_(undefined);
}

/**
 * Called by the hourly timer: rebuilds the Dashboard with live numbers from
 * Firebase. Leaves the other tabs alone; the history is saved each morning.
 */
function refreshDashboardHourly() {
  buildDashboard_(fetchLiveOrNull_());
}

/** Called by the daily timer. */
function sendDailyReport() {
  runDaily_({ test: false });
}

/**
 * Preview: emails you the admin report and a sample subscriber email
 * (using the top person's stats). Saves nothing and emails nobody else.
 */
function sendTestEmail() {
  runDaily_({ test: true });
}

/* ------------------------------------------------------------------ */
/* Daily run                                                           */
/* ------------------------------------------------------------------ */

function runDaily_({ test }) {
  const now = new Date();
  const live = fetchLive_();
  const history = readHistory_();
  const prev = history.length ? history[history.length - 1] : null;
  const settings = readSettings_();
  const me = Session.getEffectiveUser().getEmail();
  const unsubscribeUrl = webAppUrl_();

  // 1. Admin report
  const report = buildReport(live, prev, {
    date: formatDate_(now, "EEEE, MMMM d"),
    since: prev ? formatDate_(prev.time, "MMM d, h:mm a") : "",
  });
  const adminTo = test ? [me] : live.admins;
  const quiet = report.delta === 0 && !settings.sendWhenQuiet;
  if (adminTo.length && (!quiet || test)) {
    // Addressed to you, with the other admins in BCC, so no admin sees the others' addresses.
    const bcc = adminTo.filter((email) => email.toLowerCase() !== me.toLowerCase());
    sendMail_(me, (test ? "[Test] " : "") + report.subject, renderEmail(report, CONFIG), bcc);
  } else if (!adminTo.length) {
    Logger.log("No admins: add one on the admin dashboard.");
  }

  if (test) {
    const sample = live.users.slice().sort((a, b) => b.count - a.count)[0];
    const sub = { id: "TEST", email: me, frequency: 7, nameKey: sample ? sample.key : "" };
    const baseline = pickBaseline_(history, null, 7, now);
    const userReport = buildUserReport(live, baseline, sub, userLabels_(now, baseline));
    sendMail_(me, "[Test] " + userReport.subject, renderUserEmail(userReport, CONFIG, unsubscribeUrl, sub));
    return;
  }

  // 2. Snapshot (after the admin report, so "since last report" is right)
  saveSnapshot_(now, live, report);
  history.push({ time: now, total: live.total, delta: report.delta, counts: new Map(live.users.map((u) => [u.key, u.count])) });
  pruneSnapshots_(now);

  // 3. Subscriber emails. Locked so a manual refresh can't overwrite "Last sent" mid-run.
  withLock_("Subscriber emails", () => sendSubscriberEmails_(live, history, now, unsubscribeUrl), 10 * 60 * 1000);

  // 4. Dashboard. The emails have already gone out, so a problem here only gets logged.
  try {
    refreshDashboard_(live);
  } catch (e) {
    Logger.log(`Dashboard not updated: ${e.message}`);
  }
}

function sendSubscriberEmails_(live, history, now, unsubscribeUrl) {
  const state = readSubscriberState_();
  const rows = [];
  for (const sub of dedupeSubscriptions(live.subscriptions)) {
    const lastSent = state.get(sub.id) || null;
    let sentAt = lastSent;
    if (isDue(lastSent, sub.frequency, now)) {
      if (MailApp.getRemainingDailyQuota() < 1) {
        Logger.log(`Daily email limit reached; ${sub.email} will get theirs tomorrow.`);
      } else {
        const baseline = pickBaseline_(history.slice(0, -1), lastSent, sub.frequency, now);
        const userReport = buildUserReport(live, baseline, sub, userLabels_(now, baseline));
        sendMail_(sub.email, userReport.subject, renderUserEmail(userReport, CONFIG, unsubscribeUrl, sub));
        sentAt = now;
      }
    }
    rows.push(subscriberRow_(sub, sentAt));
  }
  writeSubscriberState_(rows);
}

/** One row of the Subscribers tab. */
function subscriberRow_(sub, lastSent) {
  return [sub.id, sub.email, FREQUENCIES[sub.frequency] || sub.frequency, sub.nameKey || "", sub.createdAt ? new Date(sub.createdAt) : "", lastSent || ""];
}

/**
 * Runs `fn` holding the script lock, so the timers and manual refreshes can't
 * write the same tab at once. Waits up to `waitMs`; throws if it can't get it.
 */
function withLock_(what, fn, waitMs) {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(waitMs || 60 * 1000)) throw new Error(`${what}: another run is busy; try again in a minute.`);
  try {
    return fn();
  } finally {
    lock.releaseLock();
  }
}

/** `bcc`: optional list of addresses that get a blind copy. */
function sendMail_(to, subject, htmlBody, bcc) {
  const message = { to, subject, htmlBody, name: "Jaap Counter" };
  if (bcc && bcc.length) message.bcc = bcc.join(",");
  MailApp.sendEmail(message);
}

function formatDate_(date, pattern) {
  return Utilities.formatDate(date, CONFIG.timeZone, pattern);
}

function userLabels_(now, baseline) {
  return {
    date: formatDate_(now, "EEEE, MMMM d"),
    since: baseline ? formatDate_(baseline.time, "MMM d") : "",
  };
}

/** The deployed web app's URL (for unsubscribe links), or null if not deployed. */
function webAppUrl_() {
  try {
    return ScriptApp.getService().getUrl() || null;
  } catch (e) {
    return null;
  }
}

/* ------------------------------------------------------------------ */
/* Unsubscribe web app                                                 */
/* ------------------------------------------------------------------ */

const SUB_ID_PATTERN = /^[A-Za-z0-9_-]{20,40}$/;

/** Unsubscribe page. Asks for a click first, so link scanners can't unsubscribe people. */
function doGet(e) {
  const id = e && e.parameter ? String(e.parameter.u || "") : "";
  const valid = SUB_ID_PATTERN.test(id);
  const body = valid
    ? `<h1>Unsubscribe from Jaap Counter emails?</h1>
       <p>You'll stop getting email overviews. You can sign up again on the site any time.</p>
       <button id="go" onclick="go()">Unsubscribe</button>
       <p id="msg"></p>
       <script>
         function go() {
           var b = document.getElementById('go'); b.disabled = true; b.textContent = 'Unsubscribing…';
           google.script.run
             .withSuccessHandler(function () { b.style.display = 'none'; document.getElementById('msg').textContent = "Done. You won't get any more emails."; })
             .withFailureHandler(function () { b.disabled = false; b.textContent = 'Unsubscribe'; document.getElementById('msg').textContent = 'Something went wrong. Please try again.'; })
             .unsubscribe(${JSON.stringify(id)});
         }
       </script>`
    : `<h1>Link not recognized</h1><p>You can manage email updates in the Email updates section of the <a href="${CONFIG.siteUrl}" target="_top">Jaap Counter</a>.</p>`;
  return HtmlService.createHtmlOutput(
    `<div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Arial,sans-serif;max-width:420px;margin:48px auto;padding:0 16px;color:#292524;text-align:center">
       <style>h1{font-size:22px}button{background:#d97706;color:#fff;border:0;border-radius:999px;padding:10px 24px;font-size:15px;font-weight:600;cursor:pointer}button:disabled{opacity:.6}p{color:#57534e;font-size:15px}</style>
       ${body}
     </div>`,
  )
    .setTitle("Jaap Counter emails")
    .addMetaTag("viewport", "width=device-width, initial-scale=1");
}

/** Called from the unsubscribe page. */
function unsubscribe(id) {
  if (!SUB_ID_PATTERN.test(String(id))) throw new Error("Bad link");
  firebaseRequest_(`subscriptions/${id}`, "delete");
  return true;
}

/* ------------------------------------------------------------------ */
/* Firebase (REST, authorised as the script owner)                     */
/* ------------------------------------------------------------------ */

function firebaseRequest_(path, method) {
  const url = `${CONFIG.firebaseUrl}/${path}.json?access_token=${encodeURIComponent(ScriptApp.getOAuthToken())}`;
  const res = UrlFetchApp.fetch(url, { method: method || "get", muteHttpExceptions: true });
  const code = res.getResponseCode();
  if (code !== 200) {
    throw new Error(
      `Firebase ${path}: HTTP ${code} ${res.getContentText().slice(0, 200)}. ` +
        "Check that this Google account is an owner of the Firebase project and that appsscript.json lists the firebase.database scope.",
    );
  }
  return JSON.parse(res.getContentText());
}

function fetchLive_() {
  const total = Number(firebaseRequest_("globalCount")) || 0;
  const rawUsers = firebaseRequest_("users") || {};
  const users = Object.keys(rawUsers).map((key) => {
    const u = rawUsers[key] || {};
    return {
      key,
      name: typeof u.name === "string" && u.name ? u.name : key,
      organization: typeof u.affiliation === "string" ? canonicalOrg_(u.affiliation) : "",
      count: Number(u.count) || 0,
    };
  });
  const goal = Number(firebaseRequest_("settings/goal")) || null;
  const rawAdmins = firebaseRequest_("admins") || {};
  const admins = [...new Set(Object.keys(rawAdmins).filter((k) => rawAdmins[k] === true).map((k) => k.replace(/,/g, ".")))];
  const rawSubs = firebaseRequest_("subscriptions") || {};
  const subscriptions = Object.keys(rawSubs).map((id) => ({ id, ...rawSubs[id] }));
  return { total, users, goal, admins, subscriptions };
}

/* ------------------------------------------------------------------ */
/* Sheet storage                                                       */
/* ------------------------------------------------------------------ */

function ensureSheet_(ss, name, headers) {
  let sheet = ss.getSheetByName(name);
  if (!sheet) sheet = ss.insertSheet(name);
  if (sheet.getLastRow() === 0) {
    sheet.getRange(1, 1, 1, headers.length).setValues([headers]);
    sheet.setFrozenRows(1);
  }
  return sheet;
}

function readSettings_() {
  const sheet = SpreadsheetApp.getActive().getSheetByName(SHEETS.settings);
  const rows = sheet && sheet.getLastRow() > 1 ? sheet.getRange(2, 1, sheet.getLastRow() - 1, 2).getValues() : [];
  const row = rows.find((r) => String(r[0]).trim().toLowerCase().startsWith("send admin email"));
  return { sendWhenQuiet: !row || !/^(no|n|false|0)$/i.test(String(row[1]).trim()) };
}

/**
 * Past snapshots, oldest first: [{ time, total, delta, counts: Map(key → count) }].
 * Totals come from the Daily tab; per-person counts from Snapshots (recent ones only).
 */
function readHistory_() {
  const ss = SpreadsheetApp.getActive();
  const daily = ss.getSheetByName(SHEETS.daily);
  const snaps = ss.getSheetByName(SHEETS.snapshots);
  if (!daily || daily.getLastRow() < 2) return [];

  const counts = new Map(); // time ms → Map
  if (snaps && snaps.getLastRow() > 1) {
    const rows = snaps.getRange(2, 1, snaps.getLastRow() - 1, SNAPSHOT_HEADERS.length).getValues();
    for (const r of rows) {
      const t = new Date(r[0]).getTime();
      if (!counts.has(t)) counts.set(t, new Map());
      counts.get(t).set(String(r[1]), Number(r[4]) || 0);
    }
  }
  return daily
    .getRange(2, 1, daily.getLastRow() - 1, DAILY_HEADERS.length)
    .getValues()
    .map((r) => {
      const time = new Date(r[0]);
      return {
        time,
        total: Number(r[1]) || 0,
        delta: r[2] === "" ? null : Number(r[2]),
        counts: counts.get(time.getTime()) || null,
      };
    })
    .sort((a, b) => a.time - b.time);
}

function saveSnapshot_(time, live, report) {
  const ss = SpreadsheetApp.getActive();
  const daily = ss.getSheetByName(SHEETS.daily);
  const snaps = ss.getSheetByName(SHEETS.snapshots);
  daily.appendRow([
    time,
    live.total,
    report.delta === null ? "" : report.delta,
    report.activeCount,
    report.newPeople.length,
    live.users.length,
  ]);
  const rows = live.users.map((u) => [time, u.key, u.name, u.organization, u.count]);
  if (!rows.length) return;
  // A range can't reach past the sheet's last row, so grow the sheet first.
  const needed = snaps.getLastRow() + rows.length;
  if (needed > snaps.getMaxRows()) snaps.insertRowsAfter(snaps.getMaxRows(), needed - snaps.getMaxRows());
  snaps.getRange(snaps.getLastRow() + 1, 1, rows.length, SNAPSHOT_HEADERS.length).setValues(rows);
}

/** Drop per-person snapshot rows older than keepSnapshotDays (they're in time order). */
function pruneSnapshots_(now) {
  const snaps = SpreadsheetApp.getActive().getSheetByName(SHEETS.snapshots);
  if (!snaps || snaps.getLastRow() < 2) return;
  const cutoff = now.getTime() - CONFIG.keepSnapshotDays * DAY_MS;
  const times = snaps.getRange(2, 1, snaps.getLastRow() - 1, 1).getValues();
  let old = 0;
  while (old < times.length && new Date(times[old][0]).getTime() < cutoff) old++;
  if (old > 0) snaps.deleteRows(2, old);
}

/** Map(subscription id → last sent Date) from the Subscribers tab. */
function readSubscriberState_() {
  const sheet = SpreadsheetApp.getActive().getSheetByName(SHEETS.subscribers);
  const state = new Map();
  if (!sheet || sheet.getLastRow() < 2) return state;
  for (const r of sheet.getRange(2, 1, sheet.getLastRow() - 1, SUBSCRIBER_HEADERS.length).getValues()) {
    if (r[0] && r[5]) state.set(String(r[0]), new Date(r[5]));
  }
  return state;
}

/** Rewrite the Subscribers tab (removed subscriptions disappear from it). */
function writeSubscriberState_(rows) {
  const sheet = SpreadsheetApp.getActive().getSheetByName(SHEETS.subscribers);
  if (sheet.getLastRow() > 1) sheet.getRange(2, 1, sheet.getLastRow() - 1, SUBSCRIBER_HEADERS.length).clearContent();
  if (rows.length) sheet.getRange(2, 1, rows.length, SUBSCRIBER_HEADERS.length).setValues(rows);
}

/* ------------------------------------------------------------------ */
/* Sheet formatting and dashboard                                      */
/* ------------------------------------------------------------------ */

const DATE_TIME_FORMAT = "mmm d, yyyy h:mm am/pm";
const NUMBER_FORMAT = "#,##0";
const SIGNED_FORMAT = "+#,##0;-#,##0;0";
const DASH_TREND_REPORTS = 60; // reports shown in the "per day" and "over time" charts
const DASH_TOP_PEOPLE = 10;
const DASH_DATA_COL = 11; // column K: the charts' data, to the right of the dashboard
const DASH_CHART_WIDTH = 490; // px; four 125 px columns
const DASH_CHART_HEIGHT = 300;
/**
 * School colours for organization tags and chart slices, keyed by the name
 * people pick on the site (matched ignoring case, spaces and punctuation).
 * All six were supplied by the club.
 */
const ORG_COLORS = {
  sfu: "#962B2D", // SFU
  ubc: "#0F1D41", // UBC
  uvic: "#1A5292", // UVic
  kpu: "#8C2133", // KPU
  capu: "#0380A3", // CapU
  douglas: "#C0D42E", // Douglas
};
/** How each school is written (old spellings like "Cap U" are shown this way). */
const ORG_NAMES = { sfu: "SFU", ubc: "UBC", kpu: "KPU", capu: "CapU", douglas: "Douglas", uvic: "UVic" };
const ORG_ALIASES = { capilano: "capu", capilanouniversity: "capu", universityofvictoria: "uvic", douglascollege: "douglas", kwantlen: "kpu", simonfraser: "sfu" };
// Other organizations get these greys, in order, so the school colours stand out.
const DASH_PIE_COLORS = ["#57534e", "#a8a29e", "#78716c", "#d6d3d1", "#44403c", "#8f8a85", "#292524", "#c4c0bc"];
const OTHER_SLICE_COLOR = "#e7e5e4"; // the pie's "Other" (tiny slices grouped): lightest grey
const PACE_MIN_HOURS = 6; // no goal forecast until there's this much data
const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

/** Formats the tabs and rebuilds the Dashboard. `live`: Firebase data if already read. */
function refreshDashboard_(live) {
  formatSheets_();
  buildDashboard_(live === undefined ? fetchLiveOrNull_() : live);
}

/** Live Firebase data, or null (the Dashboard then shows the last report's numbers). */
function fetchLiveOrNull_() {
  try {
    return fetchLive_();
  } catch (e) {
    Logger.log(`Dashboard: couldn't read Firebase, so it shows the last report's numbers (${e.message}).`);
    return null;
  }
}

/* --- Data tabs ---------------------------------------------------- */

function sheetStyles_() {
  const n = NUMBER_FORMAT;
  return [
    { name: SHEETS.daily, headers: DAILY_HEADERS, widths: [170, 110, 180, 110, 100, 110], formats: [DATE_TIME_FORMAT, n, n, n, n, n], tab: C.accent },
    { name: SHEETS.snapshots, headers: SNAPSHOT_HEADERS, widths: [170, 170, 190, 150, 90], formats: [DATE_TIME_FORMAT, "@", "@", "@", n], tab: "#a8a29e", orgColumn: 4 },
    { name: SHEETS.subscribers, headers: SUBSCRIBER_HEADERS, widths: [230, 250, 120, 170, 170, 170], formats: ["@", "@", "@", "@", DATE_TIME_FORMAT, DATE_TIME_FORMAT], tab: "#0f766e" },
    { name: SHEETS.settings, headers: SETTINGS_HEADERS, widths: [300, 90, 460], formats: ["@", "@", "@"], tab: "#78716c", wrap: true },
  ];
}

/** Header style, column widths, number formats and banded rows on every data tab. */
function formatSheets_() {
  const ss = SpreadsheetApp.getActive();
  for (const style of sheetStyles_()) {
    const sheet = ss.getSheetByName(style.name);
    if (sheet) formatSheet_(sheet, style);
  }
}

function formatSheet_(sheet, style) {
  const cols = style.headers.length;
  const rows = sheet.getMaxRows();
  sheet.setFrozenRows(1);
  sheet.setRowHeight(1, 32);
  sheet
    .getRange(1, 1, 1, cols)
    .setFontWeight("bold")
    .setFontColor("#ffffff")
    .setVerticalAlignment("middle");
  style.widths.forEach((w, i) => sheet.setColumnWidth(i + 1, w));
  if (rows > 1) style.formats.forEach((f, i) => sheet.getRange(2, i + 1, rows - 1, 1).setNumberFormat(f));

  // Re-applied every time, so it also covers rows added since.
  sheet.getBandings().forEach((b) => b.remove());
  sheet
    .getRange(1, 1, rows, cols)
    .applyRowBanding(SpreadsheetApp.BandingTheme.LIGHT_GREY, true, false)
    .setHeaderRowColor(C.accentDark)
    .setFirstRowColor("#ffffff")
    .setSecondRowColor(C.bg);
  if (style.wrap && rows > 1) sheet.getRange(2, 1, rows - 1, cols).setWrap(true).setVerticalAlignment("top");
  sheet.setTabColor(style.tab);
  if (style.orgColumn && rows > 1) orgTagRules_(sheet, sheet.getRange(2, style.orgColumn, rows - 1, 1));
}

/** Colour each school's name in `range` with its school colour (as a tag), via conditional formatting. */
function orgTagRules_(sheet, range) {
  const rules = Object.keys(ORG_NAMES).map((key) =>
    SpreadsheetApp.newConditionalFormatRule()
      .whenFormulaSatisfied(`=REGEXREPLACE(LOWER(${range.getCell(1, 1).getA1Notation()}),"[^a-z]","")="${key}"`)
      .setBackground(ORG_COLORS[key])
      .setFontColor(tagTextColor_(ORG_COLORS[key]))
      .setBold(true)
      .setRanges([range])
      .build(),
  );
  sheet.setConditionalFormatRules(rules);
}

/** White text on dark tag colours, near-black on light ones (e.g. Douglas lime), for readability. */
function tagTextColor_(hex) {
  const n = parseInt(String(hex).replace("#", ""), 16);
  const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  });
  const luminance = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  // Pick whichever of white or near-black has more contrast.
  return (1.05 / (luminance + 0.05)) >= ((luminance + 0.05) / 0.05) ? "#ffffff" : C.text;
}

/** The colour key for an organization name, or null if it isn't one of the schools. */
function orgKey_(name) {
  const k = String(name || "").toLowerCase().replace(/[^a-z]/g, "");
  if (ORG_COLORS[k]) return k;
  return ORG_ALIASES[k] || null;
}

/** A school's listed spelling ("Cap U" → "CapU"); other names come back trimmed. */
function canonicalOrg_(name) {
  const key = orgKey_(name);
  return key ? ORG_NAMES[key] : String(name || "").trim();
}

/** One colour per organization name: its school colour, or the next grey. */
function orgColors_(names) {
  let next = 0;
  return names.map((name) => {
    const key = orgKey_(name);
    return key ? ORG_COLORS[key] : DASH_PIE_COLORS[next++ % DASH_PIE_COLORS.length];
  });
}

/** Paint organization cells (one per row, from `row` down) as coloured tags. */
function dashOrgTags_(sheet, row, col, names) {
  orgColors_(names).forEach((color, i) => {
    sheet.getRange(row + i, col).setBackground(color).setFontColor(tagTextColor_(color)).setFontWeight("bold");
  });
}

/* --- Reading the tabs --------------------------------------------- */

/** Rows of the Daily tab, oldest first. */
function readDailyRows_() {
  const sheet = SpreadsheetApp.getActive().getSheetByName(SHEETS.daily);
  if (!sheet || sheet.getLastRow() < 2) return [];
  return sheet
    .getRange(2, 1, sheet.getLastRow() - 1, DAILY_HEADERS.length)
    .getValues()
    .map((r) => ({
      time: new Date(r[0]),
      total: Number(r[1]) || 0,
      delta: r[2] === "" ? null : Number(r[2]) || 0,
      active: Number(r[3]) || 0,
      newPeople: Number(r[4]) || 0,
      people: Number(r[5]) || 0,
    }))
    .filter((r) => !isNaN(r.time.getTime()))
    .sort((a, b) => a.time - b.time);
}

/** Snapshots grouped by report, oldest first: [{ time, people: [{ key, name, organization, count }] }]. */
function readSnapshotGroups_() {
  const sheet = SpreadsheetApp.getActive().getSheetByName(SHEETS.snapshots);
  if (!sheet || sheet.getLastRow() < 2) return [];
  const groups = new Map();
  for (const r of sheet.getRange(2, 1, sheet.getLastRow() - 1, SNAPSHOT_HEADERS.length).getValues()) {
    const time = new Date(r[0]);
    if (isNaN(time.getTime())) continue;
    const t = time.getTime();
    if (!groups.has(t)) groups.set(t, { time, people: [] });
    groups.get(t).people.push({ key: String(r[1]), name: String(r[2] || r[1]), organization: canonicalOrg_(r[3]), count: Number(r[4]) || 0 });
  }
  return [...groups.values()].sort((a, b) => a.time - b.time);
}

function countSubscribers_() {
  const sheet = SpreadsheetApp.getActive().getSheetByName(SHEETS.subscribers);
  if (!sheet || sheet.getLastRow() < 2) return 0;
  return sheet
    .getRange(2, 1, sheet.getLastRow() - 1, 1)
    .getValues()
    .filter((r) => r[0] !== "").length;
}

/* --- Analytics ---------------------------------------------------- */

/**
 * Everything the dashboard shows, worked out from the Daily and Snapshots
 * tabs, plus live Firebase data when there is some (`live`: fetchLive_()'s
 * result, or null). Null if there are no reports yet. "Last N days" means the
 * reports of the last N mornings; each report covers the day before it.
 */
function buildDashboardStats(daily, snapshots, live, subscriberCount, now) {
  if (!daily.length) return null;
  const latest = daily[daily.length - 1];
  const end = latest.time.getTime();
  const snap = snapshots.length ? snapshots[snapshots.length - 1] : null;
  const snapCounts = snap ? new Map(snap.people.map((p) => [p.key, p.count])) : null;

  // Right now when Firebase was readable, otherwise as of the latest report.
  const current = live
    ? {
        isLive: true,
        time: now,
        total: live.total,
        people: live.users.length,
        sinceReport: jaapsSince_(live.total, live.users, latest.total, snapCounts),
        active: snapCounts ? live.users.filter((u) => u.count > (snapCounts.get(u.key) || 0)).length : 0,
      }
    : { isLive: false, time: latest.time, total: latest.total, people: latest.people, sinceReport: null, active: latest.active };

  // Reports from `fromDays` back to `toDays` back (slack absorbs the timer's drift).
  const windowSum = (fromDays, toDays) => {
    const from = end - fromDays * DAY_MS + DUE_SLACK_MS;
    const to = end - toDays * DAY_MS + DUE_SLACK_MS;
    let sum = 0;
    let reports = 0;
    let newPeople = 0;
    for (const r of daily) {
      const t = r.time.getTime();
      if (t > from && t <= to && r.delta !== null) {
        sum += r.delta;
        reports += 1;
        newPeople += r.newPeople;
      }
    }
    return { sum, reports, newPeople };
  };
  // The last 7 / 30 days also include the jaaps since the latest report (live).
  const sinceNow = current.sinceReport || 0;
  const week = windowSum(7, 0);
  week.sum += sinceNow;
  const prevWeek = windowSum(14, 7);
  const month = windowSum(30, 0);
  month.sum += sinceNow;
  const weekChange = prevWeek.reports && prevWeek.sum ? (week.sum - prevWeek.sum) / prevWeek.sum : null;

  const withDelta = daily.filter((r) => r.delta !== null);
  const best = withDelta.reduce((b, r) => (!b || r.delta > b.delta ? r : b), null);

  // Average jaaps by the weekday they were done on (the day before each report).
  const byDay = WEEKDAYS.map((day) => ({ day, sum: 0, n: 0 }));
  for (const r of withDelta) {
    const day = formatDate_(new Date(r.time.getTime() - DAY_MS / 2), "EEE");
    const slot = byDay.find((d) => d.day === day);
    if (slot) {
      slot.sum += r.delta;
      slot.n += 1;
    }
  }

  // Pace: jaaps per day of real time, from the oldest report in the last 30
  // days up to now (live total when there is one). Null until there are
  // PACE_MIN_HOURS of data, so one busy hour isn't stretched into a forecast.
  const paceFrom = daily.find((r) => r.time.getTime() >= current.time.getTime() - 30 * DAY_MS) || latest;
  const paceDays = (current.time.getTime() - paceFrom.time.getTime()) / DAY_MS;
  // Added up from the reports' jaaps (not total − total), so a reset doesn't zero it.
  const paceJaaps =
    daily.reduce((sum, r) => (r.time.getTime() > paceFrom.time.getTime() && r.delta !== null ? sum + r.delta : sum), 0) + sinceNow;
  const pace = paceDays * 24 >= PACE_MIN_HOURS ? paceJaaps / paceDays : null;

  const goal = live ? live.goal : null;
  let goalInfo = null;
  if (goal) {
    const left = Math.max(0, goal - current.total);
    goalInfo = {
      goal,
      left,
      fraction: Math.min(1, current.total / goal),
      eta: left > 0 && pace > 0 ? new Date(current.time.getTime() + Math.ceil(left / pace) * DAY_MS) : null,
    };
  }

  // People and organizations (live, or from the latest snapshot), compared with a week before.
  const cutoff = current.time.getTime() - 7 * DAY_MS + DUE_SLACK_MS;
  const older = snapshots.filter((s) => s.time.getTime() <= cutoff);
  const weekAgo = older.length ? older[older.length - 1] : null;
  const before = weekAgo ? new Map(weekAgo.people.map((p) => [p.key, p.count])) : null;
  const people = (live ? live.users : snap ? snap.people : []).map((p) => ({
    ...p,
    week: before ? Math.max(0, p.count - (before.get(p.key) || 0)) : null,
  }));

  const orgMap = new Map();
  for (const p of people) {
    const name = p.organization || "Not set";
    const org = orgMap.get(name) || { name, people: 0, total: 0, week: before ? 0 : null };
    org.people += 1;
    org.total += p.count;
    if (before) org.week += p.week;
    orgMap.set(name, org);
  }

  return {
    latest,
    current,
    previousDelta: daily.length > 1 ? daily[daily.length - 2].delta : null,
    week,
    weekChange,
    month,
    pace,
    paceDays,
    best,
    // Plus a "Now" bar for the jaaps since the latest report, when live.
    trend: withDelta
      .slice(current.isLive ? -(DASH_TREND_REPORTS - 1) : -DASH_TREND_REPORTS)
      .concat(current.isLive ? [{ time: now, label: "Now", delta: current.sinceReport, total: current.total }] : []),
    weekdays: byDay.map((d) => ({ day: d.day, average: d.n ? d.sum / d.n : 0 })),
    goal: goalInfo,
    orgs: [...orgMap.values()].sort((a, b) => b.total - a.total || a.name.localeCompare(b.name)),
    top: people.sort((a, b) => b.count - a.count || a.name.localeCompare(b.name)).slice(0, DASH_TOP_PEOPLE),
    hasWeekAgo: Boolean(before),
    subscriberCount,
  };
}

/* --- Dashboard tab ------------------------------------------------ */

function buildDashboard_(live) {
  // The hourly and morning runs can overlap; only one may rebuild at a time.
  try {
    withLock_("Dashboard", () => buildDashboardLocked_(live), 2 * 60 * 1000);
  } catch (e) {
    if (!/another run is busy/.test(e.message)) throw e;
    Logger.log("Dashboard: another refresh is running; skipped.");
  }
}

function buildDashboardLocked_(live) {
  const ss = SpreadsheetApp.getActive();
  const subscriberCount = live ? dedupeSubscriptions(live.subscriptions).length : countSubscribers_();
  const stats = buildDashboardStats(readDailyRows_(), readSnapshotGroups_(), live, subscriberCount, new Date());

  const sheet = ss.getSheetByName(SHEETS.dashboard) || ss.insertSheet(SHEETS.dashboard, 0);
  if (sheet.getIndex() !== 1) {
    ss.setActiveSheet(sheet);
    ss.moveActiveSheet(1);
  }
  // Start from a blank tab every time.
  sheet.getCharts().forEach((c) => sheet.removeChart(c));
  sheet.getBandings().forEach((b) => b.remove());
  sheet.getRange(1, 1, sheet.getMaxRows(), sheet.getMaxColumns()).breakApart();
  sheet.clear();
  sheet.setHiddenGridlines(true);
  sheet.setTabColor(C.accentDark);
  sheet.setFrozenRows(0);
  for (let c = 1; c <= 8; c++) sheet.setColumnWidth(c, 125);
  sheet.setColumnWidth(9, 40);
  sheet.setColumnWidth(10, 40);
  [110, 90, 100].forEach((w, i) => sheet.setColumnWidth(DASH_DATA_COL + i, w));

  sheet.getRange("A1:H1").merge().setValue("Jaap Counter dashboard").setFontSize(20).setFontWeight("bold").setFontColor(C.text);
  sheet.setRowHeight(1, 40);
  const updated = `Updated ${formatDate_(new Date(), "MMM d, yyyy h:mm a")}`;
  if (!stats) {
    sheet.getRange("A2:H2").merge().setValue(`${updated} · No reports yet. Run setup first.`).setFontColor(C.muted);
    return;
  }
  sheet
    .getRange("A2:H2")
    .merge()
    .setValue(
      `${updated} · ${stats.current.isLive ? "Live numbers; refreshes hourly" : "Couldn't reach Firebase, so these are the last report's numbers"}` +
        ` · Daily charts from the morning reports (latest ${formatDate_(stats.latest.time, "MMM d, h:mm a")})` +
        (stats.current.isLive ? `, plus "Now" for the jaaps since then` : ""),
    )
    .setFontColor(C.muted);

  // Stat tiles
  const s = stats;
  const pctOf = (part, whole) => (whole ? `${Math.round((part / whole) * 100)}%` : "");
  const cur = s.current;
  dashTile_(sheet, 4, 1, "Total jaaps", cur.total, `as of ${formatDate_(cur.time, cur.isLive ? "MMM d, h:mm a" : "MMM d")}`);
  if (cur.isLive) {
    dashTile_(
      sheet, 4, 3, "Since last report", cur.sinceReport,
      s.latest.delta === null ? `since ${formatDate_(s.latest.time, "MMM d, h:mm a")}` : `last report: +${fmt_(s.latest.delta)}`,
      SIGNED_FORMAT,
    );
  } else {
    dashTile_(
      sheet, 4, 3, "Last report",
      s.latest.delta === null ? "–" : s.latest.delta,
      s.previousDelta === null || s.previousDelta === undefined ? "" : `report before: +${fmt_(s.previousDelta)}`,
      SIGNED_FORMAT,
    );
  }
  dashTile_(
    sheet, 4, 5, "Last 7 days", s.week.sum,
    s.weekChange === null ? "no earlier week to compare" : `${s.weekChange >= 0 ? "▲" : "▼"} ${Math.abs(Math.round(s.weekChange * 100))}% vs the week before`,
  );
  dashTile_(sheet, 4, 7, "Last 30 days", s.month.sum, s.pace === null ? `pace after ${PACE_MIN_HOURS} hours of data` : `pace: about ${fmt_(s.pace)} a day`);
  dashTile_(sheet, 8, 1, "Best day", s.best ? s.best.delta : "–", s.best ? `report of ${formatDate_(s.best.time, "MMM d, yyyy")}` : "");
  dashTile_(sheet, 8, 3, "People", cur.people, `+${fmt_(s.week.newPeople)} new in the last 7 days`);
  dashTile_(sheet, 8, 5, cur.isLive ? "Active since last report" : "Active (last report)", cur.active, cur.people ? `${pctOf(cur.active, cur.people)} of everyone` : "");
  dashTile_(sheet, 8, 7, "Email subscribers", s.subscriberCount, cur.people ? `${pctOf(s.subscriberCount, cur.people)} of people` : "");
  sheet.setRowHeight(7, 10);

  // Goal
  const goalText = sheet.getRange("A12:H12").merge().setFontSize(11).setFontColor(C.text);
  if (s.goal) {
    const g = s.goal;
    const pct = g.fraction * 100;
    const pace =
      g.left === 0
        ? "reached! 🎉"
        : g.eta
          ? `${fmt_(g.left)} to go · at about ${fmt_(s.pace)} a day, reached around ${formatDate_(g.eta, "MMM d, yyyy")}`
          : `${fmt_(g.left)} to go · forecast after ${PACE_MIN_HOURS} hours of data`;
    goalText.setValue(`Goal: ${fmt_(cur.total)} of ${fmt_(g.goal)} (${pct.toFixed(pct < 10 ? 1 : 0)}%) · ${pace}`);
    sheet
      .getRange("A13:H13")
      .merge()
      .setFormula(`=SPARKLINE(${g.fraction.toFixed(4)},{"charttype","bar";"max",1;"color1","${C.accent}"})`);
    sheet.setRowHeight(13, 22);
  } else {
    goalText.setValue("No goal set. Admins can set one on the admin dashboard.").setFontColor(C.muted);
  }

  // Chart data (to the right): daily trend, then weekday averages.
  const col = DASH_DATA_COL;
  sheet.getRange(1, col, 1, 3).merge().setValue("Chart data (filled in by the script)").setFontColor(C.muted).setFontSize(9);
  const trendRow = 3;
  const trend = s.trend.map((r) => [r.label || formatDate_(r.time, "MMM d"), r.delta, r.total]);
  dashTable_(sheet, trendRow, col, ["Report", "Jaaps", "Total"], trend, [null, NUMBER_FORMAT, NUMBER_FORMAT]);
  const dayRow = trendRow + trend.length + 3;
  dashTable_(sheet, dayRow, col, ["Day", "Average"], s.weekdays.map((d) => [d.day, Math.round(d.average)]), [null, NUMBER_FORMAT]);

  const chartRow = 15;
  if (trend.length) {
    const dates = sheet.getRange(trendRow, col, trend.length + 1, 1);
    dashChart_(sheet, Charts.ChartType.COLUMN, [sheet.getRange(trendRow, col, trend.length + 1, 2)], chartRow, 1, "Jaaps per day", { colors: [C.accent] });
    dashChart_(sheet, Charts.ChartType.LINE, [dates, sheet.getRange(trendRow, col + 2, trend.length + 1, 1)], chartRow, 5, "Total jaaps over time", {
      colors: [C.accentDark],
      lineWidth: 3,
    });
  } else {
    sheet.getRange(chartRow, 1, 1, 8).merge().setValue("The daily charts appear after the second morning report.").setFontColor(C.muted);
  }

  // Tables: organizations and top people.
  const tableRow = chartRow + 16;
  const week = (v) => (v === null ? "–" : v);
  dashHeading_(sheet, tableRow, 1, "By organization");
  dashTable_(
    sheet, tableRow + 1, 1,
    ["Organization", "People", "Jaaps", "Last 7 days"],
    s.orgs.map((o) => [o.name, o.people, o.total, week(o.week)]),
    [null, NUMBER_FORMAT, NUMBER_FORMAT, SIGNED_FORMAT],
  );
  dashOrgTags_(sheet, tableRow + 2, 1, s.orgs.map((o) => o.name));
  dashHeading_(sheet, tableRow, 5, `Top ${DASH_TOP_PEOPLE} all time`);
  dashTable_(
    sheet, tableRow + 1, 5,
    ["Name", "Organization", "Jaaps", "Last 7 days"],
    s.top.map((p) => [p.name, p.organization || "Not set", p.count, week(p.week)]),
    [null, null, NUMBER_FORMAT, SIGNED_FORMAT],
  );
  // Same colour for the same organization in both tables and the chart.
  const orgColorList = orgColors_(s.orgs.map((o) => o.name));
  const orgColorByName = new Map(s.orgs.map((o, i) => [o.name, orgColorList[i]]));
  s.top.forEach((p, i) => {
    const color = orgColorByName.get(p.organization || "Not set");
    if (color) sheet.getRange(tableRow + 2 + i, 6).setBackground(color).setFontColor(tagTextColor_(color)).setFontWeight("bold");
  });
  if (!s.hasWeekAgo) {
    sheet.getRange(tableRow, 3, 1, 2).merge().setValue("Last 7 days: after a week of reports").setFontColor(C.muted).setFontSize(9).setHorizontalAlignment("right");
  }

  // Bottom charts: organization share and weekday pattern.
  const bottomRow = tableRow + 2 + Math.max(s.orgs.length, s.top.length, 1) + 2;
  if (s.orgs.length) {
    const orgRows = s.orgs.length + 1;
    dashChart_(
      sheet, Charts.ChartType.PIE,
      [sheet.getRange(tableRow + 1, 1, orgRows, 1), sheet.getRange(tableRow + 1, 3, orgRows, 1)],
      bottomRow, 1, "Share of jaaps by organization",
      {
        colors: orgColors_(s.orgs.map((o) => o.name)),
        pieResidueSliceColor: OTHER_SLICE_COLOR,
        legend: { position: "right" },
        pieHole: 0.45,
        sliceVisibilityThreshold: 0.02,
      },
    );
  }
  if (trend.length) {
    dashChart_(sheet, Charts.ChartType.COLUMN, [sheet.getRange(dayRow, col, 8, 2)], bottomRow, 5, "Average jaaps by day of the week", { colors: [C.accentDark] });
  }
}

/** A stat tile two columns wide and three rows tall: label, big value, note. */
function dashTile_(sheet, row, col, label, value, note, numberFormat) {
  const box = sheet.getRange(row, col, 3, 2).setBackground(C.soft);
  sheet.getRange(row, col, 1, 2).merge().setValue(label.toUpperCase()).setFontSize(8).setFontWeight("bold").setFontColor(C.muted).setVerticalAlignment("bottom");
  const v = sheet.getRange(row + 1, col, 1, 2).merge().setValue(value).setFontSize(20).setFontWeight("bold").setFontColor(C.accentDark).setHorizontalAlignment("left");
  if (typeof value === "number") v.setNumberFormat(numberFormat || NUMBER_FORMAT);
  sheet.getRange(row + 2, col, 1, 2).merge().setValue(note || "").setFontSize(9).setFontColor(C.muted).setVerticalAlignment("top");
  sheet.setRowHeight(row + 1, 34);
  // Thick white edges make the tiles look separate.
  box.setBorder(true, true, true, true, null, null, "#ffffff", SpreadsheetApp.BorderStyle.SOLID_THICK);
}

function dashHeading_(sheet, row, col, text) {
  sheet.getRange(row, col, 1, 2).merge().setValue(text.toUpperCase()).setFontSize(9).setFontWeight("bold").setFontColor(C.muted);
}

/** A small table with a coloured header and banded rows. `formats[i]` is per column (null = as is). */
function dashTable_(sheet, row, col, headers, rows, formats) {
  sheet.getRange(row, col, 1, headers.length).setValues([headers]).setFontWeight("bold").setFontColor("#ffffff").setBackground(C.accentDark);
  if (!rows.length) return;
  const body = sheet.getRange(row + 1, col, rows.length, headers.length).setValues(rows).setFontColor(C.text);
  rows.forEach((_, i) => sheet.getRange(row + 1 + i, col, 1, headers.length).setBackground(i % 2 ? C.bg : "#ffffff"));
  (formats || []).forEach((f, i) => {
    if (f) sheet.getRange(row + 1, col + i, rows.length, 1).setNumberFormat(f).setHorizontalAlignment("right");
  });
  body.setBorder(null, null, true, null, null, null, C.border, SpreadsheetApp.BorderStyle.SOLID);
}

/** An embedded chart in the app's colours. The first range is the labels. */
function dashChart_(sheet, type, ranges, row, col, title, options) {
  let builder = sheet.newChart().setChartType(type).setNumHeaders(1).setPosition(row, col, 0, 0);
  ranges.forEach((r) => (builder = builder.addRange(r)));
  const all = {
    title,
    titleTextStyle: { color: C.text, fontSize: 13, bold: true },
    width: DASH_CHART_WIDTH,
    height: DASH_CHART_HEIGHT,
    legend: { position: "none" },
    backgroundColor: "#ffffff",
    vAxis: { format: "#,##0", minValue: 0, gridlines: { color: "#f5f5f4" } },
    ...options,
  };
  Object.keys(all).forEach((k) => (builder = builder.setOption(k, all[k])));
  sheet.insertChart(builder.build());
}

/* ------------------------------------------------------------------ */
/* Scheduling helpers (pure)                                           */
/* ------------------------------------------------------------------ */

/** One subscription per email address (the newest), with a valid frequency. */
function dedupeSubscriptions(subs) {
  const byEmail = new Map();
  for (const s of subs) {
    if (typeof s.email !== "string" || !FREQUENCIES[s.frequency]) continue;
    const key = s.email.trim().toLowerCase();
    const prev = byEmail.get(key);
    if (!prev || (Number(s.createdAt) || 0) > (Number(prev.createdAt) || 0)) byEmail.set(key, { ...s, email: s.email.trim() });
  }
  return [...byEmail.values()].sort((a, b) => a.email.localeCompare(b.email));
}

function isDue(lastSent, frequency, now) {
  return !lastSent || now.getTime() - new Date(lastSent).getTime() >= frequency * DAY_MS - DUE_SLACK_MS;
}

/**
 * Which past snapshot a subscriber's "since" numbers start from: the one from
 * their last email if we still have it, otherwise the latest one at least a
 * full period old, otherwise the oldest we have. Null if there's none.
 */
function pickBaseline_(history, lastSent, frequency, now) {
  const usable = history.filter((h) => h.counts);
  if (!usable.length) return null;
  if (lastSent) {
    const t = new Date(lastSent).getTime();
    const exact = usable.find((h) => h.time.getTime() === t);
    if (exact) return exact;
  }
  const target = now.getTime() - frequency * DAY_MS + DUE_SLACK_MS;
  const older = usable.filter((h) => h.time.getTime() <= target);
  return older.length ? older[older.length - 1] : usable[0];
}

/* ------------------------------------------------------------------ */
/* Report maths (no Google services, so it can be tested anywhere)     */
/* ------------------------------------------------------------------ */

/** Full admin report since the previous snapshot. */
/**
 * Jaaps done since an earlier report. Normally the Universal count's rise; but
 * if it went down (an admin reset or lowered it), each person's rise is added
 * up instead, so jaaps done after a reset still count (not 33 − 826 → 0).
 * `prevCounts`: Map(name key → count) at that report, or null.
 */
function jaapsSince_(total, users, prevTotal, prevCounts) {
  if (total >= prevTotal) return total - prevTotal;
  if (prevCounts) return users.reduce((sum, u) => sum + Math.max(0, u.count - (prevCounts.get(u.key) || 0)), 0);
  return total; // no per-person history to compare with: treat it as a reset to 0
}

function buildReport(live, prev, labels) {
  const before = prev && prev.counts ? prev.counts : null;
  const people = live.users.map((u) => {
    const was = before ? before.get(u.key) : undefined;
    return {
      ...u,
      today: before ? Math.max(0, u.count - (was || 0)) : 0,
      isNew: Boolean(before) && was === undefined,
    };
  });

  const delta = prev ? jaapsSince_(live.total, live.users, prev.total, before) : null;
  const active = people.filter((p) => p.today > 0);
  const byToday = (a, b) => b.today - a.today || b.count - a.count || a.name.localeCompare(b.name);

  const orgMap = new Map();
  for (const p of people) {
    const name = p.organization || "Not set";
    const org = orgMap.get(name) || { name, people: 0, total: 0, today: 0 };
    org.people += 1;
    org.total += p.count;
    org.today += p.today;
    orgMap.set(name, org);
  }

  const report = {
    labels,
    isFirst: !prev,
    total: live.total,
    delta,
    previousDelta: prev ? prev.delta : null,
    peopleCount: people.length,
    activeCount: active.length,
    newPeople: people.filter((p) => p.isNew).sort((a, b) => a.name.localeCompare(b.name)),
    top: active.slice().sort(byToday).slice(0, CONFIG.topCount),
    leaders: leaders_(people),
    orgs: [...orgMap.values()].sort((a, b) => b.today - a.today || b.total - a.total || a.name.localeCompare(b.name)),
    goal: live.goal || null,
    subscriberCount: dedupeSubscriptions(live.subscriptions || []).length,
  };
  report.subject =
    delta === null
      ? `Jaap Counter: ${fmt_(live.total)} jaaps so far`
      : `Jaap update: +${fmt_(delta)} today · ${fmt_(live.total)} total`;
  return report;
}

function leaders_(people) {
  return people
    .slice()
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name))
    .slice(0, CONFIG.leaderCount);
}

/** Shorter personal overview for one subscriber, since `baseline`. */
function buildUserReport(live, baseline, sub, labels) {
  const me = live.users.find((u) => u.key === sub.nameKey) || null;
  let mine = null;
  if (me) {
    const was = baseline && baseline.counts ? baseline.counts.get(me.key) || 0 : null;
    // No rank: subscribers see their own numbers and the top 5, not their place.
    mine = { ...me, since: was === null ? null : Math.max(0, me.count - was) };
  }
  const delta = baseline ? Math.max(0, live.total - baseline.total) : null;
  const period = FREQUENCY_TITLES[sub.frequency] || "";
  const report = {
    labels,
    period,
    frequency: sub.frequency,
    total: live.total,
    delta,
    peopleCount: live.users.length,
    me: mine,
    leaders: leaders_(live.users),
    goal: live.goal || null,
    email: sub.email,
  };
  const cap = period.charAt(0).toUpperCase() + period.slice(1);
  report.subject =
    delta === null
      ? `Your ${period} jaap update: ${fmt_(live.total)} total`
      : `${cap} jaap update: +${fmt_(delta)} · ${fmt_(live.total)} total`;
  return report;
}

/* ------------------------------------------------------------------ */
/* Email HTML (inline styles: email apps ignore <style> sheets)        */
/* ------------------------------------------------------------------ */

const C = {
  bg: "#FAF7F2",
  card: "#ffffff",
  border: "#f1e4cf",
  text: "#292524",
  muted: "#78716c",
  accent: "#d97706",
  accentDark: "#b45309",
  soft: "#fef3c7",
  green: "#047857",
};

function fmt_(n) {
  return String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

function esc_(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
}

function section_(title, inner) {
  return `
    <tr><td style="padding:20px 24px 0">
      <div style="font-size:12px;letter-spacing:.08em;text-transform:uppercase;color:${C.muted};font-weight:600;margin-bottom:8px">${title}</div>
      ${inner}
    </td></tr>`;
}

function table_(headers, rows, alignRightFrom) {
  const th = headers
    .map((h, i) => `<th style="text-align:${i >= alignRightFrom ? "right" : "left"};padding:6px 8px;font-size:12px;color:${C.muted};font-weight:600;border-bottom:1px solid ${C.border}">${h}</th>`)
    .join("");
  const tr = rows
    .map(
      (r) =>
        `<tr>${r
          .map((cell, i) => `<td style="text-align:${i >= alignRightFrom ? "right" : "left"};padding:7px 8px;font-size:14px;color:${C.text};border-bottom:1px solid ${C.border}">${cell}</td>`)
          .join("")}</tr>`,
    )
    .join("");
  return `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="border-collapse:collapse">${th ? `<tr>${th}</tr>` : ""}${tr}</table>`;
}

function personCell_(p) {
  const org = p.organization ? ` <span style="color:${C.muted};font-size:12px">${esc_(p.organization)}</span>` : "";
  return `${esc_(p.name)}${org}`;
}

function stat_(label, value, width) {
  return `<td width="${width || "33%"}" style="text-align:center;padding:12px 4px;background:${C.soft};border-radius:10px"><div style="font-size:20px;font-weight:700;color:${C.accentDark}">${value}</div><div style="font-size:12px;color:${C.muted};margin-top:2px">${label}</div></td>`;
}

function statsRow_(cells) {
  return `
    <tr><td style="padding:16px 24px 0">
      <table role="presentation" width="100%" cellspacing="6" cellpadding="0"><tr>${cells.join("")}</tr></table>
    </td></tr>`;
}

function goalSection_(total, goal) {
  if (!goal) return "";
  const pct = Math.min(100, (total / goal) * 100);
  const left = Math.max(0, goal - total);
  return section_(
    "Goal",
    `<div style="font-size:14px;color:${C.text};margin-bottom:6px"><b>${fmt_(total)}</b> of ${fmt_(goal)} · ${pct.toFixed(pct < 10 ? 1 : 0)}%${left ? ` · ${fmt_(left)} to go` : " · reached! 🎉"}</div>
     <div style="background:${C.soft};border-radius:999px;height:10px;overflow:hidden"><div style="width:${pct.toFixed(1)}%;background:${C.accent};height:10px;border-radius:999px"></div></div>`,
  );
}

function leadersSection_(leaders) {
  if (!leaders.length) return "";
  return section_("All-time leaders", table_(["#", "Name", "Total"], leaders.map((p, i) => [i + 1, personCell_(p), fmt_(p.count)]), 2));
}

function headline_(total, change) {
  return `
    <tr><td style="padding:24px 24px 4px;text-align:center">
      <div style="font-size:12px;letter-spacing:.08em;text-transform:uppercase;color:${C.muted};font-weight:600">Universal jaap count</div>
      <div style="font-size:44px;font-weight:800;color:${C.text};line-height:1.1;margin-top:6px">${fmt_(total)}</div>
      ${change}
    </td></tr>`;
}

function shell_(title, date, parts, footerHtml, config) {
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"></head><body style="margin:0;padding:0;background:${C.bg};font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:${C.bg}"><tr><td align="center" style="padding:24px 12px">
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:560px">
      <tr><td style="text-align:center;padding-bottom:14px">
        <div style="font-size:12px;letter-spacing:.2em;text-transform:uppercase;color:${C.accentDark};font-weight:700">BC SSA<span style="text-transform:none">s</span></div>
        <div style="font-size:22px;font-weight:700;color:${C.text};margin-top:2px">${title}</div>
        <div style="font-size:13px;color:${C.muted};margin-top:2px">${esc_(date)}</div>
      </td></tr>
      <tr><td style="background:${C.card};border:1px solid ${C.border};border-radius:16px;padding-bottom:24px">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0">${parts.join("")}</table>
      </td></tr>
      <tr><td style="text-align:center;padding:18px 0 4px">
        <a href="${config.siteUrl}" style="display:inline-block;background:${C.accent};color:#fff;text-decoration:none;font-weight:600;font-size:14px;padding:10px 22px;border-radius:999px">Open the Jaap Counter</a>
      </td></tr>
      <tr><td style="text-align:center;font-size:12px;line-height:1.6;color:${C.muted};padding-top:10px">
        Brought to you by <b style="color:${C.accentDark}">SFU SSA</b><br>${footerHtml}
      </td></tr>
    </table>
  </td></tr></table></body></html>`;
}

/** Full report for admins. */
function renderEmail(r, config) {
  const parts = [];

  let change = "";
  if (r.isFirst) {
    change = `<div style="color:${C.muted};font-size:14px;margin-top:6px">First report: daily changes start from tomorrow's email.</div>`;
  } else {
    let vs = "";
    if (r.previousDelta !== null && r.previousDelta !== undefined) {
      const diff = r.delta - r.previousDelta;
      const word = diff > 0 ? `${fmt_(diff)} more than` : diff < 0 ? `${fmt_(-diff)} fewer than` : "same as";
      vs = `<div style="color:${C.muted};font-size:13px;margin-top:4px">${word} the report before (${fmt_(r.previousDelta)})</div>`;
    }
    change = `
      <div style="margin-top:10px;font-size:22px;font-weight:700;color:${r.delta > 0 ? C.green : C.muted}">+${fmt_(r.delta)} <span style="font-size:14px;font-weight:500;color:${C.muted}">since ${esc_(r.labels.since)}</span></div>
      ${vs}`;
  }
  parts.push(headline_(r.total, change));
  parts.push(
    statsRow_([
      stat_("Active", r.isFirst ? "–" : fmt_(r.activeCount)),
      stat_("New people", r.isFirst ? "–" : fmt_(r.newPeople.length)),
      stat_("Total people", fmt_(r.peopleCount)),
    ]),
  );
  parts.push(goalSection_(r.total, r.goal));

  if (!r.isFirst) {
    parts.push(
      section_(
        "Most jaaps since last report",
        r.top.length
          ? table_(["#", "Name", "Since last", "Total"], r.top.map((p, i) => [i + 1, personCell_(p), `<b>+${fmt_(p.today)}</b>`, fmt_(p.count)]), 2)
          : `<div style="font-size:14px;color:${C.muted}">No jaaps recorded since the last report.</div>`,
      ),
    );
  }

  if (r.orgs.length) {
    const head = r.isFirst ? ["Organization", "People", "Total"] : ["Organization", "People", "Since last", "Total"];
    const rows = r.orgs.map((o) =>
      r.isFirst
        ? [esc_(o.name), fmt_(o.people), fmt_(o.total)]
        : [esc_(o.name), fmt_(o.people), o.today ? `<b>+${fmt_(o.today)}</b>` : "0", fmt_(o.total)],
    );
    parts.push(section_("By organization", table_(head, rows, 1)));
  }

  if (r.newPeople.length) {
    const shown = r.newPeople.slice(0, 25).map(personCell_).join("<br>");
    const more = r.newPeople.length > 25 ? `<br><span style="color:${C.muted}">and ${r.newPeople.length - 25} more</span>` : "";
    parts.push(section_(`New people (${r.newPeople.length})`, `<div style="font-size:14px;line-height:1.7;color:${C.text}">${shown}${more}</div>`));
  }

  parts.push(leadersSection_(r.leaders));
  parts.push(
    section_(
      "Email subscribers",
      `<div style="font-size:14px;color:${C.text}">${fmt_(r.subscriberCount)} ${r.subscriberCount === 1 ? "person gets" : "people get"} email overviews.</div>`,
    ),
  );

  const footer = `You get this because you're an admin. Manage admins and the goal on the <a href="${config.siteUrl}#/admin" style="color:${C.muted}">admin dashboard</a>.`;
  return shell_("Jaap Counter · Admin report", r.labels.date, parts, footer, config);
}

/** Personal overview for a subscriber. */
function renderUserEmail(r, config, unsubscribeUrl, sub) {
  const parts = [];
  const change =
    r.delta === null
      ? ""
      : `<div style="margin-top:10px;font-size:22px;font-weight:700;color:${r.delta > 0 ? C.green : C.muted}">+${fmt_(r.delta)} <span style="font-size:14px;font-weight:500;color:${C.muted}">since ${esc_(r.labels.since)}</span></div>`;
  parts.push(headline_(r.total, change));

  if (r.me) {
    parts.push(
      section_(
        `Your jaap · ${esc_(r.me.name)}`,
        `<table role="presentation" width="100%" cellspacing="6" cellpadding="0" style="margin:0 -6px"><tr>
          ${stat_(r.labels.since ? `Since ${esc_(r.labels.since)}` : "Recently", r.me.since === null ? "–" : `+${fmt_(r.me.since)}`, "50%")}
          ${stat_("Your total", fmt_(r.me.count), "50%")}
        </tr></table>`,
      ),
    );
  } else {
    parts.push(
      section_(
        "Your jaap",
        `<div style="font-size:14px;color:${C.muted}">Do a jaap on the Jaap Counter from the device you signed up on, and your own stats will show here.</div>`,
      ),
    );
  }

  parts.push(goalSection_(r.total, r.goal));
  parts.push(leadersSection_(r.leaders));

  const unsub = unsubscribeUrl
    ? `<a href="${unsubscribeUrl}?u=${encodeURIComponent(sub.id)}" style="color:${C.muted}">Unsubscribe</a>`
    : "To unsubscribe, use the Email updates section on the site";
  const footer = `You're getting ${esc_(r.period)} updates because ${esc_(r.email)} signed up on the Jaap Counter.<br>${unsub} · Change how often in the Email updates section of the site.`;
  const title = `Your ${esc_(r.period)} jaap update`;
  return shell_(title, r.labels.date, parts, footer, config);
}
