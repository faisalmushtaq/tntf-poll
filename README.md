# ⚽ Tuesday Night Total Football

A mobile-first web app for picking who plays each week — it runs **entirely on
GitHub**. The app is static (hosted free on **GitHub Pages**), the shared data
lives in **Firebase Firestore**, and a scheduled **GitHub Action** sends the
email / push notifications. No server to run or pay for.

An editorial look — near-white paper, one serif (Newsreader), hairline rules
and the **club crest** in the masthead and on your profile. A custom icon set
carries throughout: bib/vest markers on every team column, weather glyphs at
kickoff, and goal / own-goal / man-of-the-match marks on the match report. The
icons live in [`public/assets/`](./public/assets/) (source SVGs) with the crest
also exported as the PWA/app icon.

## What it solves

| Problem (from the group chat) | Fix |
|---|---|
| The poll appears at random times; people on the pitch or driving miss out | The organiser opens the game at a **consistent time**; there's a real window, not a race. |
| First-come-first-served rewards fast tappers, not regulars | When oversubscribed, the squad is the **top N by loyalty score**, not sign-up order. A regular who signs up late still ranks above a casual. |
| High-loyalty regulars can coast and sign up whenever | **Be prompt or your loyalty counts less**: sign up within 24h of the poll opening and your full loyalty counts; later and it counts half — so keen early birds can leapfrog a slow regular. |
| Keen newcomers never break in | Sign up promptly but miss the squad and you bank **one more point than the players who played** — so keen reserves climb *faster* than regulars and break in. |
| No reward for turning up regularly | **+2 loyalty** every game you play. |
| Late dropouts go unpunished | **Time-weighted penalty**: free before 5pm Monday, scaling to −10 in the last 3 hours (Tom's point). Shown before you confirm. |
| Chasing people who already know they're out | One-tap **Can't make it this week** — a no-penalty opt-out that shows on the list, so nobody gets pestered. |
| People never know if they're in or out | **Email + push notifications** when your status changes, plus a public list everyone can see. |
| 5-, 7- or 8-a-side, week to week | The poll **recommends a format from turnout** and a loyalty-weighted 7-vs-8 preference vote (one-tap *Apply*), or set the squad size by hand with the **a-side** presets — right when you open it *and* live afterwards, so a format change re-picks the squad and reserves instantly. |

## Screens

A responsive top bar carries the navigation — inline links on the web, a
hamburger menu on mobile. **Anyone's name is tappable** — in a line-up, the
league table, the Performances page or a match report — and opens their public
profile (form, record and performance), with a **← Back** button that returns
you exactly where you were.

- **This week** — the live squad (two-column, by loyalty) and the reserves,
  visible to everyone. *I'm in* / *Withdraw* each take a quick **tap-to-confirm**
  (so it's never a misfire), with the penalty shown up front, plus *Can't make
  it this week* — a no-penalty way to say you're out so
  nobody chases you; the out list shows for all to see (and you can undo it).
  Once you're in, **upload proof of payment** — a screenshot of the transfer,
  or a photo — straight from your phone, and you're ticked off as paid. No more
  posting screenshots in the group chat. You can view or remove it afterwards,
  and it's deleted automatically after 30 days. "Paid another way" is still
  there for cash.
  **After each game**, everyone who played gets an Uber-style sheet the next
  time they open the app: five stars plus goals and assists, saved in one tap
  (their goals feed the score and stats as from My games). Skipping needs a
  second "are you sure?", and then that game isn't asked about again. When the
  result's in, a "Rate your game" email/push nudges them too (by day only;
  switch it off in Settings → Notifications).
  Anyone who played and still hasn't paid gets **one reminder** (email/push)
  around midday the day after the game, with their share of the pitch; switch
  it off in Settings → Notifications. Once you're in the squad there's an
  **Add to calendar** link (re-download it if the game moves — it updates the
  same entry). If your connection drops, a banner says so, so you know a change
  hasn't reached the server yet.
  The organiser can look back too: **Organiser → Past weeks' payments** lists
  the last four weeks' games — tap one to see who paid, open their receipts,
  and mark late payers off.
- **Dream team** — the best seven and who clicks with whom, from every game
  with teams and a score: each player's impact (a ridge-regression plus-minus,
  as used in basketball and ice hockey), each pair's chemistry (how much better
  their side did than those numbers predicted), and the best seven found by
  checking every possible seven. Shown with a tappable network of the
  strongest partnerships. Only the dream team is named — nobody is ranked
  into weaker squads.
