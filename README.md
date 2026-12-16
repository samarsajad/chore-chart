# Chore Chart · Mufasir & Samar

A shared, mobile-friendly checklist with a Today view, a Monday–Sunday calendar, per-person progress, and opt-in reminders. Pick your name first, then tap a chore to check it off or undo it. Both people can help with any chore; the checkmark records who actually did it. Progress is counted against the assigned person's required chores.

## What’s on the chart

| When | Chores |
| --- | --- |
| Every day | Make breakfast, cook rice, wash utensils, take the cat out of bed, feed the cat, clean the litter box, put the cat to bed |
| Monday, Wednesday, Friday | Cook one big meal |
| Monday, Wednesday, Friday | Clean the hall, kitchen, and bedroom. The bedroom can have a different assignee from the hall and kitchen. |
| Tuesday, Thursday, Saturday | Buy groceries from the market. |
| Tuesday, Saturday | Clean the bathroom: Mufasir on Tuesday, Samar on Saturday. |

**Fixed every week:** Samar makes breakfast Monday, Wednesday, Friday, and Sunday; Mufasir makes it on the other days. Whoever isn't making breakfast washes utensils. Samar cooks the big meal on Monday and Friday; Mufasir cooks it on Wednesday. Mufasir cleans the hall and kitchen on Monday and Friday; Samar cleans them on Wednesday. Samar takes the cat out of bed every morning, and Mufasir puts the cat to bed every night.

Feeding the cat, cleaning the litter box, cleaning the bedroom, and grocery shopping keep their existing two-week rotation. Each room has its own checkmark and due time.

Samar cooks rice on Monday, Tuesday, Friday, and Sunday. Mufasir cooks rice on Wednesday, Thursday, and Saturday. Each person has 33 assigned chores per week before transfers.

## Transfer chores on a tired day

Pick your name, open **Transfer chores** in Today or Week, and select one or more of your own unfinished chores for today or later. You can add a short reason. The other person takes over those chores and gets a push alert if they’ve enabled background notifications.

For each chore you hand off, you take one of the other person’s chores on a later date. The chart searches the next 14 eligible days for the same chore first, then the same category, then the earliest available chore. If there’s no match, it keeps a balance and looks again as future dates become available. **Transfers & payback balances** shows what moved and when. If you feel up to doing a chore you handed off, choose **Take back** on that chore or in the transfer history. It restores just that chore and removes its payback or pending balance, leaving any other transfers alone. You can take it back only if neither chore has been checked off. Progress and reminders follow the updated assignments.

## Run on your computer

