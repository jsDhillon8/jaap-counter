# Collaborative Jaap Counter

A shared jaap counter. Everyone's taps, and each full loop of the jaap audio,
add to one live Universal count and leaderboard, synced with Firebase
Realtime Database.

Built with React, Vite, Tailwind CSS v4 and Firebase.

## Run locally

```bash
npm install
npm run dev
```

The Firebase config is in `src/firebase.ts`. Database security rules are in
`database.rules.json`; paste them into Firebase console → Realtime Database →
Rules.

### Test without Firebase

Run these in two terminals. They use a local Firebase emulator (needs Java).

```bash
npm run emulator
```

```bash
npm run dev:emulator
```

## Deploy

Every push to `main` builds the site and publishes it to GitHub Pages
(`.github/workflows/deploy.yml`).

## Admin dashboard and email updates

- **Admin dashboard:** open `#/admin` on the site (e.g. `…/jaap-counter/#/admin`).
  It isn't linked from the counter page. Admins sign
  in with Google to set the goal, correct the Universal count or anyone's jaaps
  (Edit in the full leaderboard), merge duplicate people (Merge), delete people (Delete), and manage the
  admin list. Access is enforced by
  the database rules, not by the page. After changing `database.rules.json`, paste
  it into Firebase again and click **Publish**.
  Admin sign-in uses Google's own sign-in button, so it works in Safari and
  Brave on iPhone. It needs the Web client ID in `GOOGLE_WEB_CLIENT_ID`
  (`src/firebase.ts`), and the site's address added as an authorized JavaScript
  origin for that client in Google Cloud console → Credentials.
- **Email updates:** visitors can opt in from the "Email updates" card (daily,
  every 3 days or weekly). Admins get a fuller daily report. Both are sent by a
  Google Apps Script. See [scripts/daily-email/README.md](scripts/daily-email/README.md)
  for the one-time Firebase and Google Sheet setup.