- **TNTF Wrapped** — a Spotify-style story of each signed-in player's year:
  games and minutes, record and lucky colours, goals/assists and best night,
  streaks, partner in crime, nemesis, biggest win, and the Dream team if they
  made it, ending on a shareable summary. Full-screen slides that move on by
  themselves (tap right/left, arrow keys), Skip on every one. Pops up once by
  itself in December and January (remembered per device); any time after, it's
  on the You page (Overview) to watch again. Only upbeat facts — nobody is
  told they're bottom of anything.
- **Fair teams** (Organiser → Team builder) — *Suggest fair teams* checks every
  possible split of the squad and picks the one with the smallest predicted
  goal difference; press again for another equally fair option. Each player's
  strength blends the results (as on Dream team) with your private ability
  ratings and their goals per game (only games where goals were logged; never
  more than half of the ratings side) — results count for more the more games
  someone has (half and half at 10 games), so new players and guests lean on
  your ratings and goals. Goals are used for fair teams only, not Dream team. Organiser →
  Players → *Abilities for fair teams* shows each player's numbers.
- **Join / You** — one nav slot: **Join** (onboarding) when signed out, your
  **You** profile (attendance, games, record, history, notifications, account)
  once you're in.
- **History** — every logged result. Tap into a game for the line-ups, the
  score, goalscorers and embedded highlights (see below).
- **Table** — the leaderboard. Ranked by loyalty; **tap a heading to sort, tap
  again to reverse**. Shows **TG** (team goals — a team metric) but deliberately
  **not** personal goals, so it never nudges anyone towards chasing individual
  numbers over the team.
- **Performances** — the individual side, kept separate from the league table.
  A sortable record of each player's match stats — **goals, assists, MOTM
  awards, average rating, saves, shots, tackles, blocks, passes** and own goals
  — from the games we've logged them for. Realistically it's mostly goals each
  week; the rest fills in when someone's counting. Your own numbers also appear
  on your **You** profile.
- **Log your own goals & assists** — on **You**, every game you played has a
  goals and an assists counter. What you log goes into your stats (the goals
  and assists tiles sit above win rate and goal diff) and the Performances page.
  If the organiser left a game's score blank, the score **fills itself in** from
  everyone's goals (plus own goals) and updates as more people log theirs. An
  organiser-entered score always wins: in **Organiser → Matches** you'll see
  when the players' goals add up to something different, with who logged what
  and a one-tap **Use players' total**. If the Statto has recorded someone's
  line, the Statto's numbers count for that player. Tip: to let the players
  build the score, leave it blank when you mark the game as played.
- **Ratings & man of the match** — once a game's played, **rate your own
  performance** out of 5 stars from that game's History page (edit it any time).
  The Statto can add a rating too — your match rating is then the average of the
  two — and name one or more **men of the match** per team, who show in bold
  with a badge in the History line-up. Ratings and MOTM awards feed the
  Performances page and your profile.
- **Rules** — the system explained, with the penalty scale.
- **Organiser** — for organisers signed in with their Google account (see *Security* below), split into tabs to keep it tidy:
  - **This week** — open/lock/complete the game, **set the squad size** (5/6/7/8-a-side
    presets or a custom number, changeable live), **reschedule** the day/time/venue
    mid-week or **skip the week** entirely, review announcements, and build the teams.
    The **Payments** tracker shows who's paid and who uploaded proof — tap
    **proof** to see their screenshot, and untick anyone whose doesn't add up.
  - **Matches** — every past game, editable directly: fix the score and **adjust
    each player's loyalty / award bonus points as you see fit** (replaces the old
    bulk "recalculate").
  - **Players** — the roster (rename, nudge loyalty, remove), add players, self-rating
    attributes, link sign-ins, and merge duplicates.
  - **Settings** — the essentials up front; poll timing, scoring/loyalty and
    weather tucked into collapsible sections.
