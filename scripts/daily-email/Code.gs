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
 * Run `setup` once. Deploy it as a web app so the unsubscribe links work.
 * `sendTestEmail` previews both emails to you without saving anything.
 * Setup steps: README.md.
 */

const CONFIG = {
  firebaseUrl: "https://jaap-program-default-rtdb.firebaseio.com",
  siteUrl: "https://harshsg1.github.io/jaap-counter/",
  timeZone: "America/Vancouver",
  sendHour: 8, // 8 am in timeZone (Google runs it some time within that hour)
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

const SHEETS = { settings: "Settings", daily: "Daily", snapshots: "Snapshots", subscribers: "Subscribers" };
const DAILY_HEADERS = ["Report time", "Total jaaps", "Jaaps since last report", "Active people", "New people", "Total people"];
const SNAPSHOT_HEADERS = ["Report time", "Name key", "Name", "Organization", "Count"];
const SUBSCRIBER_HEADERS = ["Subscription id", "Email", "Frequency", "Name key", "Subscribed", "Last sent"];

/* ------------------------------------------------------------------ */
/* Entry points (run these from the Apps Script editor)               */
/* ------------------------------------------------------------------ */

/** One-time setup: tabs, settings, a starting snapshot and the daily timer. */
function setup() {
  const ss = SpreadsheetApp.getActive();
  ensureSheet_(ss, SHEETS.daily, DAILY_HEADERS);
  ensureSheet_(ss, SHEETS.snapshots, SNAPSHOT_HEADERS);
  ensureSheet_(ss, SHEETS.subscribers, SUBSCRIBER_HEADERS);
  const settings = ensureSheet_(ss, SHEETS.settings, ["Setting", "Value", "Notes"]);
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

  // Check Firebase access now, so a problem shows up during setup.
  const live = fetchLive_();
  // Starting point, so the first emails can show real "since" numbers.
  if (!readHistory_().length) {
    const report = buildReport(live, null, { date: "", since: "" });
    saveSnapshot_(new Date(), live, report);
  }
  Logger.log(
    `Set up. Emails go out daily at ${CONFIG.sendHour}:00 (${CONFIG.timeZone}). ` +
      `${live.admins.length} admin(s), ${live.subscriptions.length} subscriber(s).`,
  );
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
    sendMail_(adminTo.join(","), (test ? "[Test] " : "") + report.subject, renderEmail(report, CONFIG));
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

  // 3. Subscriber emails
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
    rows.push([sub.id, sub.email, FREQUENCIES[sub.frequency] || sub.frequency, sub.nameKey || "", sub.createdAt ? new Date(sub.createdAt) : "", sentAt || ""]);
  }
  writeSubscriberState_(rows);
}

function sendMail_(to, subject, htmlBody) {
  MailApp.sendEmail({ to, subject, htmlBody, name: "Jaap Counter" });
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
      organization: typeof u.affiliation === "string" ? u.affiliation : "",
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
  if (rows.length) snaps.getRange(snaps.getLastRow() + 1, 1, rows.length, SNAPSHOT_HEADERS.length).setValues(rows);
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

  const delta = prev ? Math.max(0, live.total - prev.total) : null;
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
    const rank = 1 + live.users.filter((u) => u.count > me.count).length;
    const was = baseline && baseline.counts ? baseline.counts.get(me.key) || 0 : null;
    mine = { ...me, rank, since: was === null ? null : Math.max(0, me.count - was) };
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

function stat_(label, value) {
  return `<td width="33%" style="text-align:center;padding:12px 4px;background:${C.soft};border-radius:10px"><div style="font-size:20px;font-weight:700;color:${C.accentDark}">${value}</div><div style="font-size:12px;color:${C.muted};margin-top:2px">${label}</div></td>`;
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

  const footer = `You get this because you're an admin. Manage admins and the goal on the <a href="${config.siteUrl}admin.html" style="color:${C.muted}">admin dashboard</a>.`;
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
          ${stat_(r.labels.since ? `Since ${esc_(r.labels.since)}` : "Recently", r.me.since === null ? "–" : `+${fmt_(r.me.since)}`)}
          ${stat_("Your total", fmt_(r.me.count))}
          ${stat_("Your rank", `#${fmt_(r.me.rank)}<span style="font-size:12px;font-weight:500;color:${C.muted}"> of ${fmt_(r.peopleCount)}</span>`)}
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