Install [Node.js](https://nodejs.org/) 22.12+ and open two terminals in this repository.

**Terminal 1 (API, port 3001):**

```sh
cd backend
npm ci
npm run dev
```

**Terminal 2 (web app, port 5173):**

```sh
cd frontend
npm ci
npm run dev
```

Open [http://localhost:5173](http://localhost:5173). Nothing else is required to try the chart. Without a database URL, the API writes to `backend/.data/chores.json`, which persists across local restarts and is ignored by Git.

To try **background push** locally, stop the API and run `npm run vapid` inside `backend`. Copy `backend/.env.example` to `backend/.env`, uncomment the three VAPID entries, paste the generated keys and set `VAPID_SUBJECT` to `mailto:` followed by your email address. Restart the API. Keep the private key private; never commit the `.env` file or put the private key in Vercel.

## Deploy on Vercel and Render

1. **Push this repo to your own GitHub repository.** Both deployment services should use that same repository. Generate one VAPID key pair by running `npm ci` and then `npm run vapid` in `backend`. Keep the keys handy; replacing them later requires people to re-enable notifications.
2. **Create a Vercel project.** From the dashboard, import the repo, use the **Vite** preset, and set **Root Directory** to `frontend`. Use Node 22.x or newer. You can deploy once to reserve its production URL; the chart won't load until the next steps are done. Copy your production origin, for example `https://your-chart.vercel.app`.
3. **Create a Render Blueprint.** In Render, select **New → Blueprint** and choose the same repo. The root `render.yaml` defines the backend and its Postgres database. Set `FRONTEND_ORIGIN` to the exact Vercel origin (no trailing slash), paste the three VAPID values when prompted, then deploy. Render supplies `DATABASE_URL` from its database. Check that `https://your-api.onrender.com/health` returns `{"ok":true}`.
4. **Connect Vercel to Render.** In the Vercel project's **Settings → Environment Variables**, add `VITE_API_URL` for Production with the public Render URL, e.g. `https://your-api.onrender.com` (omit `/api`). Redeploy so Vite embeds that value in the build. If you add a custom frontend domain, update `FRONTEND_ORIGIN` in Render; multiple exact origins can be comma-separated.
5. **Try it on both devices.** Pick a name, finish and undo a chore, and open **Reminders → Enable notifications → Send test notification**. Each device subscribes separately. On iPhone/iPad (iOS/iPadOS 16.4+), first use Safari’s **Share → Add to Home Screen**, then open the installed app before enabling push. In your browser check its Install menu (where available) to add the app to your home screen or dock.

**Render free tier:** free web services can sleep when idle, and reminders scheduled while the service is asleep are not replayed. Free Postgres is time-limited (check your Render dashboard for the expiry). For dependable background reminders/persistent production data, upgrade the web service to an always-on paid instance and use a paid database before the free database expires.

**Privacy:** the name selector is not a login. This is one shared chart; anyone who can reach the public API can see or change chores. Do not put sensitive information in it. Add real authentication and authorization before using it for a private or multi-household deployment; CORS does not provide access control.

### Environment variables

| Where | Variable | Purpose |
| --- | --- | --- |
| Vercel / frontend | `VITE_API_URL` | Public origin of the Render API; local default `http://localhost:3001` |
| Render / backend | `DATABASE_URL` | Postgres connection string; omit locally for the file store |
| Render / backend | `FRONTEND_ORIGIN` | Allowed frontend origins; local default `http://localhost:5173` |
| Render / backend | `TZ` | Household schedule and reminders timezone; default `Asia/Kolkata` |
| Render / backend | `VAPID_PUBLIC_KEY` | Generated public key used for device subscription |
| Render / backend | `VAPID_PRIVATE_KEY` | Generated private key used to send push; backend only |
| Render / backend | `VAPID_SUBJECT` | Push contact, e.g. `mailto:you@example.com` |
| Render / backend | `PORT` | Set by Render; local default `3001` |

### Reminder times

All times use the household timezone (Asia/Kolkata by default). Reminders go to the assigned person on each device that has enabled notifications.

| Time | Reminder |
| --- | --- |
| 8:00 AM | Morning summary of unfinished chores, including breakfast for the person assigned to make it (daily, one notification) |
| 9:00 AM | Take the cat out of bed and feed the cat (daily; grouped if assigned to the same person) |
| 12:30 PM | Cook rice (daily) |
| 1:00 PM | Wash utensils (Saturday and Sunday) |
| 3:00 PM | Clean the bedroom (Monday, Wednesday, Friday) |
| 4:00 PM | Clean the hall and kitchen (Monday, Wednesday, Friday) or the bathroom (Tuesday, Saturday) |
| 6:30 PM | Cook a big meal (Monday, Wednesday, Friday) |
| 7:00 PM | Buy groceries from the market (Tuesday, Thursday, Saturday) |
| 8:30 PM | Wash utensils (Monday–Friday) |
| 9:00 PM | Evening nudge for unfinished chores (daily) |
| 10:00 PM | Clean the litter box and put the cat to bed (daily) |

No due-time alert is sent for a completed chore. On iPhone (iOS 16.4+), open the site in Safari, tap **Share → Add to Home Screen**, then launch it from its new icon. Pick your name and tap **Reminders → Enable notifications → Allow**. Use **Send test notification** to check the setup. If you previously denied permission, check **Settings → Notifications → Chore Chart**. If background push isn't available, reminders work in the open chart, with browser notifications when permission is granted. The chart needs network access to sync.

## Checks

```sh
cd backend
npm run build
npm test
cd ../frontend
npm run build
```