- **Statto** — a separate role for the stats-keeper (by Google account, set in *Set up security*): correct any
  game's score, log **who scored** (goals + assists up front, the full stat set
  behind a **+ more** toggle), mark **own goals**, give each player a **rating**,
  name the **man of the match** (any number, either team), and add **highlight
  links**. Feeds the Performances page, each player's profile and the History
  detail.
  - **Import from a spreadsheet.** Keep your stats in a Google Sheet (any
    layout with a **Player** column plus stat columns — Goals, Assists, Saves,
    Rating, MOTM, Own goals…). Paste the **share link** (set to *anyone with the
    link can view*, or *Publish to web → CSV*) or just paste the cells. The
    importer matches columns by name and players by name, routes rows to
    fixtures via an optional **Date** column (or a game you pick), shows a
    **preview** — matched rows, flagged unknown names/dates — then applies.
    Merges onto whatever's already recorded; a **Copy template** button gives
    you a starting sheet.

Notifications tell you the moment your spot changes — promoted off the reserves,
or bumped out — by **email and push** (push works on Android/desktop directly,
and on iPhone once you add the app to your Home Screen). The whole group is also
alerted when a game **opens**, is **rescheduled** (moved day/time/venue), is
**called off** for the week, or when the **line-up** is sent — each held for the
organiser to approve first (see below). Emails are styled to match the site.

**The weekly timeline runs itself** (all times editable in **Organiser → Settings**):

| When | What happens |
|---|---|
| **Friday 10am** | The next poll opens and **everyone is told straight away** — as long as last week's result is in (mark the game as played first; that's what banks loyalty). |
| **Monday 10am** (the day before the game) | **The squad is set.** Everyone in it gets a "you're in", and each reserve their place in the queue (#1, #2…). If the squad's full, registration locks; if not, it stays open so late sign-ups can fill the gaps. |
| **2 hours before kick-off** | The line-up goes out (unless you send or hold it sooner). |
| **Kick-off** | Registration closes. |

You can still open a game by hand any time. These run on the notifier, so they
happen on time only if it runs every few minutes — see the external timer under
*Turn on notifications* below.

**Short of players?** In **Organiser → This week**, *Send a "we're short"
call-out* emails and pushes everyone on the roster who hasn't answered the poll
yet (not those who are in, nor those who've said they can't make it), with an
optional line of your own: *"We're short for Tue 27 Oct — only 9 in so far, and
we need 5 more."* It goes out on the notifier's next run; the review card lets
you untick people or hold it, and it's dropped if registration closes first.

**You choose which messages go out, and how.** **Organiser → Settings →
Notifications** has an Email and a Push tick for each kind of message: poll's
open, squad set, moved up, dropped to the reserves, line-up, game moved, no game
this week, the "we're short" call-out, and your own squad-locked alert. Untick both to stop that message
altogether (a staged announcement with both off is closed without sending, and
its review card says so; *Share to WhatsApp* still works). Everything is on
until you change it.

**You approve every other group announcement before it goes out.** Opening a poll by hand,
**moving** the day/time/venue, or **calling off** the week stages an
announcement in **Organiser** for review. You see the exact message and the
recipient list (tap to expand and untick anyone), then **Send now** or **Hold**
it. If you don't touch it, it **auto-sends once a grace window elapses** (default
60 minutes, set in Settings). Per-person "you're in / bumped" alerts still fire
instantly.

**The line-up is a special case.** Publishing the teams in **Team builder**
stages the line-up announcement (the card sits right above the builder and
updates every time you re-publish). It shows both sides with their bib icons,
the **reserves** in order, and the **per-player cost** — the week's pitch
price split across the team sheet. The price follows the format: the usual
pitch (Settings, default £113) for 7- or 8-a-side, the 5-a-side pitch
(Settings, default £70) when the squad is 10 or fewer. On a different pitch one
week? Set that game's price under **Organiser → This week → Pitch price**; it
updates a line-up message that's already waiting, and *Use default* puts it
back. It **auto-sends 2 hours before kick-off** (also configurable)
unless you send or hold it, and the message says it's the line-up "as it stands
right now" and to check the app for late changes.

**The line-up won't be stranded by a slow robot.** Only the notifier can send
email/push, and GitHub throttles scheduled workflows on a repo with no recent
pushes — a cron asking for every 5 minutes can really run only a handful of times
a day, which is wider than the 2-hour window the line-up waits in. So the
notifier measures the real gaps between its own runs (kept in `meta/notify`) and,
if it can see it might not get another turn before kick-off, sends the line-up
*then* instead of waiting. Earlier than intended beats never. When the schedule
is healthy nothing changes — it still goes out exactly 2 hours before. And if the
send time passes with the announcement still pending, the organiser's review card
says so in amber and points at **Share to WhatsApp**, which posts from your phone
and needs no robot at all.

Every review card also has a **Share to WhatsApp** button: it opens WhatsApp
with the message ready so you can post it into the group in one tap (pick the
group and send — it doesn't affect the email). For the **line-up** it attaches a
**picture** of the teams, drawn in the site's style (on a phone the image and
text share together; on a desktop the image downloads and WhatsApp opens with
the text to attach).

---

## Setup

You'll do this once. Times are rough. Everything's free.

### 1. Firebase project + database (~5 min)
1. <https://console.firebase.google.com> → **Add project** (free Spark plan).
2. **Build → Firestore Database → Create database** → *production mode* → a region near you.
3. The database rules ([`firestore.rules`](./firestore.rules)) are published
   for you by the **Set up security** Action in step 6. After changing that
   file later, run **Actions → Publish Firestore rules**.
4. **Project settings** (gear) → **Your apps** → Web (`</>`) → register → copy the `firebaseConfig`.

### 2. Turn on sign-in (~1 min)
- **Build → Authentication → Get started → Sign-in method.** Enable two methods:
  - **Google →** enable → pick a support email → Save (one-tap sign-in).
  - **Email/Password →** enable → Save (so people can register with an email +
    password — no third-party account needed).
- **Authentication → Settings → Authorized domains →** add your GitHub Pages
  domain (`<username>.github.io`).
- Both are on by default in the app (`authProviders = ['google']` and
  `authEmailPassword = true` in `public/firebase-config.js`). Prefer OAuth only?
  Set `authEmailPassword = false`. Want more one-tap options? Enable **GitHub**
  or **Microsoft** in the same tab and add them to `authProviders`.
- **Linking accounts to history:** a new sign-in shows up as a fresh account.
  In the app's **Organiser → Sign-ins to link** card, pick who they are on the
  roster to merge the sign-in into that historic record (their games and loyalty
  stay put), or mark them a brand-new player. Once linked, that account is their
  permanent login on any device — every future sign-in resolves straight to their
  profile to register, withdraw and get notifications.

### 3. (Optional) Turn on push (~2 min)
- **Project settings → Cloud Messaging → Web Push certificates → Generate key pair.**
- Copy that key into `vapidKey` in `public/firebase-config.js`.
- Skip this if you only want email notifications.

### (Optional) Match weather
The app can show the weather at kickoff on **This week** and on each **History**
result, via [Open-Meteo](https://open-meteo.com) — **free, no API key**. In
**Organiser → Settings**, set the pitch's **latitude, longitude** (find the
pitch on Google Maps, right-click → copy the coordinates). Leave blank to hide
weather.

**Weather loyalty bonus:** when a game is marked as played, everyone who turned
out gets extra loyalty for tough conditions — **adverse weather** (cold/wet at
kickoff) and the **cold season** (Nov–Mar) each add a bonus (default +1 each,
tunable in Settings). The weather is frozen onto the game record, and the
History detail shows the bonus. The cold-season bonus works even without pitch
coordinates; the adverse-weather bonus needs them set.

### 4. Paste config & deploy
Edit [`public/firebase-config.js`](./public/firebase-config.js) with your values
(and `vapidKey` if using push), then:
```bash
git add public/firebase-config.js
git commit -m "Add Firebase config"
git push
```
Then in the repo: **Settings → Pages → Source: GitHub Actions**. The app deploys
to `https://<username>.github.io/tntf-poll/` on every push. Drop that link in the
group.

*(Firebase web config values are **not secret** — they're meant to be public.
Access is controlled by `firestore.rules`.)*

### 5. Turn on notifications (the GitHub Action)
The notifier ([`notify/`](./notify)) runs every 5 minutes via
[`.github/workflows/notify.yml`](./.github/workflows/notify.yml). Give it secrets
in **Settings → Secrets and variables → Actions**:

| Secret | What | Needed for |
|---|---|---|
| `FIREBASE_SERVICE_ACCOUNT` | Firebase console → Project settings → **Service accounts → Generate new private key** → paste the whole JSON | email + push |
| `APP_URL` | your Pages URL, e.g. `https://<username>.github.io/tntf-poll/` | links in alerts |
| `SMTP_HOST`,`SMTP_PORT`,`SMTP_USER`,`SMTP_PASS`,`MAIL_FROM` | any SMTP account (e.g. a Gmail address + an [app password](https://support.google.com/accounts/answer/185833)) | email only |

Push needs only the service account (Firebase Cloud Messaging is free). Email
needs the SMTP secrets. Set up either or both. The same Action also opens the
weekly poll on schedule, so leaving it on is what makes auto-open work.
(WhatsApp sharing needs none of this — it's a one-tap Share button in the app.)

**Check it works before anyone gets anything:** Actions → **Send notifications**
→ **Run workflow**, put your own email in *Setup check*, and run it. It checks
the Firebase key, signs in to your mail server, sends you one test email (and a
test push, if that address is a player who has turned push on), and tells you
exactly what to fix if any step fails. It sends nothing to anyone else and
changes nothing. Without the `FIREBASE_SERVICE_ACCOUNT` secret, the scheduled
runs show a yellow warning rather than quietly doing nothing.

> **Before switching it on for the first time,** check **Organiser** for a
> pending announcement. The first working run sends anything still waiting,
> however old — tap **Hold** on anything that's out of date.

#### Keep it on time: an external timer (recommended)

GitHub treats a 5-minute schedule as best-effort and, on a quiet repo, often runs
it only every few hours — we've seen gaps of over six. Runs *started on request*
aren't held back like that, so a free external timer can start the notifier
every 5 minutes instead. GitHub's own schedule stays on as a backup. (Free on a
public repo: Actions minutes are unlimited.)

1. **A key that can only start this repo's workflows.** GitHub → Settings →
   Developer settings → [Fine-grained tokens → Generate new
   token](https://github.com/settings/personal-access-tokens/new). Repository
   access: *Only select repositories* → this repo. Repository permissions →
   **Actions: Read and write**. Nothing else. Expiry: a year (set a reminder).
2. **The timer.** At [cron-job.org](https://cron-job.org) (free) → *Create
   cronjob*:
   - URL: `https://api.github.com/repos/<username>/tntf-poll/actions/workflows/notify.yml/dispatches`
   - Schedule: every 5 minutes
   - Advanced → Request method `POST`; body `{"ref":"main"}`; headers
     `Authorization: Bearer <the token>`, `Accept: application/vnd.github+json`,
     `X-GitHub-Api-Version: 2022-11-28`
   - Save. A test run should answer **204**.

Within a few minutes the Actions tab shows *Send notifications* runs marked
`workflow_dispatch` every 5 minutes.

**Auto-open is also backed up client-side:** GitHub's scheduler is throttled and
can lag, so as a safety net the app itself opens the poll the moment anyone
loads it past the poll-open time (once last week's game is settled). It's
idempotent — a Firestore transaction plus a stored marker mean concurrent
visitors and the Action can't double-open — so the poll reliably appears on the
day even if the robot is slow or off.

#### Setting up email (SMTP)

The notifier speaks plain SMTP, so any provider works — you just fill in the
same five secrets. Two good options:

**Option A — Gmail + app password (quickest, no domain needed).** Fine to start
with; it sends from your own Gmail.
1. Turn on **2-Step Verification** on your Google account (required for app
   passwords): [myaccount.google.com/security](https://myaccount.google.com/security).
2. Create an app password: [myaccount.google.com/apppasswords](https://myaccount.google.com/apppasswords)
   → name it "TNTF" → copy the 16-character code.
3. Set the secrets:

   | Secret | Value |
   |---|---|
   | `SMTP_HOST` | `smtp.gmail.com` |
   | `SMTP_PORT` | `465` |
   | `SMTP_USER` | your full Gmail address |
   | `SMTP_PASS` | the 16-char app password (no spaces) |
   | `MAIL_FROM` | your Gmail address |

   The app password doesn't expire on a timer — it keeps working until you
   change your Google password, turn off 2FA, or revoke it. Cap is ~500
   emails/day (far more than this group needs). Downside: mail is from your
   personal inbox and can occasionally land in spam.

**Option B — Resend (set-and-forget, better deliverability).** An API key that
never needs re-auth; not tied to your personal inbox. Free tier is 3,000
emails/month.
1. Sign up at [resend.com](https://resend.com) and (ideally) verify a domain you
   own — or use their test sender to trial it.
2. **API Keys → Create** → copy the key.
3. Resend → **SMTP** shows the settings; use them as the secrets:

   | Secret | Value |
   |---|---|
   | `SMTP_HOST` | `smtp.resend.com` |
   | `SMTP_PORT` | `465` |
   | `SMTP_USER` | `resend` |
   | `SMTP_PASS` | your Resend API key |
   | `MAIL_FROM` | an address on your verified domain, e.g. `poll@yourclub.com` |

Switching from A to B later is just changing these five secret values — no code
change, no redeploy. Other SMTP providers (Brevo, SendGrid, Amazon SES) work the
same way.

### 6. First run
- **Lock it down (once):** GitHub → **Actions → Set up security → Run
  workflow**, with your own Google email. It makes you the first organiser,
  publishes the database rules, moves emails, ability ratings and push tokens
  out of public view, and removes the old PINs. Tick *Dry run* first if you
  want to see what it'll do.
- **More organisers / the Statto:** on the site, **Organiser → Players →
  Organisers & Statto** — tick anyone who's signed in. They use their usual
  account; the tab just opens for them. You can't untick yourself, so there's
  always an organiser.
- Open the app, sign in with that Google account → **Organiser** opens.
- **Backups:** add a `BACKUP_PASSPHRASE` repository secret (a long passphrase
  you keep safe). Every night **Nightly backup** saves the whole database
  (except receipts), compressed and encrypted, as a download on that run for 90
  days. To restore, see the instructions at the top of `notify/restore.js`.
- The roster is pre-seeded from the group; edit it in the Organiser tab.
- After each game: **Organiser → Mark as played** (banks loyalty, saves the
  result to history). The next poll then opens itself at the configured
  day/time (Friday 10am by default) and emails everyone — or hit **Open the
  game** to put it out early. Either way, the "poll is open" notification goes
  to the whole group.

---

## Try it locally first (optional)
With no Firebase config, the app runs in **demo mode** on `localStorage` — fully
working but single-device, and with in-app (not push) status alerts. Good for a
look before wiring up Firebase.
```bash
npm run serve   # http://localhost:3000
npm test        # selection / penalty / notification-diff / stats logic
```

## History & analytics

The app ships with the group's real match history (**22 games**, Dec 2025 → Jul
2026) parsed from [`data/history.txt`](./data/history.txt). Each game records the
two teams and the score, which powers per-player analytics: **W-D-L, win %, goal
difference, win streaks, longest unbeaten run, current form** — shown on the
**Table** (a form guide per player) and the **You** profile.

- Source data lives in `data/history.txt`; run `node scripts/build-seed.mjs` to
  re-parse it into `public/seed-data.js` (the seed the app loads on first run).
- The builder canonicalises name variants (e.g. *Matt* → Matthew Eastwood,
  *Ismaeel* → Ismael Nazar) — the mapping is at the top of `scripts/build-seed.mjs`.
- **Names ↔ accounts:** history is keyed to a player *record*. When someone
  signs in they pick their name and their email links to that same record — so
  imported history and their account converge automatically. The Organiser
  roster shows a link tag against each name so you can spot who's connected.

> If you set up Firestore *before* this history existed, clear the `players` and
> `games` collections (or the `meta/config` doc) so the app re-seeds with it.

### Match highlights (two ways)

Highlights on the **History** detail view come from two sources, merged:

1. **In the app** — the Organiser (when completing a game) and the Statto (on
   any past game) can paste YouTube links and a match note straight onto the
   record. Nothing to commit; it saves to Firestore and shows immediately.
2. **A committed text file** — one file per game in
   [`public/content/games/`](./public/content/games/), for richer write-ups
   (labelled clips, longer notes). No build step, no manifest — add a file,
   commit/push, and the site renders it (fetched lazily when you open that
   result). Links entered in the app and in the file both show; duplicate videos
   are de-duped.

Copy [`_TEMPLATE.md`](./public/content/games/_TEMPLATE.md) to a file named after
the game's date (`YYYY-MM-DD.md`, e.g. `2026-01-13.md`) and fill in what you have:

```
video: https://youtu.be/THE_VIDEO_ID          # two-part highlights? add two
video: https://youtu.be/THE_SECOND_PART_ID
clip:  https://youtu.be/A_CLIP_ID | Faisal's screamer
note:  End-to-end stuff — **Bibs** edged it late on.
```

`video:` shows as full-width embeds (labelled *part 1 / part 2* when there are
two), `clip:` adds short clips with an optional `| caption`, and `note:` takes
plain text or light markdown. All fields are optional; games with no file just
show their line-ups and score. Any common YouTube URL shape works (`watch?v=`,
`youtu.be/`, `/embed/`, `/shorts/`); videos embed via `youtube-nocookie.com`.
See [`_HOWTO.md`](./public/content/games/_HOWTO.md) in that folder for the full
guide. (Files whose names start with `_` are docs, never treated as a game.)

## How it's built
- `public/` — static app, no build step:
  - `logic.js` — pure maths: ranking, penalties, status-change diff, stats, win/loss analytics (unit-tested).
  - `db.js` — Firestore when configured, `localStorage` otherwise. `seed-data.js` — generated history.
    Proof-of-payment pictures are shrunk on the phone to a JPEG (under ~900 KB)
    and stored in Firestore at `games/{game}/proofs/{player}` — the free plan has
    no Cloud Storage bucket — apart from the sign-ups, so the live squad view
    never downloads them. Only the player and the organisers can see them, and
    only the player's own linked account can write theirs (see `firestore.rules`).
    Receipts are **deleted 30 days after upload** by the notifier
    (`PROOF_RETENTION_DAYS` in `logic.js`); the paid tick stays.
  - `auth.js` — email magic-link sign-in. `messaging.js` — FCM push tokens.
  - `import.js` — parse a stats spreadsheet (CSV/TSV / Google Sheets) and resolve names + dates to players + fixtures (unit-tested).
  - `app.js` — the responsive UI (top-bar nav, This week / Join / History / Table / You / Rules / Organiser). `firebase-messaging-sw.js` — push service worker.
  - `content/games/` — one editable `<date>.md` per game's highlights (see above).
- `data/` + `scripts/build-seed.mjs` — historic results and the parser that builds the seed.
- `notify/` — the scheduled notification robot (reuses `logic.js` for identical ranking).
- `.github/workflows/` — Pages deploy + the notifier.

## The loyalty model (editable in Settings)
- **Play a game:** `+2`.
- **Bad conditions:** `+1` adverse weather (cold/wet) · `+1` cold season (Nov–Mar) — stack on top of playing.
- **Prompt sign-up (miss out on a spot):** the played reward **plus** the prompt bonus (default `+2` played `+1` bonus = **`+3`**) — *one more than the players who played* — for signing up within the prompt window (default 24h of the poll opening) but not making the squad. Softens the disappointment and lets keen reserves climb faster than regulars.
- **Step in to fill a gap:** signing up within 24h of kickoff **and playing** is worth `4 games` (`+8`) — but only when the squad was short of players who signed up in good time (capped at the number of gaps). No reward for just signing up late to a full squad.
- **Withdraw:** `before 5pm Mon` free · `after 5pm Mon` −3 · `within 12h (from 8am)` −5 · `within 6h` −8 · `within 3h / no-show` −10. (Editable in Settings; times shown assume the Tue 8pm game.)
- **Selection:** active sign-ups by **effective** loyalty (desc), ties broken by sign-up time. Effective loyalty = your full score if you signed up within the prompt window (default 24h of the poll opening), else half — so a slow regular can be leapfrogged by a keen early bird. Top `capacity` confirmed, rest reserves.
- **Table order:** by loyalty; ties broken by lowest win %, then fewest goals, then name.
- **Result:** the organiser enters the final score when marking a game as played (editable, along with the teams, right up until confirming); it's stored on the match record and drives win/loss analytics.

### Recommended format (5 / 7 / 8-a-side)
**7-a-side (a squad of 14) is the default every week**, whatever the turnout. It
only changes in two ways:
- **Too few at the squad deadline** (Monday 10:00 for a Tuesday game): with
  fewer than **13** in, it drops to **5-a-side** — the top 10 by loyalty play, the
  rest go to the bench (and need a smaller pitch). 13 or more stays 7-a-side.
  Until the deadline it stays 7-a-side however few are in; while we're short,
  the squad list shows a **dotted line under 10th place** so anyone below it can
  see they'd drop if we don't get the numbers. The 13 is set in Settings
  (`fiveASideBelow`).
- **16+ in and a strong 8-a-side vote** flips it to 8-a-side (below).

The organiser can always set the size by hand. At the deadline everyone is told
where they stand (one message each: "you're in" or "you're reserve #n").
- **The 7-vs-8 vote:** each player registers a preference for 7 or 8 (or none) on This week. We sum the **loyalty points** behind each camp — not the headcount, so regulars' voices carry further. It only switches to 8 when the 8-camp's loyalty beats the 7-camp's by more than the **`eightASideBias`** multiple (default **1.25×**, editable in Settings). That biases us toward 7: a slim majority won't do it — it takes an overwhelming, loyalty-weighted consensus. *Worked example:* 16 in — nine prefer 7 (90 loyalty), seven prefer 8 (130). The 8-camp must clear 90 × 1.25 = 112.5; 130 beats it, so it flips to 8. With only 100 loyalty it would stay 7, even as the headcount majority.
- Pure algorithm: `recommendedFormat()` in `logic.js` (shared by app + tests).

## Security
- **Who's an organiser** is a list in `meta/admins`: your Google email from
  the *Set up security* Action, plus anyone ticked in Organiser → Players. The
  database rules check it on every change, so the organiser tools can't be
  used by anyone else — there are no PINs to leak. Organisers can edit the list
  but not remove themselves. The same goes for the Statto (match stats only).
- **Players** can only act for themselves: their own sign-up (and once in, only
  stay in or withdraw with the penalty), their own payment and receipt, their
  own goals/assists and rating, their own profile. Loyalty can only go *down*
  from a player's own phone (a late-withdrawal penalty); everything else that
  changes it is the organiser's.
- **Private details** — emails, the organiser's ability ratings, push tokens,
  the organiser's alert email and staged announcements (which list
  recipients) — are readable only by the organisers (and a player's own, by
  them). Fixtures, results, names and loyalty stay public to anyone with the
  link.
- **Backups** run nightly, encrypted (the repo is public).
- The notifier, backups and setup use the Admin SDK with the
  `FIREBASE_SERVICE_ACCOUNT` secret, which bypasses the rules — keep that
  secret safe.
