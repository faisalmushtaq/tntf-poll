// app.js — vanilla mobile SPA. Talks to the data layer (db.js); no backend.
import { createDB } from './db.js';
import { createAuth } from './auth.js';
import { enablePush, pushSupported, pushConfigured, isIOS, isStandalone } from './messaging.js';
import { fetchWeather, weatherFlags } from './weather.js';
import * as logic from './logic.js';
import * as sheet from './import.js';

const $app = document.getElementById('app');

const LS = {
  get id() { return localStorage.getItem('tntf.playerId'); },
  set id(v) { v ? localStorage.setItem('tntf.playerId', v) : localStorage.removeItem('tntf.playerId'); },
  get pin() { return sessionStorage.getItem('tntf.pin') || ''; },
  set pin(v) { v ? sessionStorage.setItem('tntf.pin', v) : sessionStorage.removeItem('tntf.pin'); }
};

let db = null;
let auth = null;
let user = null;      // signed-in Firebase user (cloud mode) or null
// Once the "Set up security" Action has run (config.secured), organiser and
// Statto access come from being signed in with a listed Google account — no
// PINs. Before that, the PINs still apply.
let roles = { secured: false, admin: false, statto: false };
let rolesKey = '';
let lastRaw = null;   // latest snapshot from the data layer
let state = null;     // derived view for rendering
let history = null;   // completed games (loaded lazily for Stats)
let statsIndex = null, statsIndexFor = null; // memoized analytics, keyed on the `history` array ref
let lastTickSig = null; // last countdown signature, so the 20s ticker only re-renders on a real change
let formMetric = 'points'; // which metric the "Form over time" chart shows
let tab = 'week';
let detailId = null;  // which historic game the detail view is showing
let profileId = null; // which player the public profile view is showing
let navStack = [];    // view history for the back button: [{tab, detailId, profileId}]
let menuOpen = false; // mobile top-nav dropdown open?
let mediaCache = {};  // dateKey -> {videos, clips, note} | null (fetched, none) | undefined (unchecked)
let mediaPending = {}; // dateKey -> true while its file is loading
let weatherCache = {}; // cacheKey -> weather summary | null (none) | undefined (unchecked)
let weatherPending = {};
let authMode = 'signup'; // email form mode on the Join screen: 'signup' | 'signin'
let pendingName = null;   // name typed on account creation, used to name the roster record
let tableSort = { key: 'loyalty', dir: 'desc' }; // League-table sort column + direction
let perfSort = { key: 'g', dir: 'desc' };        // Performances-table sort column + direction
let adminUnlocked = false;
let adminTab = 'week';         // organiser sub-nav: week | matches | players | settings
let adminMatchId = null;       // which past match the organiser is editing (matches tab)
let pendingAction = null;      // 'in' | 'out' — two-tap confirm for sign-up / withdraw
let proofUploading = false;    // a proof-of-payment picture is being shrunk/uploaded
let proofView = null;          // open proof viewer: { playerId, gameId, name, loading, record, error }
let selfDraft = {};            // unsaved goals/assists the player is entering: { gameId: { g, a } }
let selfShowAll = false;       // "Your goals & assists": show every game, not just the latest
let stattoUnlocked = false;    // stats-keeper role unlocked this session?
let stattoGameId = null;       // which game the statto is editing
let importDraft = null;        // { text, targetGameId, resolved } — stats import preview
let ratingsImport = null;      // { text, url, resolved } — player-ratings import preview
let lineupDraft = null;        // organiser lineupDraft builder state { bibs:[], nonbibs:[] }
let lineupGameId = null;  // which game `lineupDraft` was built for
let lineupAdded = new Set();    // players the organiser pulled in who didn't respond on the poll
let lineupRemoved = new Set();  // players the organiser took out (won't be auto-re-added)
let lineupGuests = {};          // guest id -> display name, persisted only on the game record
let youTab = 'overview';      // You page section: overview | games | stats | settings
let profileEditing = false;   // You page: profile editor opened via the pencil (once the profile is set up)
let profilePhotoDraft = undefined; // undefined keeps the saved photo; data URL previews a new choice; null clears a custom photo
let installPromptEvent = null; // captured browser install prompt, when Android offers one

// Top-nav definition: [tab key, label]. Order is left→right on web,
// top→bottom in the mobile menu.
const NAV = [
  ['week', 'This week'],
  ['join', 'Join'],
  ['you', 'You'],
  ['history', 'History'],
  ['table', 'Table'],
  ['performances', 'Performances'],
  ['chemistry', 'Dream team'],
  ['rules', 'Rules'],
  ['admin', 'Organiser'],
  ['statto', 'Statto']
];

// Resolve "me": in cloud+auth mode match the signed-in account to a roster
// entry by uid/email; in demo mode fall back to the name saved on this device.
function resolveMe() {
  if (auth?.enabled) {
    if (!user) return null;
    const p = Object.values(lastRaw.playersById).find(x => x.uid === user.uid || (x.email && user.email && x.email.toLowerCase() === user.email.toLowerCase()));
    if (p) { LS.id = p.id; return p; }
    return null; // signed in but not linked to a roster spot yet
  }
  return LS.id ? lastRaw.playersById[LS.id] || null : null;
}

// Work out (again) what this account may do whenever the account, the player
// it's linked to, or the security switch changes; point the private-details
// listeners at what it may read.
async function refreshRoles() {
  if (!db || !lastRaw) return;
  const secured = !!(lastRaw.config && lastRaw.config.secured);
  const meId = state && state.me ? state.me.id : null;
  const key = `${user ? user.uid : ''}|${secured}|${meId}`;
  if (key === rolesKey) return;
  rolesKey = key;
  roles = await db.loadRoles(user);
  if (roles.secured) { adminUnlocked = roles.admin; stattoUnlocked = roles.statto; }
  db.refreshAccess({ admin: roles.admin, playerId: meId });
  if (user && meId) db.ensureUidLink(user.uid, meId);
  render();
}
// The organiser area / background tidy-ups are organiser-only once secured.
const isOrganiser = () => (roles.secured ? roles.admin : adminUnlocked);

// After an OAuth sign-in, make sure this account has a roster record. Matches
// an existing player by uid/email (backend-deduped); otherwise creates a fresh
// account:true record the organiser can later merge into a historic profile.
let accountPending = false;
async function ensureAccount(u) {
  if (!u || !db || accountPending) return;
  accountPending = true;
  try {
    // upsertAccount is the single source of truth: with the DB cache loaded it
    // matches an existing record by uid/email and only creates one when there's
    // genuinely none — so this is idempotent and can't spawn duplicates.
    const name = u.displayName || pendingName || (u.email || '').split('@')[0];
    pendingName = null;
    const id = await db.upsertAccount({ uid: u.uid, email: u.email, name, photoURL: u.photoURL });
    LS.id = id; // the players snapshot will re-render with the resolved record
  } catch (e) { console.error('account setup', e); toast(e.message || 'Sign-in failed', true); }
  finally { accountPending = false; }
}

// Heal any pre-existing duplicate accounts (same uid) left by the earlier race:
// collapse them into the richest record. Runs once per session when signed in.
let dedupeRan = false;
async function maybeDedupe() {
  if (dedupeRan || !db || !user || !lastRaw) return;
  if (lastRaw.config && lastRaw.config.secured && !roles.admin) return; // organisers tidy up
  const merges = logic.duplicateMerges(lastRaw.playersById);
  if (!merges.length) { dedupeRan = true; return; }
  dedupeRan = true;
  try { for (const m of merges) await db.mergePlayers(m.keep, m.drop); }
  catch (e) { console.error('dedupe', e); dedupeRan = false; }
}

// Client-side safety net for the weekly auto-open. The GitHub-Action notifier
// is the primary opener, but its schedule is throttled/unreliable — so whenever
// anyone loads the app past the poll-open time (default Friday 10am), with last
// week settled and this week not yet opened, we open it right then. db.autoOpenPoll
// is idempotent (a transaction + a stored marker), so concurrent visitors and the
// server can't double-open. Attempts once per due kickoff per session.
let autoOpenTriedFor = null;
async function maybeAutoOpen() {
  if (!db || !lastRaw || !state) return;
  // Once secured only an organiser's browser may open it (the notifier, which
  // runs every few minutes, is the main opener anyway).
  if (lastRaw.config && lastRaw.config.secured && !roles.admin) return;
  const plan = logic.autoOpenPlan(state.config, lastRaw.game, new Date(), state.config.autoOpenedKickoff || null);
  if (!plan) return;                              // not due (before open time / already open / already opened)
  if (autoOpenTriedFor === plan.kickoffAt) return; // don't re-attempt the same week this session
  autoOpenTriedFor = plan.kickoffAt;
  try {
    const r = await db.autoOpenPoll();
    if (r) toast(`This week's poll is open — sign up for ${r.dateLabel} ⚽`);
  } catch (e) { console.error('auto-open failed', e); autoOpenTriedFor = null; }
}

// One-time config self-heal: bring an older stored config up to the current
// defaults (venue name + pitch coordinates), so weather turns on and the venue
// updates without anyone touching Settings. Runs once per session.
let configMigrated = false;
function maybeMigrateConfig() {
  if (configMigrated || !db || !state) return;
  configMigrated = true;
  const patch = logic.configMigrationPatch(state.config);
  if (Object.keys(patch).length) db.updateConfig(patch).catch(e => console.error('config self-heal', e));
}

// ---- derive the render view from a raw snapshot ---------------------------
function buildView() {
  if (!lastRaw) return;
  const me = resolveMe();
  const playerId = me ? me.id : null;

  let game = null;
  const g = lastRaw.game;
  if (g && g.status !== 'completed' && g.status !== 'cancelled') {
    // Squad size follows the recommended format live (10 → 14 → 16 as people
    // sign up and vote) until the organiser locks it.
    const cap = logic.effectiveCapacity(g, lastRaw.signups, lastRaw.playersById, lastRaw.config);
    const ranked = logic.rankSignups(lastRaw.signups, lastRaw.playersById, cap, { pollOpenAt: g.createdAt, config: lastRaw.config });
    const mine = playerId ? ranked.find(r => r.playerId === playerId) : null;
    const hrs = logic.hoursUntilKickoff(g.kickoffAt);
    const paidBy = {}, proofBy = {};
    for (const s of lastRaw.signups) if (s.status !== 'withdrawn') { paidBy[s.playerId] = !!s.paid; if (s.proofAt) proofBy[s.playerId] = s.proofAt; }
    const withPaid = r => ({ ...r, paid: !!paidBy[r.playerId] });
    // People who've said they can't make it this week (no penalty, never in).
    const unavailable = lastRaw.signups.filter(s => s.status === 'out')
      .map(s => ({ playerId: s.playerId, name: lastRaw.playersById[s.playerId]?.name }))
      .filter(x => x.name)
      .sort((a, b) => a.name.localeCompare(b.name));
    const iAmOut = !!playerId && unavailable.some(u => u.playerId === playerId);
    // Who to collect the match fee from: the finalised team sheet once the
    // organiser has published teams (so add-ins are in and dropped players are
    // out), otherwise the ranked confirmed squad. Then anyone who's already
    // marked themselves paid is appended, so a payment is never hidden just
    // because that person isn't in the current squad.
    const payRoster = (() => {
      const teamIds = (g.teamsFinalised && g.teams && ((g.teams.bibs || []).length + (g.teams.nonbibs || []).length))
        ? [...new Set([...(g.teams.bibs || []), ...(g.teams.nonbibs || [])])]
        : ranked.filter(r => r.status === 'confirmed').map(r => r.playerId);
      const seen = new Set(); const out = [];
      const push = id => {
        if (seen.has(id)) return;
        const p = lastRaw.playersById[id]; if (!p) return;
        seen.add(id); out.push({ playerId: id, name: p.name, paid: !!paidBy[id], proofAt: proofBy[id] || null });
      };
      teamIds.forEach(push);
      for (const s of lastRaw.signups) if (paidBy[s.playerId] || proofBy[s.playerId]) push(s.playerId);
      return out;
    })();
    game = {
      id: g.id, status: g.status, dateLabel: g.dateLabel, kickoffAt: g.kickoffAt, pitchCost: g.pitchCost,
      capacity: cap, capacityLocked: !!g.capacityLocked,
      // Short of the 13 needed to keep 7-a-side before the squad deadline? Then
      // anyone below 10th could drop to the bench at the deadline (5-a-side).
      formatRisk: g.capacityLocked ? null : (() => {
        const r = logic.recommendedFormat(lastRaw.signups, lastRaw.playersById, lastRaw.config, { kickoffAt: g.kickoffAt });
        return r.atRisk ? { need: r.minFor7, count: r.count, deadlineISO: r.deadlineISO } : null;
      })(),
      createdAt: g.createdAt,
      venue: g.venue || lastRaw.config.venue,
      teams: g.teams || null, teamsFinalised: !!g.teamsFinalised,
      confirmed: ranked.filter(r => r.status === 'confirmed').map(withPaid),
      waitlist: ranked.filter(r => r.status === 'waitlist').map(withPaid),
      payRoster,
      totalIn: ranked.length,
      unavailable, iAmOut,
      // Players who withdrew this week (with the penalty docked), for the
      // organiser's one-tap penalty reversal.
      withdrawn: lastRaw.signups.filter(s => s.status === 'withdrawn')
        .map(s => ({ playerId: s.playerId, name: lastRaw.playersById[s.playerId]?.name, penalty: Number(s.penaltyApplied) || 0 }))
        .filter(x => x.name),
      me: mine ? { rank: mine.rank, status: mine.status, paid: !!paidBy[playerId], proofAt: proofBy[playerId] || null } : null,
      withdrawPenaltyNow: logic.penaltyForHours(hrs, lastRaw.config).penalty,
      // Each player's response this week: confirmed | waitlist | out | withdrawn
      // (absent = never responded). Drives the Team builder "add a player" labels.
      responseStatus: (() => {
        const m = {};
        for (const r of ranked) m[r.playerId] = r.status; // confirmed | waitlist
        for (const s of lastRaw.signups) {
          if (s.status === 'out') m[s.playerId] = 'out';
          else if (s.status === 'withdrawn') m[s.playerId] = 'withdrawn';
        }
        return m;
      })()
    };
  }
  const alert = game ? statusAlert(game, playerId) : null;
  state = { config: lastRaw.config, me, roster: lastRaw.roster, playersById: lastRaw.playersById, game, alert, announcement: lastRaw.announcement || null };
}

// Detect when my confirmed/reserve status changed since I last looked (works
// in every mode, no server needed) and surface it as an in-app banner.
function statusAlert(game, playerId) {
  if (!playerId || !game.me) return null;
  const key = 'tntf.laststatus.' + game.id + '.' + playerId;
  const prev = localStorage.getItem(key);
  const now = game.me.status;
  if (prev !== now) localStorage.setItem(key, now);
  if (!prev || prev === now) return null;
  if (now === 'confirmed') return { kind: 'in', text: "You've been promoted — you're now in the squad." };
  return { kind: 'wait', text: "You've moved to the reserves — you'll move up if someone drops." };
}

// ---- ui helpers -----------------------------------------------------------
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
function toast(msg, isErr = false) {
  let t = document.getElementById('toast');
  if (!t) {
    t = document.createElement('div'); t.id = 'toast';
    t.setAttribute('role', 'status'); t.setAttribute('aria-live', 'polite'); t.setAttribute('aria-atomic', 'true');
    document.body.appendChild(t);
  }
  t.textContent = msg; t.className = isErr ? 'err show' : 'show';
  clearTimeout(t._t); t._t = setTimeout(() => t.className = t.className.replace('show', ''), 2600);
}
function ordinal(n) { const s = ['th', 'st', 'nd', 'rd'], v = n % 100; return n + (s[(v - 20) % 10] || s[v] || s[0]); }
function avatarColor(name) { let h = 0; for (const c of name) h = (h * 31 + c.charCodeAt(0)) % 360; return `hsl(${h} 20% 56%)`; }
function initials(name) { return name.split(/\s+/).map(w => w[0]).slice(0, 2).join('').toUpperCase(); }
function avatarMarkup(p, { big = false } = {}) {
  const cls = `avatar${big ? ' big' : ''}`;
  const photo = p?.photoHidden ? null : (p?.photoData || p?.photoURL);
  if (photo) return `<img class="${cls} photo" src="${esc(photo)}" alt="${esc(p.name)}" />`;
  if (big && p?.photoHidden) return `<div class="${cls} crest-avatar" role="img" aria-label="${esc(p.name)}"><img src="./assets/crest-primary.svg" alt="" /></div>`;
  return `<div class="${cls}" style="background:${avatarColor(p.name)}" aria-label="${esc(p.name)}">${initials(p.name)}</div>`;
}
function fmtCountdown(iso) {
  const ms = new Date(iso) - Date.now();
  if (ms <= 0) return 'kicked off';
  const h = Math.floor(ms / 3.6e6), d = Math.floor(h / 24);
  if (d >= 1) return `${d}d ${h % 24}h to kickoff`;
  const m = Math.floor((ms % 3.6e6) / 6e4);
  return `${h}h ${m}m to kickoff`;
}

function playerRow(p, opts = {}) {
  const me = p.playerId === LS.id || p.id === LS.id;
  return `<div class="player ${me ? 'me' : ''}">
    ${opts.num != null ? `<div class="num">${opts.num}</div>` : ''}
    ${avatarMarkup(p)}
    <div class="info">
      <div class="name">${esc(p.name)}${me ? ' <span class="small">(you)</span>' : ''}</div>
      <div class="meta">${opts.meta ?? `${p.gamesPlayed ?? 0} games played`}</div>
    </div>
    ${opts.right ?? `<div class="loyalty">${p.loyalty}</div>`}
  </div>`;
}

// ---- top bar --------------------------------------------------------------
// Persistent full-width masthead + responsive nav. Inline links on the web,
// a hamburger dropdown on mobile. Rendered outside #app so it can span the
// full window width and stay sticky.
// Club crest mark for the masthead.
const BRAND_CREST = `<img class="brand-crest" src="./assets/crest-compact-mark.svg" alt="" aria-hidden="true" />`;

// New icon set (public/assets/*.svg) — small inline images on the editorial
// palette. `cls` adds a sizing class.
const ICON = (name, cls = '') => `<img class="ico${cls ? ' ' + cls : ''}" src="./assets/${name}.svg" alt="" aria-hidden="true" />`;
// The bib/vest marker for a team column: filled for bibs, outline for non-bibs.
const bibIcon = cls => ICON(cls === 'bibs' ? 'team-bibs' : 'team-non-bibs', 'bib-ico');

function renderTopbar() {
  const c = state.config;
  let bar = document.getElementById('topbar');
  if (!bar) {
    bar = document.createElement('header');
    bar.id = 'topbar';
    document.body.insertBefore(bar, $app);
  }
  bar.className = menuOpen ? 'open' : '';
  const loggedIn = !!state.me;
  const links = NAV.filter(([k]) => {
    if (k === 'join') return !loggedIn; // once you're in, Join collapses into You
    if (k === 'you') return loggedIn;
    return true;
  }).map(([k, label]) => {
    const active = tab === k || (tab === 'game' && k === 'history');
    return `<button type="button" class="navlink${active ? ' active' : ''}"${active ? ' aria-current="page"' : ''} onclick="go('${k}')">${label}</button>`;
  }).join('');
  bar.innerHTML = `<h1 class="sr-only">${esc(c.clubName)}</h1><div class="bar">
    <button type="button" class="brand" onclick="go('week')">${BRAND_CREST}<span class="brand-name">${esc(c.clubName)}</span></button>
    <button class="menu-btn" aria-label="Menu" aria-expanded="${menuOpen}" onclick="toggleMenu()">${menuOpen ? '✕' : '☰'}</button>
    <nav class="topnav">${links}</nav>
  </div>`;
}

// No connection: say so, so a sign-up that hasn't reached the server yet isn't
// mistaken for one that has. Firebase keeps the change and sends it on
// reconnect while the page stays open.
function offlineBanner() {
  return navigator.onLine === false
    ? `<div class="offline-banner" role="status">You're offline — anything you change will save when you're back online. Keep this page open.</div>` : '';
}
window.addEventListener('offline', () => { if (state) render(); });
window.addEventListener('online', () => { if (state) { render(); toast('Back online'); } });

function demoBanner() {
  return db.mode === 'local'
    ? `<div class="demo-banner">Demo mode · single device. Add your Firebase config to share with the group — see README.</div>` : '';
}

// ---- screens --------------------------------------------------------------

function weekScreen() {
  const g = state.game;
  const alert = state.alert ? `<div class="mine-banner ${state.alert.kind}">${state.alert.text}</div>` : '';
  if (!g) {
    // Between games: show the most recent result (who played, who scored)
    // instead of a blank slate, plus when the next poll opens.
    if (history === null) ensureHistory();
    const last = (history && history.length)
      ? [...history].sort((a, b) => gameDateKey(b).localeCompare(gameDateKey(a)))[0]
      : null;
    const signin = state.me ? '' : `<div class="card">${identityPrompt()}</div>`;
    if (last) {
      const pollOpen = state.config.pollOpenDay
        ? `<b>${esc(state.config.pollOpenDay)}${state.config.pollOpenTime ? ` at ${esc(state.config.pollOpenTime)}` : ''}</b>`
        : 'soon';
      return `${alert}
        ${lastResultCard(last)}
        <div class="card center"><p class="hint">That's this week wrapped up ⚽ — the next poll opens ${pollOpen} and you'll register here.</p></div>
        ${signin}`;
    }
    return `${alert}<div class="card center">
      <h2>No game open yet ⚽</h2>
      <p class="hint">The next poll opens after this week's game. When it's live you'll register here — your place is decided by loyalty, so there's no rush to be first.</p>
      ${state.me ? '' : identityPrompt()}
    </div>${nextGamePreview()}`;
  }

  // Once kickoff has passed the game is over: registration, withdrawal and the
  // 7-vs-8 vote no longer apply — the screen switches to "kicked off, awaiting
  // result" and points the organiser at entering the score.
  const kickedOff = logic.hoursUntilKickoff(g.kickoffAt) <= 0;
  const pct = Math.min(100, Math.round(g.confirmed.length / g.capacity * 100));
  let mine = '';
  if (!state.me) mine = `<div class="card">${identityPrompt()}</div>`;
  else if (g.me) mine = g.me.status === 'confirmed'
    ? `<div class="mine-banner in">${ICON('icon-confirmed', 'inline-ico')} You're IN — squad place #${g.me.rank} of ${g.capacity}</div>${kickedOff ? '' : calendarLink(g)}`
    : kickedOff
      ? `<div class="mine-banner wait">You were ${ordinal(g.me.rank - g.capacity)} reserve this week.</div>`
      : `<div class="mine-banner wait">⏳ You're ${ordinal(g.me.rank - g.capacity)} reserve. You'll move up if someone in the squad drops.</div>`;
  else if (g.iAmOut) mine = `<div class="mine-banner cant">You've said you can't make it this week — no problem, you won't be chased.</div>`;
  else mine = `<div class="mine-banner out">You haven't registered for this game yet.</div>`;

  // Post-kickoff: no more sign-up/withdraw; nudge the organiser to the result.
  const postGame = () => {
    const cta = adminUnlocked
      ? `<button class="btn-primary mt" onclick="go('admin')">Enter the result →</button>`
      : `<p class="small mt center">The organiser will post the score soon.</p>`;
    return `<p class="small mt center">⚽ This game has kicked off — registration's closed.</p>${cta}`;
  };

  const actionBtn = () => {
    if (!state.me) return '';
    if (g.status !== 'open') return `<button class="btn-ghost" disabled>Registration ${esc(g.status)}</button>`;
    if (g.me) {
      const pen = g.withdrawPenaltyNow;
      const warn = pen > 0
        ? `Withdrawing now costs <b>-${pen} loyalty</b> (${fmtCountdown(g.kickoffAt).replace(' to kickoff', '')} out).`
        : `Free to withdraw now — no penalty this far ahead.`;
      if (pendingAction === 'out') {
        return `<p class="small mt center">${warn} <b>Sure?</b></p>
          <div class="btn-row">
            <button class="btn-danger" onclick="withdraw()">Yes, withdraw${pen > 0 ? ` (-${pen})` : ''}</button>
            <button class="btn-ghost" onclick="cancelPending()">Keep my place</button>
          </div>`;
      }
      return `<p class="small mt center">${warn}</p><button class="btn-danger" onclick="askWithdraw()">Withdraw from this game</button>`;
    }
    // Not in the squad — sign-up flow (two-tap confirm so it's never a misfire).
    if (pendingAction === 'in') {
      return `<p class="small mt center">Confirm you're playing ${esc(g.dateLabel)}?</p>
        <div class="btn-row">
          <button class="btn-primary" onclick="signup()">Yes, I'm in →</button>
          <button class="btn-ghost" onclick="cancelPending()">Cancel</button>
        </div>`;
    }
    if (g.iAmOut) {
      return `<div class="btn-row">
        <button class="btn-primary" onclick="askSignup()">Changed my mind — I'm in →</button>
        <button class="btn-ghost" onclick="clearUnavailable()">Undo</button>
      </div>`;
    }
    return `<button class="btn-primary" onclick="askSignup()">I'm in for ${esc(g.dateLabel)} &nbsp;→</button>
      <button class="btn-ghost mt" onclick="markUnavailable()">Can't make it this week</button>`;
  };

  const kicker = kickedOff ? 'Kicked off' : g.status === 'open' ? 'Registration open' : g.status === 'locked' ? 'Squad locked' : g.status;
  const k = new Date(g.kickoffAt);
  const dateLine = k.toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' });
  const timeLine = k.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });

  return `
    ${alert}
    <div class="card">
      <div class="hero">
        <div class="kicker">${kicker}</div>
        <div class="date">${ICON('icon-fixture-date', 'fx-ico')}${esc(dateLine)}</div>
        <div class="fixture">${ICON('icon-kickoff-time', 'fx-ico')}${timeLine}${g.venue ? ` · ${ICON('icon-pitch-location', 'fx-ico')}${esc(g.venue)}` : ''}</div>
        ${weatherBlock(g)}
        <div class="count">${ICON('icon-squad-players', 'fx-ico')}${squadCountText(g)}${g.waitlist.length ? ` · ${g.waitlist.length} on the bench` : ''}${g.unavailable.length ? ` · ${g.unavailable.length} out` : ''} · ${fmtCountdown(g.kickoffAt)}</div>
        <div class="capbar"><span style="width:${pct}%"></span></div>
      </div>
      ${mine}
      ${kickedOff ? postGame() : actionBtn()}
      ${paymentControl(g)}
      ${kickedOff ? '' : pushPrompt(g)}
    </div>
    ${formatPrefControl()}
    ${teamsCard(g)}
    <div class="card">
      <h2>Squad &amp; reserves</h2>
      <p class="hint">Everyone can see the full list. Ranked by loyalty score — a regular who signs up late still ranks above a casual, so there's no rush to be first.</p>
      <div class="lu-head">Starting ${g.capacity} · by loyalty</div>
      ${squadLineup(g)}
      ${g.waitlist.length ? `<div class="lu-head sub">Reserves</div>${renderLineup(g.waitlist, g.capacity + 1, 'reserve')}` : ''}
      ${g.unavailable.length ? `<div class="lu-head sub">Can't make it this week (${g.unavailable.length})</div>
        <div class="unavail-list">${g.unavailable.map(u => `<span class="unavail-chip${u.playerId === state.me?.id ? ' me' : ''}">${esc(shortName(u.playerId, 'initial', u.name))}</span>`).join('')}</div>` : ''}
    </div>`;
}

// The format recommendation for the current game (5 / 7 / 8-a-side), or null.
function formatRec() {
  if (!lastRaw || !lastRaw.game || !state.game) return null;
  return logic.recommendedFormat(lastRaw.signups, state.playersById, state.config, { kickoffAt: lastRaw.game.kickoffAt });
}
function round1(n) { return Math.round((Number(n) || 0) * 10) / 10; }

// A signed-in player's standing 7-vs-8-a-side preference, on This week.
function formatPrefControl() {
  const g = state.game;
  if (!g || !state.me || g.status !== 'open') return '';
  if (logic.hoursUntilKickoff(g.kickoffAt) <= 0) return ''; // game's kicked off — vote's moot
  const pref = Number(state.me.formatPref) || 0;
  const btn = (val, label) => `<button type="button" class="aside-btn${pref === val ? ' on' : ''}" onclick="setFmtPref(${val})">${label}</button>`;
  const rec = formatRec();
  const recLine = rec && rec.count >= 14
    ? `<p class="small" style="margin-top:8px">Heading for <b>${rec.format}-a-side</b> this week — ${esc(rec.note)}</p>`
    : '';
  return `<div class="card">
    <div class="section-title" style="margin-top:0">7 or 8 a side?</div>
    <p class="hint" style="margin-top:-2px">Strong preference? Let us know. 7-a-side is the weekly default — it only switches to 8 when the loyalty behind "8" clearly outweighs "7". "No preference" is fine and counts for neither.</p>
    <div class="aside-row">
      ${btn(7, '7-a-side')}
      ${btn(8, '8-a-side')}
      ${btn(0, 'No preference')}
    </div>
    ${recLine}
  </div>`;
}

// Organiser-facing recommendation card, shown above the squad-size control. In
// auto mode the squad size already tracks this live; when the organiser has
// locked a different size it offers a one-tap switch to the recommendation.
function formatRecCard(g) {
  const rec = formatRec();
  if (!rec) return '';
  const followsRec = !g.capacityLocked;               // auto mode = squad already tracks the rec
  const pitchWarn = rec.needsPitch
    ? `<p class="small rec-warn">⚠ Needs an alternative (smaller) pitch — if none can be found, change the date/time or call the game off.</p>` : '';
  const vote = (rec.n7 || rec.n8)
    ? `<div class="rec-vote">7-a-side: <b>${rec.n7}</b> (loyalty ${rec.pts7}) · 8-a-side: <b>${rec.n8}</b> (loyalty ${rec.pts8}) · flips to 8 above ${rec.pts7} × ${rec.eightBias} = <b>${round1(rec.threshold)}</b></div>`
    : `<div class="rec-vote">No 7-vs-8 preferences in yet — defaulting to 7-a-side.</div>`;
  return `<div class="rec-box">
    <div class="rec-head">Recommended: <b>${rec.format}-a-side</b> · ${rec.capacity} squad · ${rec.count} in</div>
    <p class="small" style="margin-top:2px">${esc(rec.note)}</p>
    ${rec.count >= 14 ? vote : ''}
    ${pitchWarn}
    ${followsRec
      ? `<p class="small rec-ok">✓ Squad size is following this live${rec.capacity === g.capacity ? '' : ` (${rec.capacity})`}.</p>`
      : (rec.capacity === g.capacity
        ? `<p class="small rec-ok">✓ Your locked size matches the recommendation.</p>`
        : `<button class="btn-ghost mt" onclick="setCapacity('${g.id}',${rec.capacity})">Switch to ${rec.format}-a-side (${rec.capacity})</button>`)}
  </div>`;
}

// Player's own payment control — appears once you're in the squad. The main
// action is uploading proof (a screenshot of the transfer, or a photo), which
// ticks you off straight away and saves posting it in the group chat. A plain
// "I've paid" tick is still there for anyone who paid another way.
//
// The file picker deliberately has no `capture` attribute: on a phone that
// offers the camera *and* the photo library (where screenshots live), rather
// than forcing the camera.
function paymentControl(g) {
  if (!state.me || !g.me) return '';
  if (g.me.status !== 'confirmed' && !g.me.paid && !g.me.proofAt) return ''; // only once you're actually in
  const { paid, proofAt } = g.me;
  const picker = label => `<label class="btn btn-primary pay-upload${proofUploading ? ' busy' : ''}">
      <input class="pay-file" type="file" accept="image/*" onchange="uploadProof(this, '${g.id}')" ${proofUploading ? 'disabled' : ''} />
      ${proofUploading ? 'Uploading…' : label}
    </label>`;
  const viewBtn = `<button class="btn-ghost pay-btn" onclick="viewProof('${state.me.id}', '${g.id}')">View</button>`;

  if (proofAt && paid) {
    return `<div class="pay-row paid">
      <span class="pay-label">${ICON('icon-confirmed', 'inline-ico')} Paid — proof uploaded ${esc(fmtShortTime(proofAt))}. Thanks!</span>
      <div class="pay-actions">${viewBtn}<button class="btn-ghost pay-btn" onclick="removeProof('${g.id}')">Remove</button></div>
    </div>`;
  }
  if (proofAt && !paid) {
    // Uploaded, but the organiser has since unticked it — it didn't check out.
    return `<div class="pay-row">
      <span class="pay-label">${ICON('icon-payment', 'inline-ico')}The organiser marked your payment as not received. Have a word with them, or upload a new proof.</span>
      <div class="pay-actions">${viewBtn}${picker('Upload new proof')}</div>
    </div>`;
  }
  if (paid) {
    return `<div class="pay-row paid">
      <span class="pay-label">${ICON('icon-confirmed', 'inline-ico')} Payment confirmed — thanks!</span>
      <div class="pay-actions">${picker('Add proof')}<button class="btn-ghost pay-btn" onclick="markPaid('${g.id}', false)">Mark unpaid</button></div>
    </div>`;
  }
  return `<div class="pay-row">
    <span class="pay-label">${ICON('icon-payment', 'inline-ico')}Paid the match fee? Upload a screenshot of the transfer and you're ticked off — no need to post it in the group. Only signed-in members can see it, and it's deleted after ${logic.PROOF_RETENTION_DAYS} days.</span>
    <div class="pay-actions">${picker('Upload proof of payment')}<button class="btn-ghost pay-btn" onclick="markPaid('${g.id}', true)">Paid another way</button></div>
  </div>`;
}

// Nudge players in this week's game to turn on push, so the line-up and "you're
// in / bumped" alerts reach their phone. Browsers only allow push for people
// who opt in on their own device, and the switch used to live only on the You
// page — so few found it. Shown to signed-in players who've joined this game,
// until push is on (this device, or any device of theirs) or they tap "Not
// now", which hides it for PUSH_PROMPT_SNOOZE_DAYS. Adapts to what the phone
// can actually do: one tap where push works, the Home Screen step on an iPhone
// in Safari, and "open it in your browser" inside in-app browsers that can't do
// push at all. Hidden entirely if they've blocked it.
const PUSH_PROMPT_SNOOZE_DAYS = 30;
const lsGet = k => { try { return localStorage.getItem(k); } catch { return null; } };
const lsSet = (k, v) => { try { localStorage.setItem(k, v); } catch { /* private mode: just don't remember */ } };
function pushPrompt(g) {
  if (!auth?.enabled || !state.me || !g.me || !pushConfigured()) return '';
  if (lsGet('tntf.pushOn') || Object.keys(state.me.pushTokens || {}).length) return '';
  const snoozed = Number(lsGet('tntf.pushPromptSnoozed')) || 0;
  if (Date.now() - snoozed < PUSH_PROMPT_SNOOZE_DAYS * 86400000) return '';
  if ('Notification' in window && Notification.permission === 'denied') return '';

  const notNow = `<button class="btn-ghost pay-btn" onclick="snoozePushPrompt()">Not now</button>`;
  const lead = `${ICON('icon-bell', 'inline-ico')}Get a notification on your phone the moment the line-up's out, or if your spot changes.`;
  let body, actions;
  if (isIOS() && !isStandalone()) {
    body = `${lead} On iPhone, first tap the Share icon in Safari → <b>Add to Home Screen</b>, then open TNTF from your Home Screen and turn it on here.`;
    actions = notNow;
  } else if (!pushSupported()) {
    body = `${lead} This browser can't do notifications — if you opened TNTF from a link in another app, open it in Chrome or Safari and turn it on there.`;
    actions = notNow;
  } else {
    body = lead;
    actions = `<button class="btn-primary pay-btn" onclick="enablePushNow()">Turn on notifications</button>${notNow}`;
  }
  return `<div class="pay-row push-prompt"><span class="pay-label">${body}</span><div class="pay-actions">${actions}</div></div>`;
}
window.snoozePushPrompt = () => { lsSet('tntf.pushPromptSnoozed', String(Date.now())); render(); };

// "13 confirmed so far, of 14 spots" — not "13/14", which reads like 14 are in.
function squadCountText(g) {
  const n = g.confirmed.length, cap = g.capacity;
  return n >= cap ? `Squad full — all ${cap} spots taken` : `${n} confirmed so far, of ${cap} spots`;
}

// "Add to calendar": a one-event .ics with the kick-off, venue and a link back.
// A data: link works everywhere — iPhones hand it straight to Calendar,
// computers download it. Re-downloading after a reschedule updates the same
// event (same UID).
function calendarLink(g) {
  const ics = logic.gameCalendar(g, state.config, location.href.split('#')[0]);
  if (!ics) return '';
  const href = 'data:text/calendar;charset=utf-8,' + encodeURIComponent(ics);
  return `<a class="cal-link" href="${href}" download="tntf-${esc((g.kickoffAt || '').slice(0, 10))}.ics">${ICON('icon-fixture-date', 'inline-ico')}Add to calendar</a>`;
}

// "Tue 18:42" — short enough to sit inside a sentence.
function fmtShortTime(iso) {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleString('en-GB', { weekday: 'short', hour: '2-digit', minute: '2-digit' });
}

// Organiser payment tracker for the current squad. Reads the payment roster
// (the finalised team sheet once teams are published, otherwise the confirmed
// squad, plus anyone who's already paid), so it tracks the organiser's team
// re-selections and never hides a payment.
function paymentsAdmin(g) {
  const roster = g.payRoster || [];
  const paidCount = roster.filter(r => r.paid).length;
  const proofCount = roster.filter(r => r.paid && r.proofAt).length;
  const rows = roster.map(r => `<div class="pay-line">
      <span class="pay-name">${esc(r.name)}</span>
      ${r.proofAt ? `<button class="pay-proof" onclick="viewProof('${r.playerId}','${g.id}')" title="Uploaded ${esc(fmtShortTime(r.proofAt))}">${ICON('icon-confirmed', 'inline-ico')}proof</button>` : ''}
      <button class="pay-toggle${r.paid ? ' ok' : ''}" onclick="togglePaid('${r.playerId}','${g.id}',${r.paid ? 'false' : 'true'})">${r.paid ? `${ICON('icon-confirmed', 'inline-ico')} paid` : 'mark paid'}</button>
    </div>`).join('');
  return `<div class="section-title">Payments · ${paidCount}/${roster.length} paid${proofCount ? ` · ${proofCount} with proof` : ''}</div>
    <p class="hint" style="margin-top:-2px">Players upload a screenshot of their transfer, which ticks them off — tap <b>proof</b> to check it, and untick anyone whose doesn't add up. Tap <b>mark paid</b> to record cash on the night. Tracks your team re-selections, and anyone who's already paid stays listed.</p>
    <div class="pay-list">${rows || '<div class="empty">No one confirmed yet.</div>'}</div>`;
}

// Organiser: this week's pitch price. Defaults by format (5-a-side pitch for a
// squad of 10 or fewer); set it here for a different pitch or a one-off deal.
function pitchPriceSection(g) {
  const c = logic.withDefaults(state.config);
  const own = typeof g.pitchCost === 'number';
  const cost = logic.gamePitchCost(g, c);
  const five = (Number(g.capacity) || 14) <= 10;
  const per = g.capacity ? cost / g.capacity : 0;
  return `<div class="section-title">Pitch price</div>
    <p class="hint" style="margin-top:-2px"><b>£${cost.toFixed(2)}</b> this week${own ? ' (set for this game)' : ` — the default for ${five ? 'a 5-a-side' : 'the usual'} pitch`} · about <b>£${per.toFixed(2)} each</b> across ${g.capacity}. On a different pitch? Change it for this week only — it updates the line-up message too.</p>
    <div class="btn-row">
      <input id="pitchCostGame" type="number" inputmode="decimal" min="0" step="0.01" value="${cost.toFixed(2)}" />
      <button class="btn-ghost" onclick="savePitchCost('${g.id}')">Set price</button>
      ${own ? `<button class="btn-ghost" onclick="resetPitchCost('${g.id}')">Use default</button>` : ''}
    </div>`;
}
window.savePitchCost = async (id) => {
  const v = Number(document.getElementById('pitchCostGame')?.value);
  if (!Number.isFinite(v) || v < 0) return toast('Enter a price in £, e.g. 70', true);
  try { await db.setPitchCost(id, Math.round(v * 100) / 100); toast(`Pitch price set to £${v.toFixed(2)} for this game`); }
  catch (e) { toast(e.message, true); }
};
window.resetPitchCost = async (id) => {
  try { await db.setPitchCost(id, null); toast('Back to the default price'); }
  catch (e) { toast(e.message, true); }
};

// Organiser: "we're short" call-out — email + push to everyone who hasn't
// answered the poll yet (not those in, nor those who've said they're out).
function shortCalloutSection(g) {
  const answered = new Set([...(g.confirmed || []), ...(g.waitlist || [])].map(r => r.playerId).concat((g.unavailable || []).map(u => u.playerId), (g.withdrawn || []).map(w => w.playerId)));
  const reach = state.roster.filter(p => !answered.has(p.id)).length;
  const need = Math.max(0, g.capacity - g.confirmed.length);
  const ch = logic.notifyChannelsFor(state.config, 'short');
  const how = ch.email && ch.push ? 'an email and a push' : ch.email ? 'an email (push is off for this in Settings)' : ch.push ? 'a push (email is off for this in Settings)' : null;
  return `<div class="section-title">Short of players?</div>
    <p class="hint" style="margin-top:-2px">${g.confirmed.length} in${need ? `, ${need} more needed` : ''}. Send ${how || 'a message'} to the <b>${reach}</b> on the roster who haven't answered yet — not those who are in or have said they can't make it. You can untick people or hold it before it goes.</p>
    ${how ? '' : '<p class="small">Email and push are both off for call-outs in Settings → Notifications, so only Share to WhatsApp would work.</p>'}
    <label class="field">Add a line of your own (optional)</label>
    <input id="shortNote" maxlength="280" placeholder="e.g. Need 2 more or it's 5-a-side!" />
    <button class="btn-ghost mt" onclick="sendShortCallout('${g.id}')" ${reach ? '' : 'disabled'}>${ICON('icon-bell', 'inline-ico')}Send a "we're short" call-out</button>`;
}
window.sendShortCallout = async (id) => {
  const note = document.getElementById('shortNote')?.value || '';
  try { await db.sendShortCallout(id, { note }); render(); toast('Call-out going out on the next run — review it above'); window.scrollTo(0, 0); }
  catch (e) { toast(e.message, true); }
};

// Organiser: look back over the last four weeks' payments and receipts. Pick a
// game and its sign-ups are fetched (one small read) on demand.
let pastPay = null; // { gameId, loading, signups, error }
function pastPaymentsCard(currentId) {
  if (history === null) { ensureHistory(); return ''; }
  const games = logic.pastPaymentGames(history, new Date(), { excludeId: currentId });
  if (!games.length) return '';
  const sel = pastPay && games.find(g => g.id === pastPay.gameId);
  const chips = games.map(g => `<button type="button" class="aside-btn${sel && sel.id === g.id ? ' on' : ''}" onclick="openPastPay('${g.id}')">${esc(logic.gameDateLabel(g, state.config).replace(/ \d{4}$/, ''))}</button>`).join('');
  let body = `<p class="small">Pick a week to see who paid and check their receipts.</p>`;
  if (sel) {
    if (pastPay.loading) body = '<p class="hint">Loading…</p>';
    else if (pastPay.error) body = `<p class="hint">${esc(pastPay.error)}</p>`;
    else {
      const roster = logic.pastPaymentRoster(sel, pastPay.signups, state.playersById);
      const paid = roster.filter(r => r.paid).length, proofs = roster.filter(r => r.proofAt).length;
      const rows = roster.map(r => `<div class="pay-line">
          <span class="pay-name">${esc(r.name)}</span>
          ${r.proofAt ? `<button class="pay-proof" onclick="viewProof('${r.playerId}','${sel.id}')" title="Uploaded ${esc(fmtShortTime(r.proofAt))}">${ICON('icon-confirmed', 'inline-ico')}proof</button>` : ''}
          <button class="pay-toggle${r.paid ? ' ok' : ''}" onclick="togglePastPaid('${r.playerId}','${sel.id}',${r.paid ? 'false' : 'true'})">${r.paid ? `${ICON('icon-confirmed', 'inline-ico')} paid` : 'mark paid'}</button>
        </div>`).join('');
      body = `<div class="section-title">${esc(logic.gameDateLabel(sel, state.config))} · ${paid}/${roster.length} paid${proofs ? ` · ${proofs} with proof` : ''}</div>
        <div class="pay-list">${rows || '<div class="empty">No one on the team sheet for this game.</div>'}</div>`;
    }
  }
  return `<div class="card">
      <h2>Past weeks' payments</h2>
      <p class="hint" style="margin-top:-2px">The last four weeks. Receipts are kept for ${logic.PROOF_RETENTION_DAYS} days, then deleted (the paid tick stays).</p>
      <div class="aside-row past-pay-weeks">${chips}</div>
      ${body}
    </div>`;
}
window.openPastPay = async (gameId) => {
  if (pastPay && pastPay.gameId === gameId && !pastPay.loading) { pastPay = null; render(); return; } // tap again to close
  pastPay = { gameId, loading: true }; render();
  try {
    const signups = await db.loadGameSignups(gameId);
    if (pastPay && pastPay.gameId === gameId) pastPay = { gameId, signups };
  } catch (e) {
    if (pastPay && pastPay.gameId === gameId) pastPay = { gameId, error: e.message || 'Couldn\'t load that week' };
  }
  render();
};
window.togglePastPaid = async (playerId, gameId, paid) => {
  try {
    await db.setPaid(playerId, gameId, asBool(paid));
    if (pastPay && pastPay.gameId === gameId) { pastPay = { gameId, signups: await db.loadGameSignups(gameId) }; render(); }
  } catch (e) { toast(e.message, true); }
};

// Players who withdrew from a game, with the penalty each was docked. Works
// for the current game (inline signups) and any past game (denormalized
// withdrawnIds/withdrawnPenalties, or inline signups in demo mode).
function gameWithdrawals(g) {
  const raw = (Array.isArray(g.signups) && g.signups.length)
    ? g.signups.filter(s => s.status === 'withdrawn').map(s => ({ playerId: s.playerId, penalty: Number.isFinite(s.penaltyApplied) ? Number(s.penaltyApplied) : null }))
    : (g.withdrawnIds || []).map(id => ({ playerId: id, penalty: (g.withdrawnPenalties && Number.isFinite(g.withdrawnPenalties[id])) ? Number(g.withdrawnPenalties[id]) : null }));
  return raw.map(w => ({ ...w, name: state.playersById[w.playerId]?.name })).filter(w => w.name);
}
// Organiser control: one-tap reversal of a withdrawal penalty.
function withdrawalReverseCard(gameId, list) {
  if (!list || !list.length) return '';
  const rows = list.map(w => {
    const amt = w.penalty == null ? '' : w.penalty > 0 ? ` · −${w.penalty}` : ' · no penalty';
    return `<div class="pay-line">
      <span class="pay-name">${esc(w.name || '—')}${amt}</span>
      <button class="pay-toggle" onclick="reverseWithdrawal('${gameId}','${w.playerId}')">reverse${w.penalty > 0 ? ` +${w.penalty}` : ''}</button>
    </div>`;
  }).join('');
  return `<div class="section-title">Withdrawals</div>
    <p class="hint" style="margin-top:-2px">Reverse a drop-out to refund the loyalty penalty and clear the dropout — e.g. a genuine reason. They still stay out of that game.</p>
    <div class="pay-list">${rows}</div>`;
}

// Published teams (bibs vs non-bibs) shown once the organiser finalises them.
function teamsCard(g) {
  if (!g.teamsFinalised || !g.teams) return '';
  const col = (ids, label, cls) => `<div class="team-col">
      <div class="team-head ${cls}">${bibIcon(cls)}<span class="th-label">${label}</span> <span>${ids.length}</span></div>
      ${ids.map((id, i) => {
        const p = state.playersById[id];
        const me = id === state.me?.id;
        return `<div class="lu-row${me ? ' me' : ''}"><span class="lu-num">${i + 1}</span><span class="lu-name">${p ? playerLink(id, esc(shortName(id, 'initial', p.name))) : '—'}${me ? ' <span class="you">you</span>' : ''}</span></div>`;
      }).join('')}
    </div>`;
  return `<div class="card">
    <h2>Teams — ${esc(g.dateLabel)}</h2>
    <p class="hint">The teams for this week. These can still change before kickoff.</p>
    <div class="teams-grid">${col(g.teams.bibs || [], 'Bibs', 'bibs')}${col(g.teams.nonbibs || [], 'Non-bibs', 'nonbibs')}</div>
  </div>`;
}

// After a game's played — and before the next poll opens — This week presents
// the complete most recent report in place: score, scorers, conditions, teams,
// ratings and highlights. There is no separate details step to take.
function lastResultCard(g) {
  const b = g.scores?.bibs, n = g.scores?.nonbibs;
  const hasScore = Number.isFinite(b) && Number.isFinite(n);
  const res = !hasScore ? '' : b > n ? 'Bibs win' : n > b ? 'Non-bibs win' : 'Draw';
  const size = Math.max(g.teams?.bibs?.length || 0, g.teams?.nonbibs?.length || 0);
  const scorerChip = (id, v) => `<span class="scorer">${playerLink(id, esc(shortName(id, 'initial', state.playersById[id]?.name || '—')))}${v > 1 ? ` <span class="mult">×${v}</span>` : ''}</span>`;
  const scorers = logic.gameScorers(g).map(([id, v]) => scorerChip(id, v)).join(', ');
  const ownGoals = g.ownGoals && Object.keys(g.ownGoals).length
    ? Object.entries(g.ownGoals).filter(([, v]) => Number(v) > 0).map(([id, v]) => scorerChip(id, v)).join(', ')
    : '';
  const col = (ids, label, cls) => `<div class="team-col">
      <div class="team-head ${cls}">${bibIcon(cls)}<span class="th-label">${label}</span>${hasScore ? ` <span class="tscore">${cls === 'bibs' ? b : n}</span>` : ''}</div>
      ${(ids || []).map((id, i) => {
        const p = state.playersById[id]; const me = id === state.me?.id; const motm = logic.isMotm(g, id); const rating = logic.effectiveRating(g, id);
        return `<div class="lu-row${me ? ' me' : ''}${motm ? ' motm' : ''}"><span class="lu-num">${i + 1}</span><div class="lu-body"><span class="lu-name">${p ? playerLink(id, esc(p.name)) : '—'}${me ? ' <span class="you">you</span>' : ''}${motm ? ' <span class="motm-badge" title="Man of the match">MOTM</span>' : ''}</span>${rating != null ? `<span class="lu-rating">${starDisplay(rating)}</span>` : ''}</div></div>`;
      }).join('') || '<div class="empty">No line-up recorded.</div>'}
    </div>`;
  const weatherKey = 'last-' + g.id;
  if (g.weather) weatherCache[weatherKey] = g.weather;
  else ensureWeather(weatherKey, gameISO(g));
  const bonusNote = g.weatherBonus > 0
    ? `<p class="hint center wx-bonus">${ICON('icon-achievement', 'inline-ico')}Tough conditions: everyone who played earned +${g.weatherBonus} bonus loyalty.</p>` : '';
  const played = state.me && logic.gamePlayers(g).includes(state.me.id);
  const myRating = state.me && g.selfRatings ? Number(g.selfRatings[state.me.id]) || 0 : 0;
  const selfCard = played ? `<div class="card rate-self">
      <h2>Rate your game</h2>
      <p class="hint">How did you play? Tap a star, then tap it again to clear. Saved instantly; edit any time.${g.stattoRatings && g.stattoRatings[state.me.id] ? ' The Statto has also rated you, and your match rating is the average of the two.' : ''}</p>
      <div class="self-stars">${starInput('self-' + g.id, myRating, 'rateSelf')}</div>
    </div>` : '';
  return `<div class="card">
    <div class="kicker">Last result</div>
    <h2 style="margin-top:2px">${esc(gameLabel(g))}</h2>
    ${hasScore
      ? `<div class="scoreline"><span class="sl-side">Bibs</span><span class="sl-num">${b}</span><span class="sl-dash">–</span><span class="sl-num">${n}</span><span class="sl-side">Non-bibs</span></div>
         <p class="hint center" style="margin-top:6px">${res}${size ? ` · ${size}-a-side` : ''}</p>`
      : `<p class="hint center">Score not recorded yet${size ? ` · ${size}-a-side` : ''}.</p>`}
    ${scorers ? `<p class="hint center scorers-line" style="margin-top:4px">${ICON('icon-goal', 'inline-ico')} ${scorers}</p>` : ''}
    ${ownGoals ? `<p class="hint center og-line" style="margin-top:2px">${ICON('icon-own-goal', 'inline-ico')} Own goal: ${ownGoals}</p>` : ''}
    <div class="wx-center">${weatherLine(weatherKey)}</div>
    ${bonusNote}
    <div class="teams-grid detail mt">${col(g.teams?.bibs, 'Bibs', 'bibs')}${col(g.teams?.nonbibs, 'Non-bibs', 'nonbibs')}</div>
  </div>
  ${selfCard}
  ${mediaCard(g)}`;
}

// Abbreviate to Guardian lineupDraft style: "Darren Ellis" → "D. Ellis"; single
// names stay as-is ("Faisal", "Suki").
function abbrev(name) {
  const parts = String(name).trim().split(/\s+/);
  return parts.length < 2 ? name : `${parts[0][0]}. ${parts.slice(1).join(' ')}`;
}
// Clash-free short names for a player id (logic.shortNames), worked out across
// the whole roster so two Toms never look the same: style 'initial' gives
// "T. Exon" (or "Tom Exon" if that clashes), 'first' gives "Tom E.". Falls back
// to `name` for someone not on the roster.
let shortNameCache = null, shortNameFor = null, shortNameCount = -1;
function shortName(id, style = 'initial', name = '') {
  const pb = state?.playersById || {};
  const count = Object.keys(pb).length;
  if (shortNameFor !== pb || shortNameCount !== count) { shortNameCache = logic.shortNames(pb); shortNameFor = pb; shortNameCount = count; }
  const hit = shortNameCache[style]?.[id];
  if (hit) return hit;
  const n = name || pb[id]?.name || '—';
  return style === 'first' ? String(n).trim().split(/\s+/)[0] : abbrev(n);
}
// A tappable player name → opens their public profile. `labelHtml` is already
// escaped/formatted; pass a falsy id to render plain text (no link).
function playerLink(id, labelHtml) {
  if (!id || state?.playersById?.[id]?.guest) return labelHtml;
  return `<a class="pname" role="button" tabindex="0" onclick="event.stopPropagation();viewPlayer('${id}')">${labelHtml}</a>`;
}
// An ISO instant → the club-local YYYY-MM-DDTHH:MM a datetime-local input wants.
function toLocalInput(iso) {
  return logic.clubDateTimeInput(iso, state?.config || {});
}

// Two-column "Lineups / Substitutes" style list (Guardian match-report look).
// The squad list. Normally just the ranked lineup — but while we're short of the
// number needed to keep 7-a-side (13) before the squad deadline, the top 10 are
// safe and anyone below them could drop to the bench if it goes 5-a-side. Draw
// that as a dotted line with a plain explanation, the at-risk players beneath.
const FIVE_A_SIDE_SQUAD = 10;
function squadLineup(g) {
  const risk = g.formatRisk;
  if (!risk) return renderLineup(g.confirmed, 1, 'loyalty');
  const when = squadDeadlineLabel(risk.deadlineISO);
  const short = risk.need - risk.count;
  const msg = `We need to get to at least ${risk.need} to have a chance of this being 7-a-side — ${short === 1 ? '1 more' : `${short} more`} by ${when}. If we're still short then, it's 5-a-side: only the top ${FIVE_A_SIDE_SQUAD} play.`;
  if (g.confirmed.length <= FIVE_A_SIDE_SQUAD) {
    return `${renderLineup(g.confirmed, 1, 'loyalty')}<p class="small fmt-risk-note">${msg}</p>`;
  }
  return `${renderLineup(g.confirmed.slice(0, FIVE_A_SIDE_SQUAD), 1, 'loyalty')}
    <div class="fmt-cut" role="note"><span>${msg} Below this line would drop to the bench.</span></div>
    <div class="fmt-atrisk">${renderLineup(g.confirmed.slice(FIVE_A_SIDE_SQUAD), FIVE_A_SIDE_SQUAD + 1, 'loyalty')}</div>`;
}
// "Monday 10:00" — the squad deadline in club time.
function squadDeadlineLabel(iso) {
  const d = iso ? new Date(iso) : null;
  if (!d || Number.isNaN(d.getTime())) return 'the squad deadline';
  return d.toLocaleString('en-GB', { weekday: 'long', hour: '2-digit', minute: '2-digit', timeZone: state.config.timeZone || 'Europe/London' });
}

function renderLineup(list, startNum, badgeMode) {
  if (!list.length) return '<div class="empty">No one yet — be the first.</div>';
  const half = Math.ceil(list.length / 2);
  const row = (p, n, idx) => {
    const meCls = p.playerId === state.me?.id ? ' me' : '';
    const half = p.prompt === false ? `<span class="lu-half" title="Signed up after the prompt window — loyalty counts half for this spot">½</span>` : '';
    const badge = badgeMode === 'reserve'
      ? `<span class="lu-badge amber">${ordinal(idx + 1)}</span>`
      : `<span class="lu-badge" title="loyalty">${p.loyalty}</span>`;
    const you = p.playerId === state.me?.id ? ' <span class="you">you</span>' : '';
    return `<div class="lu-row${meCls}"><span class="lu-num">${n}</span><span class="lu-name">${playerLink(p.playerId, esc(shortName(p.playerId, 'initial', p.name)))}${you}${half}</span>${badge}</div>`;
  };
  const left = list.slice(0, half).map((p, i) => row(p, startNum + i, i)).join('');
  const right = list.slice(half).map((p, i) => row(p, startNum + half + i, half + i)).join('');
  return `<div class="lineupDraft"><div class="lu-col">${left}</div><div class="lu-col">${right}</div></div>`;
}

function nextGamePreview() {
  return `<div class="card">
    <h2>How selection works</h2>
    <p class="hint">When more than ${state.config.capacity} want to play, the squad is the top ${state.config.capacity} by <b>loyalty score</b> — you earn loyalty every game you play and lose it if you drop out late. It rewards regulars and removes the race to tap first.</p>
  </div>`;
}

// Mode-aware identity prompt:
//  • demo mode → pick your name (device-local)
//  • cloud + auth, signed out → OAuth provider buttons (Google etc.)
//  • cloud + auth, signed in → account is being set up (transient)
function identityPrompt() {
  if (auth?.enabled) {
    if (!user) {
      const btns = (auth.providers || []).map(p =>
        `<button class="btn-ghost provider mt" onclick="signIn('${p.name}')">${providerIcon(p.name)}<span>${esc(p.label)}</span></button>`).join('');
      const hasOAuth = (auth.providers || []).length > 0;
      const divider = hasOAuth && auth.emailPassword ? `<div class="or-divider">or</div>` : '';
      return `<h2>Sign in to register</h2>
        <p class="hint">Create an account or sign in — this is also how you're notified when your spot changes.</p>
        ${btns}
        ${auth.emailPassword ? divider + emailAuthForm() : ''}
        ${!hasOAuth && !auth.emailPassword ? '<p class="small">No sign-in methods configured yet — see README.</p>' : ''}
        <p class="small center mt">You can still see the squad and reserves without signing in.</p>`;
    }
    // Signed in, roster record still being created — resolves within a moment.
    return `<h2>Finishing sign-in…</h2>
      <p class="hint">Setting up your profile for ${esc(user.displayName || user.email || 'your account')}. One sec.</p>`;
  }
  return `<h2>What's your name?</h2>
    <p class="hint">Pick your name so we can track your loyalty. One tap and you're set on this phone.</p>
    <label class="sr-only" for="nameInput">Your name</label>
    <input id="nameInput" placeholder="e.g. ${esc((state.roster[0] && state.roster[0].name) || 'Your name')}" autocomplete="name" />
    <div class="mt"><button class="btn-primary" onclick="join()">Continue</button></div>
    <p class="small center mt">Already on the roster? Type your exact name to link up.</p>`;
}

// Small monochrome provider glyphs (inline so there are no external requests).
function providerIcon(name) {
  const wrap = inner => `<svg class="pv-icon" viewBox="0 0 24 24" aria-hidden="true">${inner}</svg>`;
  if (name === 'google') return wrap('<path fill="currentColor" d="M21.35 11.1H12v3.2h5.35c-.25 1.36-1.02 2.5-2.17 3.27v2.7h3.5c2.05-1.9 3.22-4.68 3.22-8 0-.72-.07-1.42-.2-2.09z"/><path fill="currentColor" d="M12 22c2.7 0 4.96-.9 6.62-2.43l-3.5-2.7c-.97.65-2.22 1.03-3.12 1.03-2.4 0-4.43-1.62-5.16-3.8H3.2v2.38A10 10 0 0 0 12 22z"/><path fill="currentColor" d="M6.84 14.1a5.99 5.99 0 0 1 0-3.82V7.9H3.2a10 10 0 0 0 0 8.98l3.64-2.78z"/><path fill="currentColor" d="M12 6.5c1.47 0 2.79.5 3.83 1.5l2.86-2.86A9.6 9.6 0 0 0 12 2 10 10 0 0 0 3.2 7.9l3.64 2.38C7.57 8.12 9.6 6.5 12 6.5z"/>');
  if (name === 'github') return wrap('<path fill="currentColor" d="M12 2a10 10 0 0 0-3.16 19.49c.5.09.68-.22.68-.48v-1.7c-2.78.6-3.37-1.34-3.37-1.34-.45-1.16-1.11-1.47-1.11-1.47-.91-.62.07-.6.07-.6 1 .07 1.53 1.03 1.53 1.03.9 1.53 2.36 1.09 2.94.83.09-.65.35-1.09.63-1.34-2.22-.25-4.55-1.11-4.55-4.94 0-1.09.39-1.98 1.03-2.68-.1-.25-.45-1.27.1-2.65 0 0 .84-.27 2.75 1.02a9.6 9.6 0 0 1 5 0c1.91-1.29 2.75-1.02 2.75-1.02.55 1.38.2 2.4.1 2.65.64.7 1.03 1.59 1.03 2.68 0 3.84-2.34 4.68-4.57 4.93.36.31.68.92.68 1.85v2.74c0 .27.18.58.69.48A10 10 0 0 0 12 2z"/>');
  if (name === 'microsoft') return wrap('<path fill="currentColor" d="M3 3h8.5v8.5H3zM12.5 3H21v8.5h-8.5zM3 12.5h8.5V21H3zM12.5 12.5H21V21h-8.5z"/>');
  return '';
}

// Email + password form for the Join screen. Two modes: create an account
// (with a name) or sign in to an existing one.
function emailAuthForm() {
  if (authMode === 'signin') {
    return `<form onsubmit="emailSignIn(); return false;">
      <label class="field" for="authEmail">Email</label>
      <input id="authEmail" type="email" inputmode="email" autocomplete="email" placeholder="you@email.com" required />
      <label class="field" for="authPassword">Password</label>
      <input id="authPassword" type="password" autocomplete="current-password" placeholder="Your password" required />
      <button type="submit" class="btn-primary mt">Sign in</button>
      <p class="small center mt"><button type="button" class="inline-link" onclick="resetPw()">Forgot password?</button> · New here? <button type="button" class="inline-link" onclick="setAuthMode('signup')">Create an account</button></p>
    </form>`;
  }
  return `<form onsubmit="emailSignUp(); return false;">
    <label class="field" for="authName">Your name</label>
    <input id="authName" autocomplete="name" placeholder="e.g. ${esc((state.roster[0] && state.roster[0].name) || 'Your name')}" required />
    <label class="field" for="authEmail">Email</label>
    <input id="authEmail" type="email" inputmode="email" autocomplete="email" placeholder="you@email.com" required />
    <label class="field" for="authPassword">Password</label>
    <input id="authPassword" type="password" autocomplete="new-password" placeholder="At least 6 characters" minlength="6" required />
    <button type="submit" class="btn-primary mt">Create account</button>
    <p class="small center mt">Already have an account? <button type="button" class="inline-link" onclick="setAuthMode('signin')">Sign in</button></p>
  </form>`;
}

// The number behind each sortable column (0 when a player has no games yet).
function tableValue(e, key) {
  const an = e.an;
  const has = an && an.played;
  switch (key) {
    case 'played': return has ? an.played : (e.p.gamesPlayed || 0);
    case 'gf': return has ? an.gf : 0;
    case 'winPct': return has ? an.winPct : 0;
    case 'loyalty': return e.p.loyalty || 0;
    default: return 0;
  }
}
// Canonical order: loyalty desc, then lowest win %, fewest goals, then name.
function canonicalOrder(a, b) {
  return (b.p.loyalty - a.p.loyalty)
    || (tableValue(a, 'winPct') - tableValue(b, 'winPct'))
    || (tableValue(a, 'gf') - tableValue(b, 'gf'))
    || a.p.name.localeCompare(b.p.name);
}

function tableScreen() {
  const { key, dir } = tableSort;
  const idx = getFormatIndex(statsFormat);
  const entries = state.roster.map(p => ({ p, an: idx ? idx.players[p.id]?.analytics : null }));
  entries.sort((a, b) => {
    if (key === 'loyalty') { const c = canonicalOrder(a, b); return dir === 'desc' ? c : -c; }
    let cmp = key === 'name' ? a.p.name.localeCompare(b.p.name) : tableValue(a, key) - tableValue(b, key);
    cmp = dir === 'asc' ? cmp : -cmp;
    return cmp || canonicalOrder(a, b); // stable tie-break
  });
  const rows = entries.map(({ p, an }, i) => {
    const me = p.id === state.me?.id;
    const played = an && an.played ? an.played : (statsFormat === 'all' ? p.gamesPlayed : 0);
    const tg = an && an.played ? an.gf : '—';
    const win = an && an.played ? an.winPct + '%' : '—';
    const form = an && an.played ? formGuide(an.form.slice(0, 6)) : '<span class="tdash">—</span>';
    return `<tr class="${me ? 'me' : ''}">
      <td class="c-pos">${i + 1}</td>
      <td class="c-player"><span class="tp-name">${playerLink(p.id, esc(p.name))}</span>${me ? ' <span class="small">(you)</span>' : ''}</td>
      <td class="c-num">${played}</td>
      <td class="c-num">${tg}</td>
      <td class="c-num">${win}</td>
      <td class="c-form">${form}</td>
      <td class="c-pts">${p.loyalty}</td>
    </tr>`;
  }).join('');
  const arrow = k => key === k ? `<span class="sort-arrow">${dir === 'asc' ? '↑' : '↓'}</span>` : '';
  const th = (k, label, cls, attrs = '') => `<th class="${cls} sortable${key === k ? ' active' : ''}" ${attrs} onclick="sortTable('${k}')">${label}${arrow(k)}</th>`;
  return `<div class="card">
    <h2>League table</h2>
    <p class="hint">Ranked by loyalty points — turn up each week to climb. <b>Tap a heading to sort; tap again to reverse.</b> Swipe sideways to see every column; tap <b>You</b> for your profile.</p>
    ${history ? formatSwitch() : ''}
    ${statsFormat !== 'all' ? `<p class="small" style="margin-top:4px">GP, TG, Win% and Form are for ${statsFormat === '5' ? '5-a-side' : '7 & 8-a-side'} games only; loyalty (Pts) is always all games.</p>` : ''}
    <div class="table-scroll">
      <table class="stats-table">
        <thead><tr>
          <th class="c-pos">#</th>
          ${th('name', 'Player', 'c-player')}
          ${th('played', 'GP', 'c-num', 'title="Games played"')}
          ${th('gf', 'TG', 'c-num', 'title="Team goals — goals your team scored in games you played"')}
          ${th('winPct', 'Win%', 'c-num')}
          <th class="c-form">Form</th>
          ${th('loyalty', 'Pts', 'c-pts')}
        </tr></thead>
        <tbody>${rows || '<tr><td colspan="7" class="empty">No players yet.</td></tr>'}</tbody>
      </table>
    </div>
  </div>`;
}

// Columns on the Performances page — priority order (goals first). Each maps to
// a key on the playerPerformance() total. `pct` marks a percentage column.
const PERF_COLS = [
  { key: 'appearances', label: 'GP', title: 'Games played' },
  { key: 'motm', label: 'MotM', title: 'Man-of-the-match awards' },
  { key: 'rating', label: '★', title: 'Average match rating (self + Statto)', rating: true },
  { key: 'g', label: 'G', title: 'Goals' },
  { key: 'a', label: 'A', title: 'Assists' },
  { key: 'sv', label: 'Sv', title: 'Saves' },
  { key: 'sh', label: 'Sh', title: 'Shots' },
  { key: 'sot', label: 'SoT', title: 'Shots on target' },
  { key: 'tkl', label: 'Tkl', title: 'Tackles' },
  { key: 'blk', label: 'Blk', title: 'Blocks' },
  { key: 'pass', label: 'Pass', title: 'Passes' },
  { key: 'passPct', label: 'Pass%', title: 'Pass completion %', pct: true },
  { key: 'og', label: 'OG', title: 'Own goals' }
];
// Display value for a Performances cell.
function perfCell(perf, c) {
  if (c.pct) return perf[c.key] + '%';
  if (c.rating) return perf.ratingGames ? perf.rating.toFixed(1) : '—';
  return perf[c.key];
}

// ---- dream team & chemistry -------------------------------------------------
// Who clicks with whom, the best seven, and a squad for every regular. The
// maths is in logic.js (chemistryModel); here it's laid out as a network.
let chemCache = null, chemCacheFor = null, chemPick = null;
function getChemistry() {
  if (!history || !state) return null;
  if (chemCacheFor !== history) {
    const model = logic.chemistryModel(history);
    const regulars = model.ids.filter(id => model.played[id] >= logic.CHEM_MIN_GAMES && state.playersById[id] && !state.playersById[id].guest);
    // Only the dream team is shown — no ranking of everyone else into weaker
    // squads. In the layout, 0 = dream team, 1 = everyone else.
    const dream = logic.bestSquad(model, regulars, 7);
    const squads = [dream];
    const squadOf = Object.fromEntries(regulars.map(id => [id, dream.squad.includes(id) ? 0 : 1]));
    const links = logic.chemistryLinks(model, regulars);
    chemCache = { model, regulars, squads, squadOf, links, layout: chemLayout(regulars, links, squadOf) };
    chemCacheFor = history;
  }
  return chemCache;
}
// A small force-directed layout (Fruchterman–Reingold), started from a circle
// grouped by squad so it comes out the same every time. Linked players pull
// together, everyone pushes apart, and squad-mates get a gentle extra pull so
// the groups read as groups.
function chemLayout(ids, links, squadOf) {
  const W = 1000, H = 1000, n = ids.length; if (!n) return {};
  const order = [...ids].sort((a, b) => (squadOf[a] - squadOf[b]) || a.localeCompare(b));
  const pos = {};
  order.forEach((id, i) => { const t = (2 * Math.PI * i) / n; pos[id] = { x: W / 2 + 380 * Math.cos(t), y: H / 2 + 380 * Math.sin(t) }; });
  const k = Math.sqrt((W * H) / n) * 0.62;
  const springs = links.map(l => [l.a, l.b, 1 + l.chem]);
  for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) if (squadOf[order[i]] === squadOf[order[j]]) springs.push([order[i], order[j], 0.35]);
  let temp = 120;
  for (let it = 0; it < 400; it++) {
    const d = Object.fromEntries(order.map(id => [id, { x: 0, y: 0 }]));
    for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) {
      const a = order[i], b = order[j];
      let dx = pos[a].x - pos[b].x, dy = pos[a].y - pos[b].y; const dist = Math.max(1, Math.hypot(dx, dy));
      const f = (k * k) / dist; dx /= dist; dy /= dist;
      d[a].x += dx * f; d[a].y += dy * f; d[b].x -= dx * f; d[b].y -= dy * f;
    }
    for (const [a, b, w] of springs) {
      if (!pos[a] || !pos[b]) continue;
      let dx = pos[a].x - pos[b].x, dy = pos[a].y - pos[b].y; const dist = Math.max(1, Math.hypot(dx, dy));
      const f = (dist * dist / k) * w * 0.4; dx /= dist; dy /= dist;
      d[a].x -= dx * f; d[a].y -= dy * f; d[b].x += dx * f; d[b].y += dy * f;
    }
    for (const id of order) {
      const m = Math.hypot(d[id].x, d[id].y) || 1;
      pos[id].x += (d[id].x / m) * Math.min(m, temp); pos[id].y += (d[id].y / m) * Math.min(m, temp);
      pos[id].x = Math.min(W - 90, Math.max(90, pos[id].x)); pos[id].y = Math.min(H - 60, Math.max(50, pos[id].y));
    }
    temp = Math.max(2, temp * 0.985);
  }
  // Stretch to fill the frame, then nudge apart anyone still overlapping so
  // every name can be read.
  const xs = order.map(id => pos[id].x), ys = order.map(id => pos[id].y);
  const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  for (const id of order) {
    pos[id].x = 90 + ((pos[id].x - x0) / Math.max(1, x1 - x0)) * (W - 180);
    pos[id].y = 50 + ((pos[id].y - y0) / Math.max(1, y1 - y0)) * (H - 130);
  }
  for (let it = 0; it < 60; it++) {
    for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) {
      const a = pos[order[i]], b = pos[order[j]];
      const dx = a.x - b.x, dy = a.y - b.y, dist = Math.max(1, Math.hypot(dx, dy)), min = 110;
      if (dist < min) { const push = (min - dist) / 2; a.x += dx / dist * push; a.y += dy / dist * push; b.x -= dx / dist * push; b.y -= dy / dist * push; }
    }
    for (const id of order) { pos[id].x = Math.min(W - 90, Math.max(90, pos[id].x)); pos[id].y = Math.min(H - 80, Math.max(50, pos[id].y)); }
  }
  return pos;
}
// First name, made unique across the roster ("Tom E." / "Tom C.").
const firstName = id => shortName(id, 'first');
const signed = x => `${x >= 0 ? '+' : '−'}${Math.abs(x).toFixed(1)}`;
// A folded "What does this mean?" box under each part of the Dream team page.
const explainBox = (title, body) => `<details class="fold-sec chem-explain"><summary>${title}</summary>${body}</details>`;
const choose = (n, k) => { let r = 1; for (let i = 1; i <= k; i++) r = r * (n - k + i) / i; return Math.round(r); };
function chemistryScreen() {
  if (history === null) { ensureHistory(); return `<div class="card"><h2>Dream team</h2><p class="hint">Loading…</p></div>`; }
  const c = getChemistry();
  if (!c || c.regulars.length < 7) return `<div class="card"><h2>Dream team</h2><p class="hint">Not enough games with teams and a score yet — this fills in once there are a few weeks of results.</p></div>`;
  const { model, regulars, squads, squadOf, links, layout } = c;
  const sel = chemPick && regulars.includes(chemPick) ? chemPick : null;
  const touches = l => sel && (l.a === sel || l.b === sel);
  const maxChem = Math.max(...links.map(l => l.chem), 0.1);
  const edges = links.map(l => {
    const a = layout[l.a], b = layout[l.b];
    const cls = sel ? (touches(l) ? ' on' : ' dim') : '';
    return `<line class="chem-edge${cls}" x1="${a.x.toFixed(0)}" y1="${a.y.toFixed(0)}" x2="${b.x.toFixed(0)}" y2="${b.y.toFixed(0)}" stroke-width="${(2 + 10 * l.chem / maxChem).toFixed(1)}"><title>${esc(firstName(l.a))} & ${esc(firstName(l.b))}: ${signed(l.chem)} goals a game together (${l.games} games)</title></line>`;
  }).join('');
  const linked = new Set(sel ? links.filter(touches).flatMap(l => [l.a, l.b]) : []);
  const nodes = regulars.map(id => {
    const p = layout[id], r = 14 + Math.min(16, model.played[id] / 2.5);
    const cls = sel ? (id === sel ? ' sel' : linked.has(id) ? '' : ' dim') : '';
    return `<g class="chem-node${cls}" role="button" tabindex="0" onclick="pickChem('${id}')" aria-label="${esc(state.playersById[id].name)}">
      <circle cx="${p.x.toFixed(0)}" cy="${p.y.toFixed(0)}" r="${r.toFixed(0)}" fill="${squadOf[id] === 0 ? 'var(--green)' : '#b9b3a6'}" />
      <text x="${p.x.toFixed(0)}" y="${(p.y + r + 30).toFixed(0)}">${esc(firstName(id))}</text></g>`;
  }).join('');
  const panel = sel ? (() => {
    const best = logic.bestPartners(model, sel, regulars, { n: 3 });
    return `<div class="chem-panel"><b>${esc(state.playersById[sel].name)}</b> · ${squadOf[sel] === 0 ? 'in the dream team · ' : ''}${model.played[sel]} games
      ${best.length ? `<div class="small">Clicks best with: ${best.map(b => `${esc(firstName(b.id))} (${signed(b.chem)}, ${b.games} games together)`).join(' · ')}</div>` : '<div class="small">No stand-out partnership yet.</div>'}
      <button type="button" class="inline-link small" onclick="pickChem(null)">Clear</button></div>`;
  })() : '<p class="small center">Tap a player to see who they click with.</p>';
  const squadCard = sq => `<div class="chem-squad"><div class="chem-squad-h"><span class="chem-dot" style="background:var(--green)"></span>Dream team</div>
      <div class="chem-names">${sq.squad.map(id => playerLink(id, esc(state.playersById[id].name))).join(', ')}</div></div>`;
  const pairRows = links.slice(0, 8).map(l => `<div class="pay-line"><span class="pay-name">${playerLink(l.a, esc(firstName(l.a)))} &amp; ${playerLink(l.b, esc(firstName(l.b)))}</span><span class="small">${l.wins}W ${l.draws}D ${l.losses}L together · <b>${signed(l.chem)}</b></span></div>`).join('');
  return `<div class="card">
      <h2>Dream team</h2>
      <p class="hint">Who makes the best seven, and who clicks with whom — worked out from ${model.games} games with teams and a score. Regulars only (${logic.CHEM_MIN_GAMES}+ games).</p>
      ${squadCard(squads[0])}
      <p class="small">Rated <b>${signed(squads[0].rating)}</b> goals a game better than an average side. Picked by checking every possible seven, not by guessing.</p>
      ${explainBox('What does this mean?', `
        <p class="small"><b>The dream team</b> is the seven players who, on past results, would be expected to beat other sides by the most.</p>
        <p class="small"><b>"${signed(squads[0].rating)} goals a game"</b> is how many goals this seven would be expected to win by, on average, against a side of seven ordinary players. Ordinary here means an average of everyone who's played.</p>
        <p class="small"><b>How it's chosen:</b> there are ${c.regulars.length} regulars, and ${choose(c.regulars.length, 7).toLocaleString('en-GB')} different ways to pick seven of them. The page rates every one of those sevens and shows the highest-rated. Nobody chooses the team by hand. Most of a side's rating comes from how much each player adds, plus a small bonus or penalty for how well its players have done together. "How it's worked out", at the bottom, gives the details.</p>
        <p class="small"><b>Who counts:</b> only regulars, meaning anyone with ${logic.CHEM_MIN_GAMES} or more games that have teams and a score. That's so a newcomer who played once and won big doesn't sneak in.</p>
        <p class="small"><b>It updates itself.</b> It's worked out afresh from all the results each time the page opens, so every new result can change it.</p>`)}
    </div>
    <div class="card">
      <h2>The network</h2>
      <p class="hint">Lines join teammates whose sides did better together than you'd expect from each of them alone — thicker is stronger. The dream team is in green.</p>
      <svg class="chem-net" viewBox="0 0 1000 1000" role="img" aria-label="Network of player partnerships">${edges}${nodes}</svg>
      ${panel}
      ${explainBox('How to read the network', `
        <p class="small"><b>Each dot is a regular.</b> Bigger dots have played more games. <span class="chem-key" style="background:var(--green)"></span><b>Green</b> dots are the dream team, and <span class="chem-key" style="background:#b9b3a6"></span><b>grey</b> dots are everyone else.</p>
        <p class="small"><b>A line between two players</b> means their side has done better when they were teammates than you'd expect from each of them on their own. In other words, they seem to click. Only pairs with ${logic.CHEM_MIN_TOGETHER}+ games together get a line, and only when they've done better together, never worse. Each player's single best partnership is always drawn, plus the strongest ones overall.</p>
        <p class="small"><b>Thicker lines</b> are stronger partnerships. <b>Players drawn close together</b> are pulled in by their lines, so tight clusters are groups who've done well together. Where a dot sits on the page has no other meaning: top or bottom, left or right, isn't better or worse.</p>
        <p class="small"><b>Tap a player</b> to light up their lines and see who they click with best: the extra goals a game when they're together, and how many games that's based on. Tap again, or <i>Clear</i>, to go back.</p>
        <p class="small">A player with no line just hasn't played ${logic.CHEM_MIN_TOGETHER} games with anyone they've clicked with yet. It doesn't mean they play badly with others.</p>`)}
    </div>
    <div class="card">
      <h2>Strongest partnerships</h2>
      <p class="hint">Goals a game better than expected when they're on the same side. Pairs with ${logic.CHEM_MIN_TOGETHER}+ games together.</p>
      <div class="pay-list">${pairRows}</div>
      ${explainBox('What do the numbers mean?', (() => {
        const t = links[0];
        const eg = t ? `<p class="small"><b>For example,</b> ${esc(firstName(t.a))} &amp; ${esc(firstName(t.b))} have ${signed(t.chem)}: over their ${t.games} games as teammates (${t.wins} won, ${t.draws} drawn, ${t.losses} lost), their side did about ${Math.abs(t.chem).toFixed(1)} goals a game better than you'd predict from the two of them separately.</p>` : '';
        return `<p class="small"><b>The number on the right</b> (e.g. +0.6) is extra goals a game. When this pair are on the same side, their team has finished about that many goals better off than you'd expect from how good each of them is on their own. It's the "together bonus" on top of their individual quality.</p>
        ${eg}
        <p class="small"><b>W D L</b> is their record as teammates: games won, drawn and lost. It's there for interest. The bonus doesn't come from wins alone, because a pair of strong players will win a lot anyway. The question is whether they win by more than their quality suggests.</p>
        <p class="small"><b>Why ${logic.CHEM_MIN_TOGETHER}+ games?</b> Two or three games together is mostly luck. With fewer games, the number is also pulled towards zero, so a pair needs a solid run together to show a big bonus.</p>`;
      })())}
      <details class="fold-sec chem-explain"><summary>How it's worked out, step by step</summary>
        <p class="small"><b>What goes in.</b> Every played game with both teams and a final score: ${model.games} so far. Nothing else counts, not goals scored, ratings or loyalty. Just who played on which side and the result.</p>
        <p class="small"><b>Step 1: how much each player adds.</b> Suppose every player is worth some number of goals a game to whichever side they're on. Add up the numbers on bibs, take away the non-bibs, and that should roughly match the final score difference. The page finds the set of numbers that fits all ${model.games} games best at once. Because it uses every game together, it accounts for who you played with and against. Scoring lots in a game full of strong teammates counts for less than winning with a weaker side. This is the "adjusted plus-minus" method used to rate players in basketball and ice hockey.</p>
        <p class="small"><b>Being fair to people with few games.</b> Everyone starts at average (0), and their number only moves away from 0 as the evidence builds up. One big night doesn't make a star, and one bad night doesn't sink anyone. (Statisticians call this "ridge regression".) Individual numbers aren't shown on this page. They only feed into the dream team.</p>
        <p class="small"><b>Step 2: chemistry.</b> For every game, compare the real score with what step 1 predicted. Whatever's left over is the surprise. For each pair of teammates, add up the surprises from the games they played together and divide by those games plus ${logic.CHEM_SHRINK}. The extra ${logic.CHEM_SHRINK} pulls small samples towards zero. A positive number means their sides kept doing better than expected when they were together.</p>
        <p class="small"><b>Step 3: rate a side.</b> A side's rating is its seven players' numbers from step 1 added up, plus the average chemistry of all the pairs within it. The result is in goals a game against an average side.</p>
        <p class="small"><b>Step 4: find the best seven.</b> Rate every possible seven from the regulars (${choose(c.regulars.length, 7).toLocaleString('en-GB')} of them) and keep the highest. That makes it the best seven by this measure exactly, not a guess or a shortcut.</p>
        <p class="small"><b>How sure can we be?</b> When this was tested by working the dream team out again with each game left out in turn, most of the seven came back nearly every time, so the top of the list is fairly settled. Chemistry is shakier: two players who are nearly always picked together look much the same as two good players. Treat partnerships as a fun hint rather than proof. All of it settles down as more games are played.</p>
      </details>
    </div>`;
}
window.pickChem = id => { chemPick = chemPick === id ? null : id; render(); };

function performancesScreen() {
  if (history === null) { ensureHistory(); return `<div class="card"><h2>Performances</h2><p class="hint">Loading…</p></div>`; }
  const { key, dir } = perfSort;
  const idx = getPerfIndex(perfYear, statsFormat);
  const entries = state.roster.map(p => ({ p, perf: idx.players[p.id]?.performance || {} }))
    .filter(e => e.perf.appearances > 0 || e.perf.games > 0 || e.perf.ratingGames > 0 || e.perf.motm > 0 || e.perf.og > 0);
  entries.sort((a, b) => {
    let cmp = key === 'name' ? a.p.name.localeCompare(b.p.name) : (a.perf[key] || 0) - (b.perf[key] || 0);
    cmp = dir === 'asc' ? cmp : -cmp;
    return cmp || (b.perf.g - a.perf.g) || a.p.name.localeCompare(b.p.name);
  });
  const rows = entries.map(({ p, perf }, i) => {
    const me = p.id === state.me?.id;
    const cells = PERF_COLS.map(c => `<td class="c-num${c.key === 'g' ? ' c-goals' : ''}${c.rating ? ' c-rating' : ''}">${perfCell(perf, c)}</td>`).join('');
    return `<tr class="${me ? 'me' : ''}">
      <td class="c-pos">${i + 1}</td>
      <td class="c-player"><span class="tp-name">${playerLink(p.id, esc(p.name))}</span>${me ? ' <span class="small">(you)</span>' : ''}</td>
      ${cells}
    </tr>`;
  }).join('');
  const arrow = k => key === k ? `<span class="sort-arrow">${dir === 'asc' ? '↑' : '↓'}</span>` : '';
  const th = (k, label, cls, attrs = '') => `<th class="${cls} sortable${key === k ? ' active' : ''}" ${attrs} onclick="sortPerf('${k}')">${label}${arrow(k)}</th>`;
  return `<div class="card">
    <h2>Performances</h2>
    <p class="hint">Games played (GP) plus individual match stats — goals, assists and more. Realistically it's mostly goals each week; the rest when someone's counting. Shows this year by default — it starts afresh each January — or pick an earlier year or <b>All time</b>. <b>Tap a heading to sort.</b> Swipe sideways for every column.</p>
    ${seasonSwitch()}
    ${formatSwitch(perfYear)}
    ${entries.length ? `<div class="table-scroll">
      <table class="stats-table">
        <thead><tr>
          <th class="c-pos">#</th>
          ${th('name', 'Player', 'c-player')}
          ${PERF_COLS.map(c => th(c.key, c.label, 'c-num' + (c.key === 'g' ? ' c-goals' : ''), `title="${c.title}"`)).join('')}
        </tr></thead>
        <tbody>${rows}</tbody>
      </table>
    </div>` : (perfYear !== 'all'
      ? `<p class="hint">No games in ${perfYear}${statsFormat !== 'all' ? ` (${statsFormat === '5' ? '5-a-side' : '7 & 8-a-side'})` : ''} yet — the stats start afresh each January. Tap an earlier year or <b>All time</b> above.</p>`
      : '<p class="hint">No performance stats recorded yet. The Statto can add them from the Statto page.</p>')}
  </div>`;
}

function rulesScreen() {
  const s = state.config.scoring;
  const tiers = s.dropoutTiers;
  const reward = s.playedReward;
  const cap = state.config.capacity;
  const late = reward * (s.lateSignupBonusGames || 0);
  const promptH = state.config.promptHours ?? 24;
  const lateFactor = state.config.lateLoyaltyFactor ?? 0.5;
  const promptBonus = s.promptBonus ?? 1;
  const reserveReward = reward + promptBonus; // a prompt reserve earns one more than a player
  const bias = state.config.eightASideBias ?? 1.25;
  const fiveBelow = Number(state.config.fiveASideBelow) || 13;
  const coldMax = reward + (s.weatherBonus || 0) + (s.coldSeasonBonus || 0);
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const coldMonths = (s.coldMonths || []).map(m => months[m]);
  const coldLabel = coldMonths.length ? `${coldMonths[0]}–${coldMonths[coldMonths.length - 1]}` : 'the winter';
  return `<div class="card">
    <h2>The system</h2>
    <p class="hint">Built from the group's suggestions — rewards regulars, kills the tap-race, and only penalises dropouts fairly.</p>
    <div class="section-title" style="margin-top:6px">1 · Consistent timing</div>
    <p class="small">The poll opens at a set time each week, so nobody misses out for being on the pitch or driving home. The squad is set at ${esc(state.config.squadLockTime || '10:00')} on ${esc(prevDay(state.config.gameDay))}: everyone hears whether they're in or which reserve they are, and registration closes if we've got enough (if not, it stays open for anyone who can fill a gap).</p>
    <div class="section-title">2 · Loyalty, not speed</div>
    <p class="small">When more than ${cap} sign up, the squad is the top ${cap} by loyalty score. Signing up first doesn't jump the queue — a regular who signs up late still ranks above a casual. Everyone else goes on the reserves, in loyalty order, and moves up automatically if someone drops out.</p>
    <div class="section-title">3 · Be prompt, or your loyalty counts less</div>
    <p class="small">Get your name in within <b>${promptH}h</b> of the poll opening and your <b>full</b> loyalty counts for a spot. Leave it later and only <b>${Math.round(lateFactor * 100)}%</b> of your loyalty counts — so a keen early sign-up can leapfrog a regular who's slow off the mark. And here's the kicker: if you sign up promptly but <b>miss out on a spot</b>, you earn <b>+${reserveReward}</b> — <b>one more than the players who actually played</b>${promptBonus ? '' : ' (currently off)'}. It softens the disappointment and means keen reserves climb <em>faster</em> than the regulars, so they break into the squad before long.</p>
    <div class="section-title">4 · Time-weighted dropout penalty</div>
    <p class="small">Pulling out early is free — pulling out last-minute costs you, because it's harder to find a replacement. As Tom put it: a day or two's notice is fine, last minute isn't.</p>
    <ul class="penalty-scale">
      ${tiers.map(t => `<li><span>${esc(t.label)}</span><span class="pts ${t.penalty === 0 ? 'free' : ''}">${t.penalty === 0 ? 'no penalty' : '-' + t.penalty}</span></li>`).join('')}
    </ul>
  </div>
  <div class="card">
    <h2>How loyalty is earned</h2>
    <p class="hint">Your loyalty score decides your priority when a game is oversubscribed. Here's exactly how it moves:</p>
    <ul class="penalty-scale">
      <li><span>Play a game (in the confirmed squad)</span><span class="pts free">+${reward}</span></li>
      ${s.weatherBonus ? `<li><span>…in adverse weather (cold or wet at kickoff)</span><span class="pts free">+${s.weatherBonus}</span></li>` : ''}
      ${s.coldSeasonBonus ? `<li><span>…during the cold season (${coldLabel})</span><span class="pts free">+${s.coldSeasonBonus}</span></li>` : ''}
      ${promptBonus ? `<li><span>Sign up promptly (within ${promptH}h) but miss out on a spot — one more than playing</span><span class="pts free">+${reserveReward}</span></li>` : ''}
      ${s.lateSignupBonusGames ? `<li><span>Step in to fill a gap (sign up within ${s.lateSignupHours ?? 24}h when the squad's short) &amp; play</span><span class="pts free">+${late}</span></li>` : ''}
      ${tiers.map(t => `<li><span>Withdraw — ${esc(t.label)}</span><span class="pts ${t.penalty === 0 ? 'free' : ''}">${t.penalty === 0 ? '0' : '-' + t.penalty}</span></li>`).join('')}
    </ul>
    <p class="small mt">Turning up week after week steadily builds your priority; late dropouts chip it away. Miss a week without signing up and there's no penalty — you just don't earn the +${reward}. The organiser can also nudge scores by hand (e.g. a one-off ringer).</p>
  </div>
  <div class="card">
    <h2>5, 7 or 8 a side?</h2>
    <p class="hint"><b>It's 7-a-side every week by default</b> — a squad of 14 — however many are in when the poll opens. The format only changes for two reasons: too few players at the squad deadline, or a strong vote for 8-a-side.</p>
    <ul class="penalty-scale">
      <li><span><b>Up to the squad deadline</b> (${esc(prevDay(state.config.gameDay))} ${esc(state.config.squadLockTime || '10:00')}) — 7-a-side, whatever the numbers</span><span class="pts free">7-a-side</span></li>
      <li><span><b>${fiveBelow} or more in</b> at the deadline — stays 7-a-side</span><span class="pts free">7-a-side</span></li>
      <li><span><b>Fewer than ${fiveBelow}</b> at the deadline — the top 10 by loyalty play, the rest go to the bench</span><span class="pts">5-a-side*</span></li>
      <li><span><b>16+ in</b> — 7-a-side <em>unless</em> the 8-camp's loyalty wins the vote below</span><span class="pts free">7 or 8</span></li>
    </ul>
    <p class="small">While we're under ${fiveBelow} before the deadline, the squad list shows a <b>dotted line under 10th place</b>: anyone below it is in the squad for now but would drop to the bench if it goes 5-a-side. Get your mates to sign up!</p>
    <p class="small">*5-a-side needs an <b>alternative (smaller) pitch</b> — the usual booking is for 7-a-side. If none is available we may have to change the date/time or, occasionally, call it off.</p>
    <div class="section-title">The 7-vs-8 vote</div>
    <p class="small">7-a-side is the starting position every week. Each player can register a preference for 7 or 8 (or none). We add up the <b>loyalty points</b> behind each camp — not the headcount, so the regulars' voices carry further. It only switches to 8-a-side when the 8-camp's loyalty beats the 7-camp's by more than <b>${bias}×</b>. That deliberately biases us toward 7: a slim majority won't do it — it takes an <em>overwhelming</em>, loyalty-weighted consensus to flip. (The ${bias}× weighting is set by the organiser and can be reviewed later.)</p>
    <div class="section-title">Worked example</div>
    <p class="small">Say <b>16</b> turn up and everyone votes. Nine prefer 7-a-side with <b>90</b> loyalty between them; seven prefer 8-a-side with <b>130</b> between them. The 8-camp has to clear 90 × ${bias} = <b>${round1(90 * bias)}</b>. They've got 130, which beats it — so it flips to <b>8-a-side</b>. But if the 8-camp had only <b>100</b> loyalty, that's under ${round1(90 * bias)}, so it would <b>stay 7-a-side</b> — even though they're the majority by headcount. The default holds unless the case for 8 is overwhelming.</p>
  </div>
  ${(s.weatherBonus || s.coldSeasonBonus) ? `<div class="card">
    <h2>Bad-weather bonus</h2>
    <p class="hint">Turning out when it's grim deserves credit — so the reward scales with the conditions.</p>
    ${s.weatherBonus ? `<p class="small"><b>Adverse weather (+${s.weatherBonus}).</b> If it's cold or wet at kickoff — rain, or feels-like around 4°C or below — everyone who plays gets a bonus. The forecast shows on This week; the actual weather is frozen onto each result in History.</p>` : ''}
    ${s.coldSeasonBonus ? `<p class="small"><b>Cold season (+${s.coldSeasonBonus}).</b> Games in the depths of the year (${coldLabel}) get a bonus regardless of the day's weather.</p>` : ''}
    <p class="small">They stack, so a cold, wet ${coldMonths.length ? coldMonths[Math.floor(coldMonths.length / 2)] : 'winter'} night is worth <b>+${coldMax}</b> — ${Math.round(coldMax / reward * 10) / 10}× a normal game.</p>
  </div>` : ''}
  ${s.lateSignupBonusGames ? `<div class="card">
    <h2>Stepping in late</h2>
    <p class="small">If the squad's short and you sign up in the last ${s.lateSignupHours ?? 24} hours to fill a gap — then actually play — you earn <b>+${late}</b> (worth ${s.lateSignupBonusGames} games). It rewards bailing the game out, not just signing up late: if there were already enough players who signed up in good time, there's no bonus, and it only ever covers the number of empty spots.</p>
  </div>` : ''}
  <div class="card">
    <h2>The table</h2>
    <p class="small">The league table is ranked by <b>loyalty points</b>. When players are level, the tie is broken by <b>lowest win %</b>, then <b>fewest goals</b>, then alphabetically — so it's not just the same faces on top. Games played, team goals, win % and recent form all come from the match history.</p>
  </div>`;
}

// Day before the game day, for the "squad is set on X" copy.
function prevDay(day) {
  const days = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  const i = days.indexOf(day);
  return i < 0 ? 'the day before' : days[(i + 6) % 7];
}

// ---- join -----------------------------------------------------------------
function installScreen() {
  const installed = isStandalone();
  const androidPrompt = installPromptEvent
    ? `<button type="button" class="btn-primary mt" onclick="installAppNow()">Install TNTF now</button>`
    : '';
  const installedNote = installed
    ? `<div class="install-status"><b>TNTF is already installed on this phone.</b> Open it from your Home Screen whenever you want to check the squad or update your availability.</div>`
    : '';
  return `<div class="card install-guide settings-help">
    <h2>Settings &amp; help</h2>
    <p class="hint">Useful app help and a quick way to invite a teammate.</p>
    <div class="btn-row"><button type="button" class="btn-ghost" onclick="shareTNTF()">Share TNTF</button></div>
    <div class="section-title">Install TNTF on your phone</div>
    <p class="hint">Adding TNTF to your Home Screen makes it open like an app, rather than as another browser tab. It also prepares iPhone users for push notifications.</p>
    ${installedNote}
    ${androidPrompt}
    <div class="install-steps">
      <section class="install-platform">
        <h3>Android</h3>
        <ol class="how-list">
          <li>Open TNTF in <b>Chrome</b>. If the link opened inside WhatsApp, Instagram or another app, tap its menu and choose <b>Open in Chrome</b>.</li>
          <li>Tap Chrome's <b>three dots</b> in the top-right corner.</li>
          <li>Tap <b>Add to Home screen</b> or <b>Install app</b>. If the button above appears, you can use that instead.</li>
          <li>Tap <b>Add</b> or <b>Install</b> to confirm.</li>
          <li>Return to your Home Screen and open the new <b>TNTF</b> icon. Sign in once, then use the icon in future.</li>
        </ol>
      </section>
      <section class="install-platform">
        <h3>iPhone</h3>
        <ol class="how-list">
          <li>Open TNTF in <b>Safari</b>. If the link opened inside WhatsApp or another app, use its share/menu option to open it in Safari first.</li>
          <li>Tap Safari's <b>Share</b> button, the square with an upward arrow.</li>
          <li>Scroll down and tap <b>Add to Home Screen</b>.</li>
          <li>Leave <b>Open as Web App</b> switched on, then tap <b>Add</b>.</li>
          <li>Open the new <b>TNTF</b> icon from your Home Screen. For push alerts, then visit <b>You → Settings</b> and tap <b>Turn on push notifications</b>.</li>
        </ol>
      </section>
    </div>
    <div class="install-tip"><b>Important:</b> installation does not automatically enable notifications. TNTF must also have its notification delivery service configured, and you must allow the permission prompt when the app asks. If you previously blocked alerts, use your phone's browser or notification settings to allow TNTF again.</div>
  </div>`;
}

function joinScreen() {
  if (state.me) {
    return `<div class="card">
      <h2>You're all set</h2>
      <p class="hint">You're registered as <b>${esc(state.me.name)}</b> — ${state.me.loyalty} loyalty, ${state.me.gamesPlayed} games. Head to This week to sign up for the next game.</p>
      <div class="btn-row">
        <button class="btn-primary" onclick="go('week')">Go to This week</button>
        <button class="btn-ghost" onclick="go('you')">Your profile</button>
      </div>
    </div>`;
  }
  return `<div class="card">
      <h2>Join the club</h2>
      <p class="hint">Tuesday Night Total Football — 7-a-side, every week. Register once, then sign up each week. When a game's oversubscribed the squad is picked by loyalty (turning up regularly), not who taps first.</p>
      ${identityPrompt()}
    </div>
    <div class="card">
      <h2>How it works</h2>
      <ol class="how-list">
        <li>Register with your name${auth?.enabled ? ' and email' : ''} — takes a second.</li>
        <li>When the poll's open, tap <b>I'm in</b> on This week.</li>
        <li>The squad is the top ${state.config.capacity} by loyalty, so there's no rush to be first.</li>
        <li>Play to earn loyalty; last-minute drop-outs cost you. See <button type="button" class="inline-link" onclick="go('rules')">Rules</button>.</li>
      </ol>
    </div>`;
}

// ---- history: results list + match detail ---------------------------------
// Sort key for a game (ISO date, newest first).
function gameDateKey(g) {
  return g.date || (g.completedAt || g.kickoffAt || '').slice(0, 10) || '';
}
// A played game's date as shown in History / match records, with the year.
function gameLabel(g) {
  return logic.gameDateLabel(g, state.config) || gameDateKey(g);
}

function historyScreen() {
  if (history === null) { ensureHistory(); }
  if (!history || !history.length) {
    return `<div class="card">
      <h2>Match history</h2>
      <p class="hint">${history === null ? 'Loading past results…' : 'No completed games logged yet — results appear here after each game is marked as played.'}</p>
    </div>`;
  }
  const games = [...history].sort((a, b) => gameDateKey(b).localeCompare(gameDateKey(a)));
  return `<div class="card">
    <h2>Match history</h2>
    <p class="hint">Every game we've logged — tap a result for the line-ups, the score and highlights.</p>
    <div class="hist-list">${games.map(historyRow).join('')}</div>
  </div>`;
}

function historyRow(g) {
  const b = g.scores?.bibs, n = g.scores?.nonbibs;
  const hasScore = Number.isFinite(b) && Number.isFinite(n);
  const res = !hasScore ? '' : b > n ? 'Bibs win' : n > b ? 'Non-bibs win' : 'Draw';
  const size = Math.max(g.teams?.bibs?.length || 0, g.teams?.nonbibs?.length || 0);
  const m = mediaCache[gameDateKey(g)];
  const stored = g.highlights;
  const hasVid = (m && (m.videos?.length || m.clips?.length)) || (stored && (stored.videos?.length || stored.clips?.length));
  return `<a class="hist-row" role="button" tabindex="0" onclick="viewGame('${g.id}')">
    <div class="hist-main">
      <div class="hist-date">${esc(gameLabel(g))}</div>
      <div class="hist-sub">${size ? `${size}-a-side` : ''}${hasVid ? ' · ▶ highlights' : ''}</div>
    </div>
    <div class="hist-score">${hasScore ? `${b}<span>–</span>${n}` : '<span class="tdash">—</span>'}</div>
    <div class="hist-res">${res}</div>
  </a>`;
}

// Read-only 5-star display for a rating (supports halves), with the number.
function starDisplay(value) {
  if (value == null) return '';
  let out = '<span class="stars">';
  for (let i = 1; i <= 5; i++) {
    const cls = value >= i ? 'full' : value >= i - 0.5 ? 'half' : '';
    out += `<span class="star ${cls}">★</span>`;
  }
  return out + `</span><span class="rating-num">${Math.round(value * 10) / 10}</span>`;
}
// Editable 5-star input. `group` namespaces the DOM ids; a hidden #<group>-val
// holds the value. `onpick` names a window fn called as onpick(group, n).
function starInput(group, value, onpick) {
  const v = Number(value) || 0;
  let stars = '';
  for (let i = 1; i <= 5; i++) stars += `<span class="star ${i <= v ? 'on' : ''}" role="button" tabindex="0" onclick="${onpick}('${group}',${i})">★</span>`;
  return `<span class="star-input" data-star-group="${group}">${stars}</span><input type="hidden" id="${group}-val" value="${v}" />`;
}

function gameDetailScreen() {
  if (history === null) { ensureHistory(); return `<div class="card"><p class="hint">Loading…</p></div>`; }
  const g = history.find(x => x.id === detailId);
  if (!g) {
    return `<div class="card">
      <button class="back-link" onclick="navBack()">← Back</button>
      <h2>Result not found</h2>
      <p class="hint">That game isn't in the history.</p>
    </div>`;
  }
  const b = g.scores?.bibs, n = g.scores?.nonbibs;
  const hasScore = Number.isFinite(b) && Number.isFinite(n);
  const res = !hasScore ? '' : b > n ? 'Bibs win' : n > b ? 'Non-bibs win' : 'Draw';
  const size = Math.max(g.teams?.bibs?.length || 0, g.teams?.nonbibs?.length || 0);

  const teamCol = (ids, label, cls) => `<div class="team-col">
      <div class="team-head ${cls}">${bibIcon(cls)}<span class="th-label">${label}</span>${hasScore ? ` <span class="tscore">${cls === 'bibs' ? b : n}</span>` : ''}</div>
      ${(ids || []).map((id, i) => {
        const p = state.playersById[id];
        const me = id === state.me?.id;
        const motm = logic.isMotm(g, id);
        const rating = logic.effectiveRating(g, id);
        return `<div class="lu-row${me ? ' me' : ''}${motm ? ' motm' : ''}">
          <span class="lu-num">${i + 1}</span>
          <div class="lu-body">
            <span class="lu-name">${p ? playerLink(id, esc(p.name)) : '—'}${me ? ' <span class="you">you</span>' : ''}${motm ? ' <span class="motm-badge" title="Man of the match">MOTM</span>' : ''}</span>
            ${rating != null ? `<span class="lu-rating">${starDisplay(rating)}</span>` : ''}
          </div>
        </div>`;
      }).join('') || '<div class="empty">No line-up recorded.</div>'}
    </div>`;

  const scoreline = hasScore
    ? `<div class="scoreline"><span class="sl-side">Bibs</span><span class="sl-num">${b}</span><span class="sl-dash">–</span><span class="sl-num">${n}</span><span class="sl-side">Non-bibs</span></div>
       <p class="hint center" style="margin-top:6px">${res}${size ? ` · ${size}-a-side` : ''}</p>`
    : `<p class="hint center">Score not recorded${size ? ` · ${size}-a-side` : ''}.</p>`;

  // Prefer the weather frozen at completion; otherwise fetch it on demand.
  if (g.weather) weatherCache['h-' + g.id] = g.weather;
  else ensureWeather('h-' + g.id, gameISO(g));
  const bonusNote = g.weatherBonus > 0
    ? `<p class="hint center wx-bonus">${ICON('icon-achievement', 'inline-ico')}Tough conditions — everyone who played earned +${g.weatherBonus} bonus loyalty.</p>` : '';

  // "Name ×N" per scorer, abbreviated (S. Rodaina) and kept whole so the line
  // wraps between scorers, never mid-name.
  const scorerChip = (id, v) => `<span class="scorer">${playerLink(id, esc(shortName(id, 'initial', state.playersById[id]?.name || '—')))}${v > 1 ? ` <span class="mult">×${v}</span>` : ''}</span>`;
  const scorers = logic.gameScorers(g).map(([id, v]) => scorerChip(id, v)).join(', ');
  const scorersLine = scorers ? `<p class="hint center scorers-line" style="margin-top:4px">${ICON('icon-goal', 'inline-ico')} ${scorers}</p>` : '';
  const ogs = g.ownGoals && Object.keys(g.ownGoals).length
    ? Object.entries(g.ownGoals).filter(([, v]) => Number(v) > 0)
        .map(([id, v]) => scorerChip(id, v)).join(', ')
    : '';
  const ogLine = ogs ? `<p class="hint center og-line" style="margin-top:2px">${ICON('icon-own-goal', 'inline-ico')} Own goal: ${ogs}</p>` : '';

  // Self-rating: shown when the signed-in player was in this game's line-up.
  const played = state.me && logic.gamePlayers(g).includes(state.me.id);
  const myRating = state.me && g.selfRatings ? Number(g.selfRatings[state.me.id]) || 0 : 0;
  const selfCard = played ? `<div class="card rate-self">
      <h2>Rate your game</h2>
      <p class="hint">How did you play? Tap a star — tap it again to clear. Saved instantly; edit any time.${g.stattoRatings && g.stattoRatings[state.me.id] ? ' The Statto has also rated you — your match rating is the average of the two.' : ''}</p>
      <div class="self-stars">${starInput('self-' + g.id, myRating, 'rateSelf')}</div>
    </div>` : '';

  return `<div class="card">
      <button class="back-link" onclick="navBack()">← Back</button>
      <h2>${esc(gameLabel(g))}</h2>
      ${scoreline}
      ${scorersLine}
      ${ogLine}
      <div class="wx-center">${weatherLine('h-' + g.id)}</div>
      ${bonusNote}
      <div class="teams-grid detail mt">${teamCol(g.teams?.bibs, 'Bibs', 'bibs')}${teamCol(g.teams?.nonbibs, 'Non-bibs', 'nonbibs')}</div>
    </div>
    ${selfCard}
    ${mediaCard(g)}`;
}

// Highlights card for a game. Two sources, merged: links entered in the app
// (stored on the game record as g.highlights, added by Statto/Organiser) and a
// content/games/<date>.md file if one's been committed.
function mediaCard(g) {
  const key = gameDateKey(g);
  const file = mediaCache[key];
  if (file === undefined) { loadGameMedia(key); return `<div class="card"><h2>Highlights</h2><p class="hint">Loading…</p></div>`; }
  const m = mergeMedia(g.highlights, file);
  if (!m.videos.length && !m.clips.length && !m.note) {
    return `<div class="card"><h2>Highlights</h2><p class="hint">No highlights uploaded for this game yet.</p></div>`;
  }
  let out = '';
  if (m.videos.length) {
    out += m.videos.map((url, i) => ytEmbed(url, m.videos.length > 1 ? `Highlights · part ${i + 1}` : 'Highlights')).join('');
  }
  if (m.clips.length) {
    out += `<div class="section-title">Clips</div>` + m.clips.map(c => ytEmbed(c.url, c.label || 'Clip')).join('');
  }
  const note = m.note ? `<div class="md-note">${mdBlock(m.note)}</div>` : '';
  return `<div class="card"><h2>Highlights</h2>${note}${out || '<p class="hint">No video links yet.</p>'}</div>`;
}
// Combine app-entered highlights with any committed file; drop duplicate videos.
function mergeMedia(stored, file) {
  const s = stored || {}, f = file || {};
  const videos = []; const seen = new Set();
  for (const url of [...(s.videos || []), ...(f.videos || [])]) {
    const id = ytId(url) || url;
    if (seen.has(id)) continue; seen.add(id); videos.push(url);
  }
  return { videos, clips: [...(s.clips || []), ...(f.clips || [])], note: s.note || f.note || '' };
}

// ---- weather (Open-Meteo) --------------------------------------------------
// The kickoff datetime for a game: live games carry kickoffAt; historic ones
// only have a date, so pair it with the configured kickoff time.
function gameISO(g) {
  if (g.kickoffAt) return g.kickoffAt;
  const day = g.date || gameDateKey(g);
  return day ? `${day}T${(state.config.kickoff || '20:00')}:00` : null;
}
// Lazily fetch the weather for one game and cache it; re-renders when it lands.
function ensureWeather(key, iso) {
  const { lat, lon } = state.config;
  if (lat == null || lon == null || !iso) return;
  if (key in weatherCache || weatherPending[key]) return;
  weatherPending[key] = true;
  fetchWeather(lat, lon, iso).then(w => { weatherCache[key] = w || null; })
    .catch(() => { weatherCache[key] = null; })
    .finally(() => { weatherPending[key] = false; render(); });
}
// This week's forecast block: shows the kickoff-time forecast once it loads,
// or a brief "checking" hint while it fetches. Empty if no pitch coords.
function weatherBlock(g) {
  const { lat, lon } = state.config;
  if (lat == null || lon == null) return '';
  const key = 'g-' + g.id;
  ensureWeather(key, gameISO(g));
  const line = weatherLine(key, 'Forecast');
  if (line) return line;
  return (weatherPending[key] || weatherCache[key] === undefined) ? `<div class="wx">Checking the forecast…</div>` : '';
}

// One-line weather summary chip. Empty until coords are set and data arrives.
function weatherLine(key, prefix) {
  const w = weatherCache[key];
  if (!w) return '';
  const t = w.tempC != null ? `${Math.round(w.tempC)}°C` : '';
  const flags = weatherFlags(w);
  const bits = [w.label, t].filter(Boolean);
  if (w.rainProb != null && w.rainProb >= 20) bits.push(`${w.rainProb}% rain`);
  else if (w.precipMm != null && w.precipMm >= 0.2) bits.push(`${w.precipMm.toFixed(1)}mm`);
  if (w.windKph != null && w.windKph >= 30) bits.push(`${Math.round(w.windKph)} km/h wind`);
  const tag = flags.rough ? ` <span class="wx-tag">${flags.cold && flags.wet ? 'cold & wet' : flags.cold ? 'cold' : 'wet'}</span>` : '';
  const lead = prefix ? `<span class="wx-lead">${esc(prefix)}</span> ` : '';
  const ico = w.icon ? `<img class="wx-ico" src="./assets/${w.icon}.svg" alt="" aria-hidden="true" />` : '';
  return `<div class="wx">${lead}${ico}${bits.join(' · ')}${tag}</div>`;
}

// Pull the 11-char YouTube id out of the common URL shapes.
function ytId(url) {
  const m = String(url).match(/(?:youtu\.be\/|[?&]v=|\/embed\/|\/shorts\/|\/live\/)([\w-]{11})/);
  return m ? m[1] : null;
}
function ytEmbed(url, label) {
  const id = ytId(url);
  if (!id) return '';
  return `<figure class="video">
    <div class="video-frame"><iframe src="https://www.youtube-nocookie.com/embed/${id}" title="${esc(label || 'Highlights')}" loading="lazy" frameborder="0" allow="accelerometer; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share" allowfullscreen></iframe></div>
    ${label ? `<figcaption>${esc(label)}</figcaption>` : ''}
  </figure>`;
}

// Lazily fetch + parse one game's media file. No build step and no manifest —
// drop a content/games/<date>.md file, push, and it renders. One request per
// result the moment it's opened; a 404 just means "no highlights yet".
async function loadGameMedia(key) {
  if (!key || key in mediaCache || mediaPending[key]) return;
  mediaPending[key] = true;
  try {
    const r = await fetch(`./content/games/${key}.md`, { cache: 'no-cache' });
    mediaCache[key] = r.ok ? parseGameMedia(await r.text()) : null;
  } catch { mediaCache[key] = null; }
  delete mediaPending[key];
  if (tab === 'game' || tab === 'history' || tab === 'week') render();
}
// Parse a single game's media file: video:/clip:/note: lines, everything else
// treated as note (markdown). Lines starting with # or <!-- are ignored.
function parseGameMedia(text) {
  const out = { videos: [], clips: [], note: '' };
  for (const raw of text.split('\n')) {
    const t = raw.trim();
    if (/^(#|<!--)/.test(t)) continue;
    if (!t) { if (out.note) out.note += '\n'; continue; }
    let mm;
    if ((mm = t.match(/^video:\s*(\S+)/i))) out.videos.push(mm[1]);
    else if ((mm = t.match(/^clip:\s*(.+)/i))) { const parts = mm[1].split('|'); out.clips.push({ url: parts[0].trim(), label: parts.slice(1).join('|').trim() }); }
    else if ((mm = t.match(/^note:\s*(.*)/i))) out.note += (out.note ? '\n' : '') + mm[1];
    else out.note += (out.note ? '\n' : '') + t;
  }
  return out;
}
// Tiny, safe markdown → HTML for match notes (links, bold, italic, paragraphs).
function mdInline(s) {
  return esc(s)
    .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>')
    .replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>')
    .replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<i>$2</i>');
}
function mdBlock(text) {
  return String(text).trim().split(/\n{2,}/).filter(Boolean)
    .map(p => `<p>${mdInline(p.trim()).replace(/\n/g, '<br>')}</p>`).join('');
}

// ---- player stat cards (shared by You + any player's public profile) -------
// Record: games, attendance, loyalty, dropouts + their game history.
function recordStatsCard(p, isMe) {
  const who = isMe ? 'Your record' : `${esc(p.name)}’s record`;
  const idx = getStatsIndex();
  const stats = idx ? idx.players[p.id]?.attendance : null;
  if (!stats) return `<div class="card"><h2>${who}</h2><p class="hint">Loading history…</p></div>`;
  return `<div class="card">
    <h2>${who}</h2>
    <div class="statgrid">
      <div class="stat"><div class="statnum">${stats.played}</div><div class="statlbl">games played</div></div>
      <div class="stat"><div class="statnum">${stats.attendancePct}%</div><div class="statlbl">attendance</div></div>
      <div class="stat"><div class="statnum">${p.loyalty}</div><div class="statlbl">loyalty</div></div>
      <div class="stat"><div class="statnum">${stats.dropouts}</div><div class="statlbl">dropouts</div></div>
    </div>
    ${stats.history.length ? `<div class="section-title">History</div><p class="hint" style="margin:-2px 0 2px">Tap a game for the line-ups, score and highlights.</p>${stats.history.map(h =>
      `<a class="histrow" role="button" tabindex="0" onclick="viewGame('${h.gameId}')"><span>${esc(gameLabel(h) || 'Game')}</span><span class="hr-right"><span class="pill ${h.played ? 'in' : h.withdrew ? 'out' : 'wait'}">${h.played ? 'played' : h.withdrew ? 'dropped out' : 'reserve'}</span><span class="hr-chev">›</span></span></a>`).join('')}`
      : `<p class="hint">No completed games yet${isMe ? ' — your history builds up from here' : ''}.</p>`}
  </div>`;
}
// Form & win/loss record from historic results.
function formRecordCard(p) {
  const idx = getStatsIndex();
  const an = idx ? idx.players[p.id]?.analytics : null;
  if (!an || !an.played) return '';
  const perf = idx.players[p.id]?.performance || null;
  const cs = an.currentStreak;
  const streakText = cs && cs.type
    ? (cs.type === 'W' ? `${cs.count}-game winning streak` : cs.type === 'L' ? `${cs.count}-game losing run` : `${cs.count} draws in a row`)
    : '—';
  return `<div class="card">
    <h2>Form &amp; record</h2>
    <p class="hint">From ${an.played} games with a recorded result. ${an.wins}W · ${an.draws}D · ${an.losses}L.</p>
    <div class="statgrid">
      <div class="stat"><div class="statnum">${perf ? perf.g : 0}</div><div class="statlbl">goals</div></div>
      <div class="stat"><div class="statnum">${perf ? perf.a : 0}</div><div class="statlbl">assists</div></div>
      <div class="stat"><div class="statnum">${an.winPct}%</div><div class="statlbl">win rate</div></div>
      <div class="stat"><div class="statnum">${an.gd > 0 ? '+' : ''}${an.gd}</div><div class="statlbl">goal diff (${an.gf}-${an.ga})</div></div>
      <div class="stat"><div class="statnum">${an.longestWin}</div><div class="statlbl">best win streak</div></div>
      <div class="stat"><div class="statnum">${an.longestUnbeaten}</div><div class="statlbl">longest unbeaten</div></div>
    </div>
    <div class="section-title">Current run</div>
    <p style="margin:0 0 10px;font-weight:700">${streakText}</p>
    <div class="section-title">Form (recent first)</div>
    ${formGuide(an.form)}
  </div>`;
}
// Players log their own goals and assists for games they played, so the
// organiser and the Statto don't have to chase everyone. Entries feed the
// player's stats and fill in the match score when the organiser hasn't set one.
// Where the Statto/organiser has recorded the player's line, that's shown
// instead (theirs wins).
const SELF_STAT_RECENT = 6;
function selfStatsCard(me) {
  if (!history) return '';
  const games = logic.selfStatGames(history, me.id);
  if (!games.length) return '';
  const shown = selfShowAll ? games : games.slice(0, SELF_STAT_RECENT);
  const rows = shown.map(g => {
    const side = (g.teams.bibs || []).includes(me.id) ? 'Bibs' : 'Non-bibs';
    const sc = g.scores && Number.isFinite(Number(g.scores.bibs))
      ? `Bibs ${g.scores.bibs}–${g.scores.nonbibs} Non-bibs${g.scoresAuto ? ' <span class="ss-auto">from players\' goals</span>' : ''}`
      : 'No score yet';
    const head = `<div class="ss-game"><button type="button" class="ss-title" onclick="viewGame('${g.id}')" aria-label="Open the match record for ${esc(gameLabel(g))}">${esc(gameLabel(g))} <span aria-hidden="true">›</span></button><span class="small">${sc} · you were ${side}</span></div>`;
    const line = logic.playerLine(g, me.id);
    if (line.source === 'official') {
      return `<div class="ss-row">${head}<div class="ss-official">${line.g} goal${line.g === 1 ? '' : 's'} · ${line.a} assist${line.a === 1 ? '' : 's'}<span class="small">recorded by the Statto</span></div></div>`;
    }
    const saved = (g.selfStats && g.selfStats[me.id]) || null;
    const d = selfDraft[g.id] || { g: saved ? saved.g : 0, a: saved ? saved.a : 0 };
    const dirty = !!selfDraft[g.id] && (!saved || d.g !== saved.g || d.a !== saved.a);
    const step = (k, label) => `<div class="ss-step" role="group" aria-label="${label}">
        <span class="ss-lbl">${label}</span>
        <button type="button" class="icon-btn" aria-label="One fewer ${label.toLowerCase()}" onclick="stepSelfStat('${g.id}','${k}',-1)" ${d[k] <= 0 ? 'disabled' : ''}>－</button>
        <span class="ss-num" aria-live="polite">${d[k]}</span>
        <button type="button" class="icon-btn" aria-label="One more ${label.toLowerCase()}" onclick="stepSelfStat('${g.id}','${k}',1)" ${d[k] >= logic.SELF_STAT_MAX ? 'disabled' : ''}>＋</button>
      </div>`;
    const status = dirty
      ? `<button type="button" class="btn-primary pay-btn" onclick="saveSelfStat('${g.id}')">Save</button>`
      : saved ? `<span class="ss-saved">${ICON('icon-confirmed', 'inline-ico')}Saved</span>` : '';
    return `<div class="ss-row">${head}<div class="ss-steppers">${step('g', 'Goals')}${step('a', 'Assists')}${status}</div></div>`;
  }).join('');
  const more = games.length > SELF_STAT_RECENT
    ? `<button type="button" class="inline-link mt" onclick="toggleSelfShowAll()">${selfShowAll ? 'Show fewer' : `Show all ${games.length} games`}</button>` : '';
  return `<div class="card">
    <h2>${ICON('icon-goal', 'head-ico')}Your goals &amp; assists</h2>
    <p class="hint">Log what you scored and set up in games you played. It goes into your stats, and adds up to the match score unless the organiser has entered one. If the Statto has recorded a game, their numbers count.</p>
    <div class="ss-list">${rows}</div>${more}
  </div>`;
}

// Individual performance (goals, assists, MOTM, avg rating).
function performanceStatsCard(p, isMe) {
  const idx = getStatsIndex();
  const perf = idx ? idx.players[p.id]?.performance : null;
  if (!perf || !(perf.games || perf.ratingGames || perf.motm)) return '';
  return `<div class="card">
    <h2>Performance</h2>
    <p class="hint">${isMe ? 'Your' : 'Their'} individual record from the games we've logged — goals, assists, ratings and man-of-the-match awards. Kept off the league table.</p>
    <div class="statgrid">
      <div class="stat"><div class="statnum">${perf.g}</div><div class="statlbl">goals</div></div>
      <div class="stat"><div class="statnum">${perf.a}</div><div class="statlbl">assists</div></div>
      <div class="stat"><div class="statnum">${perf.motm}</div><div class="statlbl">MOTM</div></div>
      <div class="stat"><div class="statnum">${perf.ratingGames ? perf.rating.toFixed(1) + '★' : '—'}</div><div class="statlbl">avg rating</div></div>
    </div>
    <p class="small mt">See the <button type="button" class="inline-link" onclick="go('performances')">Performances</button> page for everyone's numbers.</p>
  </div>`;
}

// ---- any player's public profile ------------------------------------------
function playerProfileScreen() {
  const p = profileId ? state.playersById[profileId] : null;
  if (!p) return `<div class="card"><button class="back-link" onclick="navBack()">← Back</button><h2>Player not found</h2><p class="hint">That player isn't on the roster.</p></div>`;
  if (history === null) ensureHistory();
  const isMe = !!state.me && p.id === state.me.id;
  return `<button class="back-link screen-back" onclick="navBack()">← Back</button>
    <div class="card hero-you">
      <div class="profile-hero-row">${avatarMarkup(p, { big: true })}<div class="profile-hero-copy"><div class="you-name">${esc(p.name)}${isMe ? ' <span class="small">(you)</span>' : ''}</div><p class="small">${p.loyalty} loyalty · ${p.gamesPlayed} games</p></div><img class="you-crest" src="./assets/crest-primary.svg" alt="Tuesday Night Total Football crest" /></div>
    </div>${formRecordCard(p)}${formOverTimeCard(p)}${playsWithCard(p, isMe)}${upAgainstCard(p, isMe)}${performanceStatsCard(p, isMe)}${recordStatsCard(p, isMe)}`;
}

// Once someone has set up their profile (saved it, or uploaded their own photo)
// the editor gets out of the way: just a small pencil on their picture opens it.
function profileSetUp(me) { return !!(me && (me.profileUpdatedAt || me.photoData)); }
function profileEditButton(me) {
  if (!profileSetUp(me) || profileEditing) return '';
  return `<button type="button" class="avatar-edit" onclick="openProfileEditor()" aria-label="Edit your name and picture" title="Edit profile">${ICON('icon-edit')}</button>`;
}
window.openProfileEditor = () => { profileEditing = true; render(); document.querySelector('.profile-editor')?.scrollIntoView({ behavior: 'smooth', block: 'start' }); };
window.closeProfileEditor = () => { profileEditing = false; profilePhotoDraft = undefined; render(); };

function profileEditorCard(me) {
  if (profileSetUp(me) && !profileEditing) return '';
  const preview = profilePhotoDraft === undefined ? me : { ...me, photoData: profilePhotoDraft || null, photoHidden: profilePhotoDraft === null };
  const hasVisiblePhoto = profilePhotoDraft !== undefined ? profilePhotoDraft !== null : !me.photoHidden && !!(me.photoData || me.photoURL);
  return `<div class="card profile-editor">
    <h2>Your profile</h2>
    <p class="hint">Choose the name and picture shown beside your player record. Photos are resized on this device before they are saved.</p>
    <div class="profile-edit-preview">${avatarMarkup(preview, { big: true })}</div>
    <form onsubmit="saveOwnProfile(); return false;">
      <label class="field" for="profileName">Display name</label>
      <input id="profileName" value="${esc(me.name)}" autocomplete="name" maxlength="40" required />
      <label class="field" for="profilePhoto">Profile picture</label>
      <input id="profilePhoto" type="file" accept="image/jpeg,image/png,image/webp" onchange="profilePhotoSelected(event)" />
      <p class="small">Choose a square or portrait photo. TNTF makes a small 320 px copy, so the original remains on your phone.</p>
      ${hasVisiblePhoto ? '<button type="button" class="btn-ghost mt" onclick="clearOwnProfilePhoto()">Use the crest instead</button>' : ''}
      <button type="submit" class="btn-primary mt">Save profile</button>
      ${profileEditing ? '<button type="button" class="btn-ghost mt" onclick="closeProfileEditor()">Cancel</button>' : ''}
    </form>
  </div>`;
}

// ---- you: your profile + notifications + account --------------------------
function youScreen() {
  if (!state.me) {
    return `<div class="card">${identityPrompt()}</div>`;
  }
  const me = state.me;

  // Notifications card
  let notif = '';
  if (auth?.enabled) {
    const emailLine = me.email
      ? `<div class="notif-row"><span>${ICON('icon-email', 'notif-ico')}Email alerts</span><span class="pill in">on</span></div><p class="small">Sent to ${esc(me.email)} when your spot changes.</p>`
      : `<p class="small">Your account has no email, so email alerts are off.</p>`;
    let pushLine;
    if (!pushConfigured()) pushLine = `<p class="small">Push notifications aren't set up yet (organiser: add a messaging key — see README).</p>`;
    else if (localStorage.getItem('tntf.pushOn')) pushLine = `<div class="notif-row"><span>${ICON('icon-bell', 'notif-ico')}Push notifications</span><span class="pill in">on</span></div>`;
    else if (isIOS() && !isStandalone()) pushLine = `<div class="ios-hint"><b>To get push on iPhone:</b> tap the Share icon in Safari → <b>Add to Home Screen</b>, then open TNTF from your home screen and turn on push here.</div>`;
    else pushLine = `<button class="btn-primary" onclick="enablePushNow()">${ICON('icon-bell', 'button-ico')}Turn on push notifications</button>`;
    notif = `<div class="card"><h2>Notifications</h2>${emailLine}${pushLine}</div>`;
  } else {
    notif = `<div class="card"><h2>Notifications</h2><p class="hint">Email & push alerts activate once the organiser connects Firebase (see README). For now this device shows in-app alerts when your status changes.</p></div>`;
  }

  const unmerged = me.account && me.gamesPlayed === 0
    ? `<p class="small mt">New account — the organiser will link this to your match history so your games and loyalty show up here.</p>` : '';
  const account = auth?.enabled
    ? `<div class="card"><h2>Account</h2><p class="hint">Signed in${user?.email ? ` as ${esc(user.email)}` : ''} · you're <b>${esc(me.name)}</b>.</p>${unmerged}</div>`
    : `<div class="card"><h2>You</h2><p class="hint">Playing as ${esc(me.name)} on this device.</p></div>`;
  const finalAccountAction = auth?.enabled
    ? `<div class="card account-final-action"><button class="btn-ghost" onclick="signOutUser()">Sign out</button></div>`
    : `<div class="card account-final-action"><button class="btn-ghost" onclick="forgetMe()">Not you? Switch name</button></div>`;

  return `<div class="card hero-you">
      <div class="profile-hero-row"><div class="hero-avatar-wrap">${avatarMarkup(me, { big: true })}${profileEditButton(me)}</div><div class="profile-hero-copy"><div class="you-name">${esc(me.name)}</div><p class="small">${me.loyalty} loyalty · ${me.gamesPlayed} games</p></div><img class="you-crest" src="./assets/crest-primary.svg" alt="Tuesday Night Total Football crest" /></div>
    </div>${profileEditorCard(me)}${youSubnav()}${youSection(me, { notif, account, finalAccountAction })}`;
}

// Guardian-style form guide: coloured W/D/L chips, newest first.
function formGuide(form) {
  if (!form || !form.length) return '<p class="small">No games yet.</p>';
  return `<div class="form-guide">${form.map(o => `<span class="fchip ${o.toLowerCase()}">${o}</span>`).join('')}</div>`;
}

// ---- tiny dependency-free charts (inline SVG / CSS bars, theme-aware) -------
// A responsive line over time. `points` is chronological [{ y, outcome? }];
// colours come from CSS classes bound to theme vars. Uniform scaling keeps the
// stroke crisp and the marks round; a dashed zero line shows when the range
// straddles zero (e.g. goal difference).
function svgLine(points, { marks = false } = {}) {
  const pts = (points || []).filter(p => Number.isFinite(p.y));
  if (pts.length < 2) return '<p class="small">Not enough games yet for a trend.</p>';
  const W = 300, H = 80, pad = 8;
  const ys = pts.map(p => p.y);
  let min = Math.min(...ys), max = Math.max(...ys);
  if (min === max) { min -= 1; max += 1; }
  const x = i => pad + (W - 2 * pad) * i / (pts.length - 1);
  const y = v => pad + (H - 2 * pad) * (1 - (v - min) / (max - min));
  const d = pts.map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)} ${y(p.y).toFixed(1)}`).join(' ');
  const zero = (min < 0 && max > 0) ? `<line class="chart-zero" x1="${pad}" y1="${y(0).toFixed(1)}" x2="${W - pad}" y2="${y(0).toFixed(1)}"/>` : '';
  const dots = marks ? pts.map((p, i) => p.outcome ? `<circle class="mk ${p.outcome.toLowerCase()}" cx="${x(i).toFixed(1)}" cy="${y(p.y).toFixed(1)}" r="2.4"/>` : '').join('') : '';
  return `<svg class="chart-line" viewBox="0 0 ${W} ${H}" preserveAspectRatio="xMidYMid meet" role="img" aria-hidden="true">${zero}<path class="cl-path" d="${d}"/>${dots}</svg>`;
}

// Horizontal bars for teammate/opponent lists. rows: [{ label(html), value, sub(html) }].
function statBars(rows) {
  if (!rows || !rows.length) return '<p class="small">Nothing to show yet.</p>';
  const max = Math.max(...rows.map(r => r.value), 1);
  return `<div class="sbars">${rows.map(r => `
    <div class="sbar">
      <div class="sbar-top"><span class="sbar-label">${r.label}</span><span class="sbar-sub">${r.sub}</span></div>
      <div class="sbar-track"><div class="sbar-fill" style="width:${Math.max(4, Math.round(r.value / max * 100))}%"></div></div>
    </div>`).join('')}</div>`;
}

// Form over time — a line chart with a metric toggle. Metrics are derived from
// the memoized per-game series (see logic.buildStatsIndex).
function formOverTimeCard(p) {
  const idx = getStatsIndex();
  const series = idx ? (idx.players[p.id]?.series || []) : [];
  if (series.length < 2) return '';
  const metrics = [
    ['points', 'Points', 'Match points as they add up (win 3 · draw 1 · loss 0).', series.map(x => ({ y: x.cumPts, outcome: x.outcome })), true],
    ['winpct', 'Win %', 'Win rate over the last five games.', series.map(x => ({ y: x.rollWin, outcome: x.outcome })), true],
    ['gd', 'Goal diff', 'Running goal difference in games played.', series.map(x => ({ y: x.cumGD, outcome: x.outcome })), true]
  ];
  if (series.some(s => s.pg > 0)) { let c = 0; metrics.push(['goals', 'Goals', 'Goals as they add up.', series.map(x => ({ y: (c += x.pg) })), false]); }
  if (series.some(s => s.rating != null)) metrics.push(['rating', 'Rating', 'Match rating, game by game.', series.filter(x => x.rating != null).map(x => ({ y: x.rating })), false]);
  const sel = metrics.find(m => m[0] === formMetric) || metrics[0];
  const toggle = metrics.map(m => `<button class="metric-btn${m[0] === sel[0] ? ' on' : ''}" onclick="setFormMetric('${m[0]}')">${m[1]}</button>`).join('');
  return `<div class="card">
    <h2>Form over time</h2>
    <p class="hint">${series.length} games with a result — oldest to newest. ${sel[2]}</p>
    <div class="metric-row">${toggle}</div>
    ${svgLine(sel[3], { marks: sel[4] })}
  </div>`;
}

// Who a player lines up with most (same side), and their win rate together.
function playsWithCard(p, isMe) {
  const idx = getStatsIndex();
  const tm = idx ? (idx.players[p.id]?.teammates || []) : [];
  if (!tm.length) return '';
  const nameOf = id => state.playersById[id]?.name || 'Player';
  const rows = tm.slice(0, 5).map(t => ({
    label: playerLink(t.id, esc(nameOf(t.id))),
    value: t.games,
    sub: `${t.games} together · ${t.winPct}% won`
  }));
  const eligible = tm.filter(t => t.games >= 3);
  let extra = '';
  if (eligible.length >= 2) {
    const best = eligible.reduce((a, b) => (b.winPct > a.winPct ? b : a));
    const worst = eligible.reduce((a, b) => (b.winPct < a.winPct ? b : a));
    if (best.id !== worst.id) extra = `<p class="small mt insight-line">${ICON('icon-together', 'insight-ico')}Best together: <b>${esc(nameOf(best.id))}</b> (${best.winPct}% in ${best.games}) <span class="insight-sep">·</span> ${ICON('icon-challenge', 'insight-ico')}Toughest: <b>${esc(nameOf(worst.id))}</b> (${worst.winPct}% in ${worst.games})</p>`;
  }
  return `<div class="card">
    <h2>${isMe ? 'You play with' : 'Plays with'} most</h2>
    <p class="hint">Teammates ${isMe ? "you've" : "they've"} shared a side with most, and the win rate together.</p>
    ${statBars(rows)}${extra}
  </div>`;
}

// Who a player faces most (other side), and their win rate against them.
function upAgainstCard(p, isMe) {
  const idx = getStatsIndex();
  const op = idx ? (idx.players[p.id]?.opponents || []) : [];
  if (!op.length) return '';
  const nameOf = id => state.playersById[id]?.name || 'Player';
  const rows = op.slice(0, 5).map(o => ({
    label: playerLink(o.id, esc(nameOf(o.id))),
    value: o.games,
    sub: `${o.games} faced · ${o.winPct}% won`
  }));
  return `<div class="card">
    <h2>Up against most</h2>
    <p class="hint">Opponents ${isMe ? "you've" : "they've"} faced most, and ${isMe ? 'your' : 'their'} win rate against them.</p>
    ${statBars(rows)}
  </div>`;
}

// ---- organiser: link new sign-ins to historic records ----------------------
function accountsCard() {
  const pending = state.roster.filter(p => p.account);
  const targets = state.roster.filter(p => !p.account)
    .sort((a, b) => a.name.localeCompare(b.name));
  const targetOpts = targets.map(p => `<option value="${p.id}">${esc(p.name)} · ${p.gamesPlayed} games</option>`).join('');
  const rows = pending.map(p => `<div class="acct-row">
      <div class="acct-info">
        <div class="name">${esc(p.name)}</div>
        <div class="meta">${p.email ? esc(p.email) : 'signed in'} · new sign-in</div>
      </div>
      <select id="acct-${p.id}"><option value="">— this person is —</option>${targetOpts}</select>
      <div class="btn-row">
        <button class="btn-primary" onclick="linkAccount('${p.id}')">Link to history</button>
        <button class="btn-ghost" onclick="keepAsNew('${p.id}')">New player</button>
      </div>
    </div>`).join('');
  return `<div class="card">
    <h2>Sign-ins to link ${pending.length ? `<span class="link-tag no">${pending.length}</span>` : ''}</h2>
    <p class="hint">When someone signs in with Google they appear here as a new account. Pick who they are on the roster to merge their sign-in into that record — their history and loyalty stay put, and that record becomes their account. Or mark them a brand-new player.</p>
    ${rows || '<div class="empty">No new sign-ins waiting.</div>'}
  </div>`;
}

// ---- organiser: abilities for fair teams --------------------------------------
// Each player's strength blends what the results say (Dream team model) with
// the organiser's ratings — results count for more the more games someone has.
// Guests have no record and no ratings, so they count as average.
let goalRatesCache = null, goalRatesFor = null;
function lineupStrengths(ids) {
  const c = history ? getChemistry() : null;
  const players = { ...state.playersById, ...Object.fromEntries(Object.entries(lineupGuests || {}).map(([id, name]) => [id, { id, name, guest: true, attrs: {} }])) };
  if (history && goalRatesFor !== history) { goalRatesCache = logic.goalRates(history); goalRatesFor = history; }
  return { model: c ? c.model : null, strengths: logic.playerStrengths(c ? c.model : null, players, ids, { goals: history ? goalRatesCache : null }) };
}
function abilitiesCard() {
  if (history === null) { ensureHistory(); return ''; }
  const ids = state.roster.map(p => p.id);
  const { strengths } = lineupStrengths(ids);
  const rows = state.roster.filter(p => strengths[p.id].games > 0 || p.attrs)
    .sort((a, b) => strengths[b.id].strength - strengths[a.id].strength)
    .map(p => { const x = strengths[p.id];
      return `<div class="pay-line"><span class="pay-name">${esc(p.name)}</span><span class="small">results ${x.games ? signed(x.results) : '—'} (${x.games} games) · ratings ${signed(x.ability)} · goals ${x.logged ? `${x.goalsPerGame.toFixed(1)}/game (${x.logged} logged)` : '—'} → <b>${signed(x.strength)}</b></span></div>`; }).join('');
  return `<div class="card">
    <h2>${ICON('icon-lock', 'head-ico')}Abilities for fair teams</h2>
    <p class="hint">Only you see these. Each player's strength in goals a game, blending what the results say (as on the Dream team page) with your ratings above and their goals per game (only games where goals were logged). Results count for more the more games someone has — at ${logic.FAIR_TRUST_GAMES} games it's half and half — so new players lean on your ratings and goals, and regulars on how games actually went. Goals never count for more than half of the ratings side. Used for fair teams only.</p>
    <div class="pay-list">${rows || '<div class="empty">No players yet.</div>'}</div>
  </div>`;
}

// ---- organiser: who's an organiser / the Statto -------------------------------
// Once secured: tick anyone who's signed in. They use their normal account —
// the Organiser (or Statto) tab just opens for them. You can't untick yourself,
// so there's always at least one organiser.
function rolesCard() {
  if (!roles.secured) return '';
  const a = lastRaw && lastRaw.admins;
  if (!a) return `<div class="card"><h2>Organisers &amp; Statto</h2><p class="hint">Loading…</p></div>`;
  const has = (p, uidKey, emailKey) => (a[uidKey] || []).includes(p.uid) || (!!p.email && (a[emailKey] || []).includes(String(p.email).toLowerCase()));
  const signedIn = state.roster.filter(p => p.uid).sort((x, y) => x.name.localeCompare(y.name));
  const notYet = state.roster.filter(p => !p.uid).length;
  const rows = signedIn.map(p => {
    const isMe = user && p.uid === user.uid;
    const admin = has(p, 'uids', 'emails'), statto = has(p, 'stattoUids', 'stattos');
    return `<div class="role-row">
      <span class="role-name">${esc(p.name)}${isMe ? ' <span class="small">(you)</span>' : ''}</span>
      <label class="role-tick"><input type="checkbox" ${admin ? 'checked' : ''} ${isMe && admin ? 'disabled title="You can\'t remove yourself"' : ''} onchange="setRole('${p.id}','admin',this.checked)" /> Admin</label>
      <label class="role-tick"><input type="checkbox" ${statto || admin ? 'checked' : ''} ${admin ? 'disabled title="Admins can do the Statto\'s job too"' : ''} onchange="setRole('${p.id}','statto',this.checked)" /> Statto</label>
    </div>`;
  }).join('');
  return `<div class="card">
    <h2>${ICON('icon-lock', 'head-ico')}Organisers &amp; Statto</h2>
    <p class="hint">Tick who can use the Organiser tab (Admin) or just the match stats (Statto). They sign in with their usual account — no separate login. You can't untick yourself, so there's always an organiser.</p>
    <div class="role-list">${rows || '<div class="empty">Nobody has signed in yet.</div>'}</div>
    ${notYet ? `<p class="small">${notYet} player${notYet === 1 ? ' hasn\'t' : 's haven\'t'} signed in yet — they'll appear here once they do.</p>` : ''}
  </div>`;
}
window.setRole = async (playerId, role, on) => {
  const name = state.playersById[playerId]?.name || 'They';
  try { await db.setRole(playerId, role, on); toast(`${name} ${on ? 'is now' : 'is no longer'} ${role === 'admin' ? 'an organiser' : 'the Statto'} — it takes effect next time they open the site`); }
  catch (e) { toast(/permission/i.test(e.message || '') ? 'You can\'t remove yourself' : e.message, true); render(); }
};

// ---- organiser: ratings (private) ------------------------------------------
function ratingsCard() {
  const rows = state.roster.map(p => {
    const a = p.attrs || {};
    const cell = k => `<input class="attr-in" id="attr-${p.id}-${k}" type="number" min="0" max="20" value="${Number.isFinite(a[k]) ? a[k] : ''}" placeholder="10" />`;
    return `<div class="rate-row">
      <div class="rate-name">${esc(p.name)}</div>
      ${logic.ATTRS.map(cell).join('')}
      <div class="rate-ov">${logic.attrOverall(p)}</div>
    </div>`;
  }).join('');
  const d = ratingsImport || {};
  const preview = d.resolved ? ratingsPreview(d.resolved) : '';
  return `<div class="card">
    <h2>${ICON('icon-lock', 'head-ico')}Player ratings</h2>
    <p class="hint">Only you (the organiser) see these. Rate each player /20 for Fitness, Skill, Strength, Speed — used to auto-balance the teams. Blank counts as 10.</p>
    <div class="rate-head"><div class="rate-name">Player</div><div>Fit</div><div>Skl</div><div>Str</div><div>Spd</div><div class="rate-ov">Ovr</div></div>
    ${rows}
    <button class="btn-primary mt" onclick="saveRatings()">Save ratings</button>
    <div class="section-title">Import ratings from a spreadsheet</div>
    <p class="hint" style="margin-top:-2px">Keep them in a sheet — a <b>Player</b> column plus <b>Fitness, Skill, Strength, Speed</b> (0–20). Paste the Google Sheet link, upload a CSV, or paste the cells; you can still tweak the numbers above afterwards.</p>
    <div class="btn-row" style="margin-bottom:6px">
      <button class="btn-ghost" onclick="copyRatingsTemplate()">Copy template</button>
      <label class="btn btn-ghost file-btn">Upload CSV<input type="file" accept=".csv,.tsv,.txt,text/csv" onchange="ratingsFile(event)" hidden /></label>
    </div>
    <label class="field">Google Sheet link</label>
    <input id="ratUrl" type="url" inputmode="url" value="${esc(d.url || '')}" placeholder="https://docs.google.com/spreadsheets/d/…" />
    <label class="field">…or paste the sheet (CSV/TSV)</label>
    <textarea id="ratText" class="hl-input" rows="3" placeholder="Player, Fitness, Skill, Strength, Speed&#10;Faisal, 14, 15, 12, 13">${esc(d.text || '')}</textarea>
    <div class="btn-row mt">
      <button class="btn-ghost" onclick="ratingsFetch()">Fetch link</button>
      <button class="btn-primary" onclick="ratingsPreviewNow()">Preview</button>
    </div>
    ${preview}
  </div>`;
}

function ratingsPreview(res) {
  const s = res.summary;
  const warn = [];
  if (s.unmatchedNames.length) warn.push(`Couldn’t match ${s.unmatchedNames.length} name${s.unmatchedNames.length === 1 ? '' : 's'}: ${s.unmatchedNames.map(esc).join(', ')}.`);
  for (const w of s.warnings) warn.push(w);
  return `<div class="import-preview">
    <div class="section-title">Preview</div>
    ${s.players ? `<p class="small">Ready to update ratings for <b>${s.players}</b> player${s.players === 1 ? '' : 's'}.</p>` : '<p class="small">Nothing matched yet.</p>'}
    ${warn.length ? `<div class="imp-warn">${warn.map(w => `<p>⚠︎ ${w}</p>`).join('')}</div>` : ''}
    ${s.players ? `<button class="btn-primary mt" onclick="ratingsApply()">Apply to ${s.players} player${s.players === 1 ? '' : 's'}</button>` : ''}
  </div>`;
}

// ---- organiser: lineupDraft builder ---------------------------------------------
function initLineup(g) {
  const confirmedIds = g.confirmed.map(r => r.playerId);
  if (lineupDraft && lineupGameId === g.id) {
    // The pool is whoever responded plus anyone the organiser pulled in by hand,
    // minus anyone they took out. Confirmed players who withdrew fall away; the
    // rest stay put so manual add/remove survives sign-up churn and re-renders.
    const pool = new Set([...confirmedIds, ...lineupAdded]);
    lineupDraft.bibs = lineupDraft.bibs.filter(id => pool.has(id) && !lineupRemoved.has(id));
    lineupDraft.nonbibs = lineupDraft.nonbibs.filter(id => pool.has(id) && !lineupRemoved.has(id));
    const placed = new Set([...lineupDraft.bibs, ...lineupDraft.nonbibs]);
    for (const id of confirmedIds) {
      if (placed.has(id) || lineupRemoved.has(id)) continue;
      (lineupDraft.bibs.length <= lineupDraft.nonbibs.length ? lineupDraft.bibs : lineupDraft.nonbibs).push(id);
    }
    return;
  }
  lineupGameId = g.id;
  lineupAdded = new Set(); lineupRemoved = new Set(); lineupGuests = { ...(g.guests || {}) };
  if (g.teams && (g.teams.bibs?.length || g.teams.nonbibs?.length)) {
    lineupDraft = { bibs: [...(g.teams.bibs || [])], nonbibs: [...(g.teams.nonbibs || [])] };
    // Anyone on the published team sheet who didn't respond on the poll was
    // pulled in by hand — remember that so they aren't dropped on reconcile.
    for (const id of [...lineupDraft.bibs, ...lineupDraft.nonbibs]) if (!confirmedIds.includes(id)) lineupAdded.add(id);
    initLineup(g); // reconcile with current confirmed
  } else if (history && confirmedIds.length >= 2) {
    // Start from the fairest split (results + ratings); before the results
    // have loaded, fall back to ratings alone.
    const { model, strengths } = lineupStrengths(confirmedIds);
    const t = logic.fairTeams(confirmedIds, strengths, model)[0];
    lineupDraft = { bibs: t.bibs, nonbibs: t.nonbibs };
  } else {
    const b = logic.balanceTeams(confirmedIds, state.playersById);
    lineupDraft = { bibs: b.bibs, nonbibs: b.nonbibs };
  }
}

function lineupBuilderCard(g) {
  initLineup(g);
  const lineupPlayers = { ...state.playersById, ...Object.fromEntries(Object.entries(lineupGuests).map(([id, name]) => [id, { id, name, guest: true, loyalty: 0, gamesPlayed: 0, attrs: {} }])) };
  const { model: fairModel, strengths } = lineupStrengths([...lineupDraft.bibs, ...lineupDraft.nonbibs]);
  const sideRating = ids => logic.teamStrength(ids, strengths, fairModel);
  const total = ids => signed(sideRating(ids));
  const chip = (id, side) => {
    const p = lineupPlayers[id];
    const extra = lineupAdded.has(id) ? ' pulled' : '';
    const guest = p?.guest ? ' <span class="guest-tag">guest</span>' : '';
    return `<div class="pchip${extra}" draggable="true" ondragstart="lineupDragStart(event,'${id}')" onclick="flipSide('${id}')" title="Tap to switch sides">
      <span class="pchip-name">${esc(p ? p.name : '—')}${guest}</span><span class="pchip-ov" title="Strength in goals a game: results ${strengths[id]?.games ? signed(strengths[id].results) : '—'} (${strengths[id]?.games || 0} games), ratings ${signed(strengths[id]?.ability || 0)}">${signed(strengths[id]?.strength || 0)}</span>
      <button class="pchip-x" title="Remove from teams" onclick="event.stopPropagation();lineupRemove('${id}')">×</button></div>`;
  };
  const column = (side, label, cls) => `<div class="build-col ${cls}" ondragover="event.preventDefault()" ondrop="lineupDrop(event,'${side}')">
      <div class="team-head ${cls}">${bibIcon(cls)}<span class="th-label">${label}</span> <span>${lineupDraft[side].length} · ${total(lineupDraft[side])}</span></div>
      ${lineupDraft[side].map(id => chip(id, side)).join('') || '<div class="build-empty">drop players here</div>'}
    </div>`;
  const diff = Math.abs(sideRating(lineupDraft.bibs) - sideRating(lineupDraft.nonbibs));
  const fairLabel = fairOptions && fairOptions.length > 1 ? `Another fair option (${fairIdx + 1} of ${fairOptions.length})` : 'Suggest fair teams';
  const finalisedTag = g.teamsFinalised ? '<span class="link-tag ok">published</span>' : '<span class="link-tag no">draft</span>';
  // Anyone not already on a team, for last-minute add-ins (e.g. a WhatsApp reply).
  // Tag each with how they actually responded so we don't mislabel someone who
  // said "can't make it" (or is a reserve) as never having responded.
  const placed = new Set([...lineupDraft.bibs, ...lineupDraft.nonbibs]);
  const respLabel = { confirmed: '', waitlist: ' · reserve', out: ' · can’t make it', withdrawn: ' · dropped out' };
  const respOf = id => { const s = (g.responseStatus || {})[id]; return s === undefined ? ' · didn’t respond' : (respLabel[s] || ''); };
  const addable = state.roster.filter(p => !placed.has(p.id)).sort((a, b) => a.name.localeCompare(b.name));
  return `<div class="card">
    <h2>Team builder ${finalisedTag}</h2>
    <p class="hint">Suggest fair teams, then tap a player (or drag on a computer) to switch sides. Predicted gap: <b>${diff.toFixed(1)} goals</b>. Publish to show the teams on This Week — you can keep tweaking after.</p>
    <button class="btn-ghost" onclick="autoBalance()">${fairLabel}</button>
    <p class="small" style="margin-top:6px">Each number is a player's strength in goals a game — what the results say blended with your ratings and their goals per game (Players → Abilities for fair teams). Every possible split is checked; ask again for another equally fair one.</p>
    <div class="teams-grid build mt">${column('bibs', 'Bibs', 'bibs')}${column('nonbibs', 'Non-bibs', 'nonbibs')}</div>
    <div class="section-title">Add a player</div>
    <p class="hint" style="margin-top:-2px">Someone reply on WhatsApp but not the poll? Pull anyone from the squad straight into the teams. Tap the <b>×</b> on a player to take them out.</p>
    <div class="btn-row">
      <select id="lineupAddSel">${addable.length ? `<option value="">— add from the squad —</option>${addable.map(p => `<option value="${p.id}">${esc(p.name)}${respOf(p.id)}</option>`).join('')}` : '<option value="">— everyone is already in —</option>'}</select>
      <button class="btn-ghost" onclick="lineupAdd()" ${addable.length ? '' : 'disabled'}>Add to teams</button>
    </div>
    <div class="section-title">Add guest player</div>
    <p class="hint" style="margin-top:-2px">A ringer can play this match without joining the roster, receiving loyalty, or appearing in the league table.</p>
    <div class="btn-row guest-add">
      <input id="lineupGuestName" maxlength="40" placeholder="Guest player name" />
      <select id="lineupGuestSide"><option value="auto">Shortest side</option><option value="bibs">Bibs</option><option value="nonbibs">Non-bibs</option></select>
      <button class="btn-ghost" onclick="addGuestToLineup()">Add guest</button>
    </div>
    <div class="btn-row mt">
      <button class="btn-ghost" onclick="saveLineup(false)">Save draft</button>
      <button class="btn-primary" onclick="saveLineup(true)">Publish to This Week</button>
    </div>
    <p class="small" style="margin-top:8px">Publishing also updates the line-up announcement above — it auto-sends ${state.config.lineupHoursBefore ?? 2} hours before kick-off (unless you send or hold it), and the WhatsApp picture reflects whatever you last published.</p>
  </div>`;
}

// Late-cover bonus picker for the completion flow. Auto-detects who stepped in
// late to fill a gap (from sign-up times), pre-ticked; the organiser can add
// anyone the system missed or untick a false positive before banking loyalty.
function lateCoverSection(g) {
  const s = logic.withDefaults(state.config).scoring;
  const each = (s.playedReward || 0) * (s.lateSignupBonusGames || 0);
  if (!each) return '';
  const auto = logic.lateSignupAwards(lastRaw.signups, lastRaw.playersById, state.config, g.kickoffAt, g.capacity, g.createdAt);
  const rows = (g.confirmed || []).map(r => {
    const on = auto[r.playerId] != null;
    return `<label class="late-row"><input type="checkbox" id="late-${r.playerId}"${on ? ' checked' : ''} /><span class="late-name">${esc(r.name)}</span>${on ? '<span class="late-auto">auto</span>' : ''}</label>`;
  }).join('');
  return `<div class="section-title">Late-cover bonus · +${each} each</div>
    <p class="hint" style="margin-top:-2px">Anyone who signed up late to fill a gap (auto-detected from sign-up times, ticked). Tick anyone the system missed, or untick a false positive — they get <b>+${each}</b> when you bank loyalty.</p>
    <div class="late-list">${rows || '<div class="empty">No confirmed players yet.</div>'}</div>`;
}

// Conditions (bad-weather / cold-season) bonus control in the completion form.
// Auto-detection pre-ticks the boxes, but the organiser has the final say — so a
// mild night gets no bonus even if the forecast reading was off.
function conditionsBonusSection(g) {
  const s = logic.withDefaults(state.config).scoring;
  if (!s.weatherBonus && !s.coldSeasonBonus) return '';
  const iso = gameISO(g);
  const key = 'g-' + g.id;
  ensureWeather(key, iso);                       // fetch so we can pre-tick weather
  const w = weatherCache[key];
  const wxRough = w ? weatherFlags(w).rough : false;
  const cold = logic.isColdSeason(iso, state.config);
  const wxRow = s.weatherBonus
    ? `<label class="late-row"><input type="checkbox" id="cWxBonus"${wxRough ? ' checked' : ''} /><span class="late-name">Adverse weather (cold / wet) · +${s.weatherBonus}</span>${wxRough ? '<span class="late-auto">detected</span>' : ''}</label>` : '';
  const coldRow = s.coldSeasonBonus
    ? `<label class="late-row"><input type="checkbox" id="cColdBonus"${cold ? ' checked' : ''} /><span class="late-name">Cold season · +${s.coldSeasonBonus}</span>${cold ? '<span class="late-auto">in season</span>' : ''}</label>` : '';
  return `<div class="section-title">Conditions bonus</div>
    <p class="hint" style="margin-top:-2px">Tick only if tonight earned it — everyone who played gets this on top of the played reward. Pre-ticked from the forecast and the calendar, but you decide.</p>
    <div class="late-list">${wxRow}${coldRow}</div>`;
}

// A staged group announcement (poll's open, game moved, no game this week, or
// the line-up), awaiting the organiser's review before it emails/pushes the
// group. Shows the message, who it's going to (deselect anyone), a countdown to
// auto-send, and Send-now / Hold buttons.
function announceCard(a) {
  if (!a || a.status !== 'pending') return '';
  const isLineup = a.kind === 'lineup';

  const excluded = new Set(a.excludedIds || []);
  const recipients = (a.recipients || []).map(r => ({ ...r, on: !excluded.has(r.id) }));
  const going = recipients.filter(r => r.on).length;
  const ready = logic.announcementReady(a, new Date());
  const empty = going === 0;

  const rows = recipients.map(r => `
    <label class="ann-row">
      <input type="checkbox" ${r.on ? 'checked' : ''} onchange="announceToggle('${r.id}')" />
      <span class="ann-name">${esc(r.name)}</span>
      <span class="ann-contact">${r.email ? esc(r.email) : 'push / in-app only'}</span>
    </label>`).join('');

  // Only the notifier can email/push, and it runs on GitHub's schedule — which
  // throttles hard on a quiet repository. So don't promise "a few minutes": if
  // its moment has passed and it's still sitting here, say so and point at the
  // WhatsApp button, which sends from this device and needs no robot at all.
  const progress = logic.announcementProgress(a, new Date());
  const late = progress && (progress.state === 'late' || progress.state === 'missed');
  const forHuman = mins => mins < 60
    ? (mins === 1 ? '1 minute' : `${mins} minutes`)
    : (Math.round(mins / 60) === 1 ? 'about an hour' : `about ${Math.round(mins / 60)} hours`);

  let countdown;
  if (progress && progress.state === 'missed') {
    countdown = `<b>Kick-off has passed and this never went out.</b> Too late to email — but you can still post it to the group below.`;
  } else if (late) {
    countdown = `<b>Overdue by ${forHuman(progress.overdueMinutes)}</b> — the notifier hasn't collected it yet.`;
  } else if (ready) {
    countdown = 'Due now — it goes out on the notifier\'s next run.';
  } else if (isLineup) {
    const lead = state.config.lineupHoursBefore ?? 2;
    const sendTime = new Date(a.sendAfter).toLocaleString('en-GB', { weekday: 'long', hour: '2-digit', minute: '2-digit' });
    countdown = `Auto-sends <b>${lead === 1 ? '1 hour' : `${lead} hours`}</b> before kick-off (around ${sendTime}) unless you send or hold it.`;
  } else {
    const mins = Math.round((new Date(a.sendAfter).getTime() - Date.now()) / 60000);
    countdown = `Auto-sends in <b>${mins < 1 ? 'under a minute' : mins === 1 ? '1 minute' : `${mins} minutes`}</b> unless you send or hold it.`;
  }

  // The nudge. Nothing the browser can do will deliver an email, so the useful
  // move is to tell the organiser plainly and hand them the one channel that
  // works from here.
  const lateNote = late ? `<p class="ann-late">${ICON('icon-bell', 'inline-ico')}${
    progress.state === 'missed'
      ? 'The scheduled notifier didn\'t run in time.'
      : 'The scheduled notifier is behind — GitHub throttles it when the repo has been quiet.'
  } It may still arrive, but don't wait on it: <b>Share to WhatsApp</b> below posts ${isLineup ? 'the line-up' : 'this'} to the group from this device straight away.</p>` : '';

  // Which channels this kind goes by (Settings → Notifications).
  const ch = logic.notifyChannelsFor(state.config, a.kind);
  const chNote = ch.email && ch.push ? ''
    : `<p class="small ann-channels">${!ch.email && !ch.push
        ? '<b>Email and push are both off</b> for this message in Settings → Notifications, so it won\'t be sent — Share to WhatsApp still works.'
        : `Goes by <b>${ch.email ? 'email' : 'push'} only</b> (Settings → Notifications).`}</p>`;

  const content = logic.announcementContent(a, state.config.clubName);
  let previewBody;
  if (isLineup) {
    const teams = a.teams || { bibs: [], nonbibs: [] };
    const col = (cls, label, names) => `<div class="lu-col2"><div class="lu-h2">${bibIcon(cls)}<span>${label}</span></div>${(names || []).map((n, i) => `<div class="lu-nm">${i + 1}. ${esc(n)}</div>`).join('') || '<div class="lu-nm empty">—</div>'}</div>`;
    const reserves = a.reserves || [];
    const reservesBlock = reserves.length
      ? `<div class="lu-reserves"><div class="lu-h2">Reserves</div>${reserves.map((n, i) => `<div class="lu-nm">${i + 1}. ${esc(n)}</div>`).join('')}</div>`
      : '';
    const per = logic.perPlayerCost(a);
    const costBlock = per ? `<p class="ann-cost">${ICON('icon-payment', 'inline-ico')}£${per.toFixed(2)} each this week — pitch is £${Number(a.pitchCost).toFixed(2)} split ${a.capacity} ways.</p>` : '';
    previewBody = `<div class="ann-teams">${col('bibs', 'Bibs', teams.bibs)}${col('nonbibs', 'Non-bibs', teams.nonbibs)}</div>
      ${reservesBlock}${costBlock}
      <p class="ann-note">Goes out as it stands now — it also tells everyone there may be late changes, so check the app.</p>`;
  } else {
    previewBody = content.paragraphs.map(p => `<p>${esc(p)}</p>`).join('');
  }

  return `<div class="card ann-card${late ? ' late' : ''}">
      <h2>${ICON('icon-announcement', 'head-ico')}${isLineup ? 'Line-up announcement' : 'Announcement'} — review before it sends</h2>
      <p class="hint" style="margin-top:-2px">${countdown}</p>
      ${chNote}
      ${lateNote}
      <div class="ann-preview">
        <div class="ann-h">${esc(content.heading)}</div>
        ${previewBody}
      </div>
      <details class="ann-details">
        <summary>Going to ${going} of ${recipients.length} — tap to choose who</summary>
        <p class="hint" style="margin:10px 0 0">Untick anyone you don't want this to reach.</p>
        <div class="ann-list">${rows}</div>
      </details>
      <div class="btn-row mt">
        <button class="btn-primary" ${ready || empty ? 'disabled' : ''} onclick="announceSendNow()">Send now</button>
        <button class="btn-danger" onclick="announceCancel()">Hold — don't send</button>
      </div>
      <button class="btn-ghost mt" onclick="shareAnnouncement()">Share to WhatsApp${isLineup ? ' (with the line-up picture)' : ''}</button>
      <p class="small" style="margin-top:6px">Opens WhatsApp with the message${isLineup ? ' and a line-up image' : ''} ready — pick the group and send. Doesn't affect the email above.</p>
    </div>`;
}

// ---- admin ----------------------------------------------------------------
// Locked-down setup: organiser / Statto tools need a listed Google account.
function roleGate(title, blurb, who) {
  const signedIn = !!user;
  return `<div class="card">
      <h2>${ICON('icon-lock', 'head-ico')}${title}</h2>
      <p class="hint">${blurb}</p>
      ${signedIn
        ? `<p class="hint">You're signed in as <b>${esc(user.email || 'this account')}</b>, which isn't set up as ${who}. If that's wrong, ask an organiser to tick you in Organiser → Players, then reopen the site.</p>`
        : `<p class="hint">Sign in with the Google account that's set up as ${who}.</p>
           <button class="btn-primary" onclick="signIn('google')">Sign in with Google</button>`}
    </div>`;
}
function adminScreen() {
  if (roles.secured && !roles.admin) return roleGate('Organiser area', 'Open the weekly game, lock the squad, mark it played, and manage the roster.', 'an organiser');
  if (!adminUnlocked) {
    return `<div class="card">
      <h2>${ICON('icon-lock', 'head-ico')}Organiser area</h2>
      <p class="hint">Open the weekly game, lock the squad, mark it played, and manage the roster.</p>
      <input id="pinInput" type="password" inputmode="numeric" placeholder="Admin PIN" />
      <button class="btn-primary" onclick="adminLogin()">Unlock</button>
    </div>`;
  }
  const g = state.game;
  const gameCard = g ? `
    <div class="card">
      <h2>${esc(g.dateLabel)} — ${esc(g.status)}</h2>
      <p class="hint">${squadCountText(g)} · ${g.waitlist.length} waiting</p>
      ${formatRecCard(g)}
      <div class="section-title">Squad size · ${g.capacity % 2 === 0 ? `${g.capacity / 2}-a-side` : `${g.capacity} players`} ${g.capacityLocked ? '<span class="cap-tag locked">locked</span>' : '<span class="cap-tag auto">auto</span>'}</div>
      <p class="hint" style="margin-top:-2px">${g.capacityLocked
        ? `Locked at <b>${g.capacity}</b> — it won't move with the vote. Pick another size below, or follow the vote again.`
        : `<b>Following the vote</b> — the squad size shifts (10 → 14 → 16) as people sign up and set their 7-vs-8 preference. Finalise it when you're ready, or set it by hand below.`}</p>
      <div class="btn-row">
        ${g.capacityLocked
          ? `<button class="btn-ghost" onclick="unlockCapacity('${g.id}')">↺ Follow the vote</button>`
          : `<button class="btn-primary" onclick="finaliseCapacity('${g.id}',${g.capacity})">Finalise at ${g.capacity} (${g.capacity % 2 === 0 ? `${g.capacity / 2}-a-side` : `${g.capacity}`})</button>`}
      </div>
      <div class="aside-row mt">
        ${[5, 6, 7, 8].map(n => `<button type="button" class="aside-btn${g.capacityLocked && g.capacity === n * 2 ? ' on' : ''}" onclick="setCapacity('${g.id}',${n * 2})">${n}-a-side</button>`).join('')}
      </div>
      <div class="btn-row mt">
        <input id="capCustom" type="number" inputmode="numeric" min="2" value="${g.capacity}" />
        <button class="btn-ghost" onclick="setCapacityCustom('${g.id}')">Set custom</button>
      </div>
      ${pitchPriceSection(g)}
      <div class="section-title">Registration</div>
      ${g.status === 'open'
        ? `<button class="btn-warn" onclick="admin('lockGame','${g.id}','Squad locked')">Lock squad (stop registration)</button>`
        : `<button class="btn-ghost" onclick="admin('reopenGame','${g.id}','Reopened')">Reopen registration</button>`}
      ${g.status === 'open' ? shortCalloutSection(g) : ''}
      <div class="section-title">Reschedule this week</div>
      <p class="hint" style="margin-top:-2px">Poor turnout, or a one-off change? Shift the day/time or venue — everyone sees it and the countdown and drop-out penalties update to the new kickoff.</p>
      <label class="field">New kickoff (day &amp; time)</label>
      <input id="reKick" type="datetime-local" value="${toLocalInput(g.kickoffAt)}" />
      <label class="field">Venue</label>
      <input id="reVenue" value="${esc(g.venue || '')}" />
      <label class="field">Label</label>
      <input id="reLabel" value="${esc(g.dateLabel || '')}" />
      <button class="btn-ghost mt" onclick="rescheduleGame('${g.id}')">Update day / time / venue</button>
      <div class="section-title">Skip this week</div>
      <p class="hint" style="margin-top:-2px">Christmas break, no pitch, whatever — call it off. The poll closes, This week shows no game, and no loyalty is banked. You can open a fresh game whenever you like.</p>
      <button class="btn-danger" onclick="cancelWeek('${g.id}')">Call off this week's game</button>
      ${withdrawalReverseCard(g.id, g.withdrawn || [])}
      <div class="section-title">Enter the result</div>
      <p class="hint" style="margin-top:-2px">Type the final score, then bank loyalty. You can tweak the score and teams (Team builder) right up until you confirm.</p>
      <div class="btn-row">
        <div><label class="field">Bibs</label><input id="scoreBibs" type="number" inputmode="numeric" value="${g.scores && Number.isFinite(g.scores.bibs) ? g.scores.bibs : ''}" placeholder="0" /></div>
        <div><label class="field">Non-bibs</label><input id="scoreNonbibs" type="number" inputmode="numeric" value="${g.scores && Number.isFinite(g.scores.nonbibs) ? g.scores.nonbibs : ''}" placeholder="0" /></div>
      </div>
      ${conditionsBonusSection(g)}
      ${lateCoverSection(g)}
      ${highlightsFields(g)}
      <button class="btn-primary mt" onclick="completeGame('${g.id}')">Confirm result → bank loyalty</button>
    </div>` : `
    <div class="card">
      <h2>No game open</h2>
      <p class="hint">Open this week's game — defaults to the next ${esc(state.config.gameDay)} at ${esc(state.config.kickoff)} at ${esc(state.config.venue || 'the usual venue')}. Change the kickoff/venue only if it differs this week.</p>
      <label class="field">Label (blank = the date, e.g. ${esc(logic.nextGameLabel(state.config))})</label><input id="gLabel" value="" placeholder="${esc(logic.nextGameLabel(state.config))}" />
      <label class="field">Squad size (this week's format)</label>
      <div class="aside-row">
        ${[5, 6, 7, 8].map(n => `<button type="button" class="aside-btn open-aside${state.config.capacity === n * 2 ? ' on' : ''}" data-cap="${n * 2}" onclick="pickOpenCap(${n * 2})">${n}-a-side</button>`).join('')}
      </div>
      <input id="gCap" type="number" inputmode="numeric" min="2" value="${state.config.capacity}" />
      <p class="small" style="margin-top:-6px">Total players across both teams (7-a-side = 14, 5-a-side = 10, 8-a-side = 16). You can change it any time after opening.</p>
      <label class="field">Venue</label><input id="gVenue" value="${esc(state.config.venue || '')}" />
      <label class="field">Kickoff (blank = next ${esc(state.config.gameDay)} ${esc(state.config.kickoff)})</label><input id="gKick" type="datetime-local" />
      <button class="btn-primary mt" onclick="openGame()">Open the game</button>
    </div>`;

  const linkTag = p => auth?.enabled
    ? (p.email ? `<span class="link-tag ok">✓ ${esc(p.email)}</span>` : `<span class="link-tag no">not linked</span>`)
    : '';
  const roster = state.roster.map(p => `<div class="player">
      <div class="info"><div class="name">${esc(p.name)}</div><div class="meta">${p.loyalty} loyalty · ${p.gamesPlayed} games · ${p.dropouts} dropouts ${linkTag(p)}</div></div>
      <button class="icon-btn" title="Edit ${esc(p.name)}" aria-label="Edit ${esc(p.name)}" onclick="editPlayer('${p.id}')">${ICON('icon-edit')}</button>
      <button class="icon-btn" title="+1 loyalty" onclick="adjust('${p.id}',1)">＋</button>
      <button class="icon-btn" title="-1 loyalty" onclick="adjust('${p.id}',-1)">－</button>
      <button class="icon-btn danger" title="Delete ${esc(p.name)}" aria-label="Delete ${esc(p.name)}" onclick="removePlayer('${p.id}')">${ICON('icon-trash')}</button>
    </div>`).join('');

  const mergeOptions = state.roster.map(p => `<option value="${p.id}">${esc(p.name)} (${p.gamesPlayed})</option>`).join('');

  const pendingAnn = (state.announcement && state.announcement.status === 'pending') ? state.announcement : null;
  const lineupAnn = pendingAnn && pendingAnn.kind === 'lineup' ? pendingAnn : null;
  const otherAnn = pendingAnn && pendingAnn.kind !== 'lineup' ? pendingAnn : null;

  // --- tab bodies ---
  const weekTab = `${g ? `${lineupBuilderCard(g)}${paymentsAdmin(g)}${announceCard(lineupAnn)}` : ''}
    ${announceCard(otherAnn)}
    ${gameCard}
    ${pastPaymentsCard(g ? g.id : null)}`;

  const playersTab = `<div class="card">
      <h2>Roster</h2>
      <p class="hint">Edit a name, nudge loyalty, or remove a player. Deleting also removes them from past game records.</p>
      ${roster}
      <label class="field mt">Add a player</label><input id="newPlayer" placeholder="Name" />
      <button class="btn-ghost" onclick="addPlayer()">Add to roster</button>
    </div>
    ${rolesCard()}
    ${accountsCard()}
    ${ratingsCard()}
    ${abilitiesCard()}
    <details class="card fold">
      <summary><h2>Merge duplicates</h2></summary>
      <p class="hint">Two entries for the same person (e.g. a name-only history record + their sign-in)? Merge them: all history and loyalty move onto the one you keep, the other is removed.</p>
      <label class="field">Keep this player</label>
      <select id="mergeKeep"><option value="">— keep —</option>${mergeOptions}</select>
      <label class="field">Merge & remove this one</label>
      <select id="mergeDrop"><option value="">— remove —</option>${mergeOptions}</select>
      <button class="btn-warn mt" onclick="mergePlayers()">Merge profiles</button>
    </details>`;

  const settingsTab = `<div class="card">
      <h2>Settings</h2>
      <p class="hint">The essentials up top; the bits you rarely touch are tucked into the sections below.</p>
      <label class="field">Club name</label><input id="cName" value="${esc(state.config.clubName)}" />
      <label class="field">Default venue</label><input id="cVenue" value="${esc(state.config.venue && state.config.venue !== 'Pitch 10' ? state.config.venue : 'Pitch 10 - Nou Camp')}" />
      <label class="field">Pitch cost — 7-a-side (£ total, split across the squad)</label><input id="cPitchCost" type="number" min="0" step="0.01" value="${state.config.pitchCost ?? 113}" />
      <label class="field">Pitch cost — 5-a-side (£ total, used when the squad is 10 or fewer)</label><input id="cPitchCost5" type="number" min="0" step="0.01" value="${state.config.pitchCost5 ?? 70}" />
      <p class="small">These are the defaults. A different pitch one week? Set that game's price in Organiser → This week.</p>
      <label class="field">Default squad size</label><input id="cCap" type="number" value="${state.config.capacity}" />
      <label class="field">Minimum players for 7-a-side at the squad deadline (fewer → 5-a-side, top 10 play)</label><input id="cFiveBelow" type="number" min="2" step="1" value="${state.config.fiveASideBelow ?? 13}" />
      <label class="field">8-a-side bias (7 is the default; the 8-camp's loyalty must beat the 7-camp's by this multiple to switch)</label><input id="cEightBias" type="number" min="1" step="0.05" value="${state.config.eightASideBias ?? 1.25}" />
      <label class="field">Game day</label>
      <select id="cDay">${['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'].map(d => `<option ${d === state.config.gameDay ? 'selected' : ''}>${d}</option>`).join('')}</select>
        <label class="field">Kickoff (HH:MM)</label><input id="cKick" value="${esc(state.config.kickoff)}" />
        <label class="field">Club time zone</label><input id="cTimeZone" value="${esc(state.config.timeZone || 'Europe/London')}" placeholder="Europe/London" />
        <p class="small">Schedules, automated poll opening and cut-offs use this club time, even if an organiser is travelling.</p>

       <details class="fold-sec">
        <summary>Poll timing &amp; announcements</summary>
        <label class="field">Poll opens automatically on</label>
        <div class="btn-row">
          <select id="cOpenDay">${['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'].map(d => `<option ${d === (state.config.pollOpenDay || 'Friday') ? 'selected' : ''}>${d}</option>`).join('')}</select>
          <input id="cOpenTime" value="${esc(state.config.pollOpenTime || '10:00')}" placeholder="HH:MM" />
        </div>
        <label class="field">Squad is set the day before the game at</label><input id="cLockTime" value="${esc(state.config.squadLockTime || '10:00')}" placeholder="HH:MM" />
        <p class="small">At this time everyone in the squad gets a "you're in" and each reserve their place in the queue. Registration locks if the squad's full; if not, it stays open so late sign-ups can fill the gaps.</p>
        <label class="field">Minutes to review the announcement before it auto-sends</label><input id="cGrace" type="number" min="0" value="${state.config.announceGraceMinutes ?? 60}" />
        <label class="field">Hours before kick-off to send the line-up</label><input id="cLineupH" type="number" min="0" step="0.5" value="${state.config.lineupHoursBefore ?? 2}" />
        <p class="small">The robot puts the next poll out at this day and time (once last week's result is in) and tells everyone straight away. Polls you open by hand, and other announcements, wait here for you to review before they auto-send. The previous poll closes when that game kicks off.</p>
        <label class="field">Your email (for the auto-close squad alert)</label><input id="cOrg" type="email" value="${esc(state.config.organiserEmail || '')}" placeholder="you@email.com" />
      </details>

      <details class="fold-sec">
        <summary>Notifications</summary>
        <p class="small">Choose which messages go out, and how. Untick both to stop a message altogether. Players still choose for themselves whether to turn push on.</p>
        <table class="notify-table">
          <thead><tr><th>Message</th><th>Email</th><th>Push</th></tr></thead>
          <tbody>${logic.NOTIFY_KINDS.map(k => {
            const c = logic.notifyChannelsFor(state.config, k.key);
            return `<tr><td>${esc(k.label)}<div class="small">${esc(k.who)}</div></td>
              <td><input type="checkbox" class="nc" data-kind="${k.key}" data-ch="email" aria-label="${esc(k.label)} by email" ${c.email ? 'checked' : ''} /></td>
              <td><input type="checkbox" class="nc" data-kind="${k.key}" data-ch="push" aria-label="${esc(k.label)} by push" ${c.push ? 'checked' : ''} /></td></tr>`;
          }).join('')}</tbody>
        </table>
      </details>

      <details class="fold-sec">
        <summary>Loyalty &amp; scoring</summary>
        <label class="field">Loyalty per game played</label><input id="cReward" type="number" value="${state.config.scoring.playedReward}" />
        <label class="field">Bonus for adverse weather (cold/wet)</label><input id="cWx" type="number" value="${state.config.scoring.weatherBonus ?? 1}" />
        <label class="field">Bonus for the cold season</label><input id="cCold" type="number" value="${state.config.scoring.coldSeasonBonus ?? 1}" />
        <label class="field">Last-minute sign-up bonus (× games' reward)</label><input id="cLate" type="number" value="${state.config.scoring.lateSignupBonusGames ?? 4}" />
        <div class="section-title">Prompt sign-up (getting keen players up)</div>
        <p class="hint" style="margin-top:-2px">Sign up within the window of the poll opening and your full loyalty counts for a spot; later and it counts at the fraction below. A prompt sign-up who misses out on a spot earns the played reward <b>plus</b> the bonus below — one more than the players who played — so keen reserves climb faster and break in.</p>
        <label class="field">Hours to count as a prompt sign-up</label><input id="cPromptH" type="number" min="0" value="${state.config.promptHours ?? 24}" />
        <label class="field">Fraction a late sign-up's loyalty counts (0.5 = half)</label><input id="cLateFactor" type="number" min="0" max="1" step="0.05" value="${state.config.lateLoyaltyFactor ?? 0.5}" />
        <label class="field">Prompt reserve bonus (added on top of the played reward — so a benched prompt sign-up earns this much more than a player)</label><input id="cPrompt" type="number" min="0" step="0.5" value="${state.config.scoring.promptBonus ?? 1}" />
      </details>

      <details class="fold-sec">
        <summary>Weather location &amp; PINs</summary>
        <label class="field">Pitch location for weather (latitude, longitude)</label>
        <div class="btn-row">
          <input id="cLat" type="number" step="any" value="${state.config.lat ?? ''}" placeholder="e.g. 53.4808" />
          <input id="cLon" type="number" step="any" value="${state.config.lon ?? ''}" placeholder="e.g. -2.2426" />
        </div>
        <p class="small">Find the pitch on Google Maps, right-click it → the numbers at the top are latitude, longitude. Leave blank to hide weather. Free, no API key (Open-Meteo).</p>
        ${roles.secured
          ? `<p class="small">Organiser and Statto access is by account — no PINs. Change who's who in Players → <i>Organisers &amp; Statto</i>.</p>`
          : `<label class="field">New admin PIN (leave blank to keep)</label><input id="cPin" type="password" inputmode="numeric" placeholder="••••" />
        <label class="field">Statto PIN — for the stats-keeper (leave blank to keep)</label><input id="cStatto" type="password" inputmode="numeric" placeholder="••••" />`}
      </details>

      <button class="btn-primary mt" onclick="saveConfig()">Save settings</button>
      ${roles.secured ? `<p class="small mt">Signed in as ${esc(user?.email || '')} (organiser).</p>` : `<button class="btn-ghost mt" onclick="adminLogout()">Log out of organiser</button>`}
    </div>`;

  const tabs = [['week', 'This week'], ['matches', 'Matches'], ['players', 'Players'], ['settings', 'Settings']];
  const subnav = `<div class="subnav">${tabs.map(([k, l]) => `<button class="subnav-btn${adminTab === k ? ' on' : ''}" onclick="setAdminTab('${k}')">${l}</button>`).join('')}</div>`;
  const body = adminTab === 'matches' ? adminMatchesTab()
    : adminTab === 'players' ? playersTab
    : adminTab === 'settings' ? settingsTab
    : weekTab;
  return subnav + body;
}

// Organiser "Matches" tab: every past game, editable — fix the score and adjust
// each player's loyalty / award bonus points as the organiser sees fit. (Detailed
// stats — goalscorers, ratings, MOTM — live in the Statto tab.)
function adminMatchesTab() {
  if (history === null) { ensureHistory(); return `<div class="card"><h2>Matches</h2><p class="hint">Loading…</p></div>`; }
  const games = [...history].filter(g => g.status === 'completed').sort((a, b) => gameDateKey(b).localeCompare(gameDateKey(a)));

  if (adminMatchId) {
    const g = games.find(x => x.id === adminMatchId);
    if (g) return adminMatchEditor(g);
    adminMatchId = null;
  }
  if (!games.length) return `<div class="card"><h2>Matches</h2><p class="hint">No completed games yet. Once you mark a game as played it'll appear here to edit.</p></div>`;
  const rows = games.map(g => {
    const b = g.scores?.bibs, n = g.scores?.nonbibs;
    const score = Number.isFinite(b) && Number.isFinite(n) ? `${b}–${n}` : '—';
    return `<button class="match-row" onclick="openAdminMatch('${g.id}')">
        <span class="match-date">${esc(gameLabel(g))}</span>
        <span class="match-score">${score}</span>
        <span class="match-count">${logic.gamePlayers(g).length} played ›</span>
      </button>`;
  }).join('');
  return `<div class="card">
      <h2>Matches</h2>
      <p class="hint">Tap a game to fix the score or adjust loyalty. This replaces the old bulk recalculate — you edit each match directly, as you see fit.</p>
      <div class="match-list">${rows}</div>
    </div>`;
}

// Editor for one past match: score + per-player loyalty adjustments.
// Where a match's score came from, for the organiser: filled in from the
// players' own goals, or their own entry — and, if the players' goals add up to
// something different, a one-tap way to switch. Also lists what each player
// logged, so a discrepancy can be checked.
function matchScoreSourceNote(g) {
  const name = id => esc(state.playersById[id]?.name || 'Player');
  const entries = Object.entries(g.selfStats || {})
    .filter(([id]) => logic.playerLine(g, id).source === 'self')
    .map(([id, e]) => `${name(id)} ${e.g}G${e.a ? ` ${e.a}A` : ''}`);
  const logged = entries.length ? `<p class="small">Logged by players: ${entries.join(' · ')}</p>` : '';
  const diff = logic.scoreDiscrepancy(g);
  if (diff) {
    return `<p class="ann-late">${ICON('icon-goal', 'inline-ico')}The players' goals add up to <b>Bibs ${diff.players.bibs}–${diff.players.nonbibs} Non-bibs</b>, but the score here is ${diff.recorded.bibs}–${diff.recorded.nonbibs}. Your score stands unless you switch.</p>
      <button class="btn-ghost" onclick="useAutoScore('${g.id}')">Use players' total (${diff.players.bibs}–${diff.players.nonbibs})</button>${logged}`;
  }
  if (g.scoresAuto) return `<p class="small">Filled in from the players' goals and updates as they log more. Enter a score and save to override it.</p>${logged}`;
  return logged;
}

function adminMatchEditor(g) {
  const players = logic.gamePlayers(g).map(id => state.playersById[id]).filter(p => p && !p.guest)
    .sort((a, b) => a.name.localeCompare(b.name));
  const b = g.scores?.bibs, n = g.scores?.nonbibs;
  const rows = players.map(p => `<div class="madj-row">
      <span class="madj-name">${esc(p.name)}</span>
      <span class="madj-loy" title="current loyalty">${p.loyalty}</span>
      <span class="madj-btns">
        <button class="icon-btn" title="-1" onclick="adjust('${p.id}',-1)">－</button>
        <button class="icon-btn" title="+1" onclick="adjust('${p.id}',1)">＋</button>
      </span>
    </div>`).join('');
  return `<button class="back-link" onclick="closeAdminMatch()">← All matches</button>
    <div class="card">
      <h2>${esc(gameLabel(g))}</h2>
      <div class="section-title">Score</div>
      <div class="btn-row">
        <div><label class="field">Bibs</label><input id="mScoreBibs" type="number" inputmode="numeric" value="${Number.isFinite(b) ? b : ''}" placeholder="0" /></div>
        <div><label class="field">Non-bibs</label><input id="mScoreNonbibs" type="number" inputmode="numeric" value="${Number.isFinite(n) ? n : ''}" placeholder="0" /></div>
      </div>
      <button class="btn-ghost mt" onclick="saveMatchScore('${g.id}')">Save score</button>
      ${matchScoreSourceNote(g)}
      <div class="section-title">Loyalty &amp; bonus points</div>
      <p class="hint" style="margin-top:-2px">Nudge anyone's loyalty for this game with ＋/－, or award a custom amount below. Changes apply to their running total straight away.</p>
      <div class="madj-list">${rows || '<div class="empty">No players recorded for this game.</div>'}</div>
      <div class="section-title">Award / dock a custom amount</div>
      <div class="btn-row">
        <select id="mAdjPlayer"><option value="">— player —</option>${players.map(p => `<option value="${p.id}">${esc(p.name)}</option>`).join('')}</select>
        <input id="mAdjAmount" type="number" step="1" placeholder="e.g. 3 or -2" style="max-width:120px" />
        <button class="btn-ghost" onclick="applyMatchBonus()">Apply</button>
      </div>
      ${withdrawalReverseCard(g.id, gameWithdrawals(g))}
      ${matchConditionsCard(g)}
      <p class="small" style="margin-top:10px">Goalscorers, ratings and man of the match are edited in the <b>Statto</b> tab.</p>
    </div>`;
}

// Retroactive conditions-bonus toggle for a past game: turn the bad-weather /
// cold-season bonus on or off after the fact. Reflects what's currently applied
// (from the stored reasons); toggling re-applies the difference to everyone who
// played.
function matchConditionsCard(g) {
  const s = logic.withDefaults(state.config).scoring;
  if (!s.weatherBonus && !s.coldSeasonBonus) return '';
  const reasons = g.bonusReasons || [];
  const wxOn = reasons.some(r => /weather/i.test(r));
  const coldOn = reasons.some(r => /cold/i.test(r));
  const wxRow = s.weatherBonus
    ? `<label class="late-row"><input type="checkbox" id="mcWxBonus"${wxOn ? ' checked' : ''} onchange="setMatchConditions('${g.id}')" /><span class="late-name">Adverse weather (cold / wet) · +${s.weatherBonus}</span></label>` : '';
  const coldRow = s.coldSeasonBonus
    ? `<label class="late-row"><input type="checkbox" id="mcColdBonus"${coldOn ? ' checked' : ''} onchange="setMatchConditions('${g.id}')" /><span class="late-name">Cold season · +${s.coldSeasonBonus}</span></label>` : '';
  const cur = Number(g.weatherBonus) || 0;
  return `<div class="section-title">Conditions bonus${cur > 0 ? ` · +${cur} applied` : ''}</div>
    <p class="hint" style="margin-top:-2px">Toggle the bad-weather / cold-season bonus for this game — everyone who played is adjusted by the difference straight away.</p>
    <div class="late-list">${wxRow}${coldRow}</div>`;
}

// ---- statto: stats-keeper (correct scores, log goalscorers) ----------------
function stattoScreen() {
  if (roles.secured && !roles.statto) return roleGate('Statto area', 'For the stats-keeper — correct scores and log who scored the goals.', 'the Statto');
  if (!stattoUnlocked) {
    return `<div class="card">
      <h2>${ICON('icon-chart', 'head-ico')}Statto area</h2>
      <p class="hint">For the stats-keeper — correct scores and log who scored the goals. Ask the organiser for the Statto PIN.</p>
      <input id="stattoPin" type="password" inputmode="numeric" placeholder="Statto PIN" />
      <button class="btn-primary" onclick="stattoLogin()">Unlock</button>
    </div>`;
  }
  if (history === null) { ensureHistory(); return `<div class="card"><h2>Match records</h2><p class="hint">Loading…</p></div>`; }
  const games = [...history].filter(g => g.status === 'completed').sort((a, b) => gameDateKey(b).localeCompare(gameDateKey(a)));
  if (stattoGameId) {
    const g = games.find(x => x.id === stattoGameId);
    if (g) return stattoEditor(g);
    stattoGameId = null;
  }
  const rows = games.map(g => {
    const b = g.scores?.bibs, n = g.scores?.nonbibs;
    const hasScore = Number.isFinite(b) && Number.isFinite(n);
    const scorers = logic.gameScorers(g).reduce((s, [, v]) => s + v, 0);
    return `<a class="hist-row" role="button" tabindex="0" onclick="selectStattoGame('${g.id}')">
      <div class="hist-main"><div class="hist-date">${esc(gameLabel(g))}</div>
        <div class="hist-sub">${scorers ? `${scorers} goal${scorers === 1 ? '' : 's'} logged` : 'no scorers yet'}</div></div>
      <div class="hist-score">${hasScore ? `${b}<span>–</span>${n}` : '<span class="tdash">—</span>'}</div>
      <div class="hist-res">edit ›</div>
    </a>`;
  }).join('');
  return `<div class="card">
      <h2>${ICON('icon-chart', 'head-ico')}Match records</h2>
      <p class="hint">Tap a game to correct the score and log who scored, plus assists and the full stat set, and add highlight links.</p>
      <div class="hist-list">${rows || '<div class="empty">No completed games yet.</div>'}</div>
    </div>
    ${importCard(games)}
    ${roles.secured ? '' : '<div class="card"><button class="btn-ghost" onclick="stattoLogout()">Lock Statto</button></div>'}`;
}

// Spreadsheet importer: paste a Google Sheet link (or the data itself), preview
// what matches the roster + fixtures, then apply. Columns are matched by header
// name, so any layout with a Player column and stat columns works.
function importCard(games) {
  const stats = logic.STATS.map(s => s.label).slice(0, 6).join(', ');
  const d = importDraft || {};
  const gameOpts = games.map(g => `<option value="${g.id}"${d.targetGameId === g.id ? ' selected' : ''}>${esc(gameLabel(g) || g.id)}</option>`).join('');
  const preview = d.resolved ? importPreview(d.resolved) : '';
  return `<div class="card">
    <h2>Import from a spreadsheet</h2>
    <p class="hint">Fill in a sheet — one row per player — then paste its <b>Google Sheet link</b> or the data itself. Columns are matched by name, so any layout works: a <b>Player</b> column plus any of ${esc(stats)}… and <b>Rating</b>, <b>MOTM</b>, <b>Own goals</b>. Add a <b>Date</b> column to fill several games at once.</p>
    <div class="btn-row" style="margin-bottom:6px">
      <button class="btn-ghost" onclick="copyTemplate()">Copy template</button>
      <label class="btn btn-ghost file-btn">Upload CSV<input type="file" accept=".csv,.tsv,.txt,text/csv" onchange="importFile(event)" hidden /></label>
    </div>
    <div class="btn-row" style="margin-bottom:6px">
      <button class="btn-ghost" onclick="importPerf()">Load the 2 historic matches</button>
    </div>
    <label class="field">Which game? (for sheets with no Date column)</label>
    <select id="impTarget">${gameOpts}</select>
    <label class="field">Google Sheet link</label>
    <input id="impUrl" type="url" inputmode="url" value="${esc(d.url || '')}" placeholder="https://docs.google.com/spreadsheets/d/…" />
    <p class="small" style="margin:2px 0 0">The sheet must be shared so <b>anyone with the link can view</b> (or File → Share → Publish to web → CSV).</p>
    <label class="field">…or paste the sheet (copy the cells, or CSV/TSV)</label>
    <textarea id="impText" class="hl-input" rows="4" placeholder="Player, Goals, Assists, Rating, MOTM&#10;Faisal, 2, 1, 4, yes">${esc(d.text || '')}</textarea>
    <div class="btn-row mt">
      <button class="btn-ghost" onclick="importFetch()">Fetch link</button>
      <button class="btn-primary" onclick="importPreviewNow()">Preview</button>
    </div>
    ${preview}
  </div>`;
}

// Render the preview of a resolved import with an Apply button.
function importPreview(res) {
  const s = res.summary;
  const games = s.games.map(g => `<li><b>${esc(g.label)}</b> — ${g.players} player${g.players === 1 ? '' : 's'}${g.motm ? ` · ${g.motm} MOTM` : ''}</li>`).join('');
  const warn = [];
  if (s.needTarget) warn.push('Some rows had no Date and no game was selected.');
  if (s.unmatchedNames.length) warn.push(`Couldn’t match ${s.unmatchedNames.length} name${s.unmatchedNames.length === 1 ? '' : 's'}: ${s.unmatchedNames.map(esc).join(', ')}. Check the spelling matches the roster.`);
  if (s.unmatchedDates.length) warn.push(`No fixture for date${s.unmatchedDates.length === 1 ? '' : 's'}: ${s.unmatchedDates.map(esc).join(', ')}.`);
  for (const w of s.warnings) warn.push(w);
  const canApply = s.matched > 0 && s.games.length > 0;
  return `<div class="import-preview">
    <div class="section-title">Preview</div>
    ${s.matched ? `<p class="small">Matched <b>${s.matched}</b> row${s.matched === 1 ? '' : 's'} across ${s.games.length} game${s.games.length === 1 ? '' : 's'}:</p><ul class="imp-list">${games}</ul>` : '<p class="small">Nothing matched yet.</p>'}
    ${warn.length ? `<div class="imp-warn">${warn.map(w => `<p>⚠︎ ${w}</p>`).join('')}</div>` : ''}
    ${canApply ? `<button class="btn-primary mt" onclick="importApply()">Apply to ${s.games.length} game${s.games.length === 1 ? '' : 's'}</button>` : ''}
  </div>`;
}

// Per-player stat entry. Goals + assists are always shown; "+ more" reveals the
// rest (saves, shots, tackles…). Realistically only goals get filled most weeks.
function statPlayerRow(g, id) {
  const p = state.playersById[id];
  const st = (g.stats && g.stats[id]) || {};
  // Goals fall back to the legacy goals map so existing records pre-fill.
  const val = k => {
    if (k === 'g' && st.g == null && g.goals && g.goals[id] != null) return g.goals[id];
    return st[k] != null ? st[k] : '';
  };
  const input = k => `<input class="stat-in" id="st-${id}-${k}" type="number" min="0" inputmode="numeric" value="${val(k)}" placeholder="0" />`;
  const quick = logic.STATS.filter(s => s.key === 'g' || s.key === 'a');
  const rest = logic.STATS.filter(s => s.key !== 'g' && s.key !== 'a');
  const motm = logic.isMotm(g, id);
  const sr = g.stattoRatings ? Number(g.stattoRatings[id]) || 0 : 0;
  return `<div class="stat-player">
    <div class="sp-head">
      <span class="sp-name">${esc(p ? p.name : '—')}</span>
      <button type="button" class="motm-toggle${motm ? ' on' : ''}" id="motm-${id}" data-on="${motm ? '1' : ''}" onclick="toggleMotm('${id}')" title="Man of the match">★ MOTM</button>
      <span class="sp-quick">${quick.map(s => `<label>${s.short}${input(s.key)}</label>`).join('')}</span>
      <button type="button" class="sp-more" onclick="toggleMore('${id}')">+ more</button>
    </div>
    <div class="sp-rest" id="rest-${id}" hidden>
      <label class="sp-rate"><span>Your rating</span>${starInput('sr-' + id, sr, 'pickStar')}</label>
      ${rest.map(s => `<label class="sp-stat"><span>${esc(s.label)}</span>${input(s.key)}</label>`).join('')}
    </div>
  </div>`;
}

function stattoEditor(g) {
  const b = g.scores?.bibs, n = g.scores?.nonbibs;
  // Single full-width column, grouped by team — so a player's "+ more" panel
  // pushes the rows below it down instead of overlapping the other column.
  const teamStats = (ids, label, cls) => `
      <div class="team-head ${cls} stat-team-head">${bibIcon(cls)}<span class="th-label">${label}</span></div>
      ${(ids || []).map(id => statPlayerRow(g, id)).join('') || '<div class="empty">—</div>'}`;
  // Own-goals sub-panel (near the score): who put it in their own net.
  const ogVal = id => (g.ownGoals && g.ownGoals[id] != null) ? g.ownGoals[id] : '';
  const ogTeam = (ids, label, cls) => `
      <div class="team-head ${cls} stat-team-head">${bibIcon(cls)}<span class="th-label">${label}</span></div>
      ${(ids || []).map(id => `<div class="goal-row"><span class="goal-name">${esc(state.playersById[id]?.name || '—')}</span>
        <input class="stat-in" id="og-${id}" type="number" min="0" inputmode="numeric" value="${ogVal(id)}" placeholder="0" /></div>`).join('') || '<div class="empty">—</div>'}`;
  const hasOg = g.ownGoals && Object.values(g.ownGoals).some(v => Number(v) > 0);
  return `<div class="card">
    <button class="back-link" onclick="stattoBack()">← All games</button>
    <h2>${esc(gameLabel(g))}</h2>
    <div class="section-title">Score</div>
    <div class="btn-row">
      <div><label class="field">Bibs</label><input id="ssBibs" type="number" inputmode="numeric" value="${Number.isFinite(b) ? b : ''}" placeholder="0" /></div>
      <div><label class="field">Non-bibs</label><input id="ssNon" type="number" inputmode="numeric" value="${Number.isFinite(n) ? n : ''}" placeholder="0" /></div>
    </div>
    <button type="button" class="og-toggle" onclick="toggleOgSection()">${ICON('icon-own-goal', 'inline-ico')} Log an own goal</button>
    <div class="og-section" id="ogSection"${hasOg ? '' : ' hidden'}>
      <p class="hint">Whose own goal? It counts on the scoreline but isn't logged as their goal.</p>
      <div class="stat-list">${ogTeam(g.teams?.bibs, 'Bibs', 'bibs')}${ogTeam(g.teams?.nonbibs, 'Non-bibs', 'nonbibs')}</div>
    </div>
    <div class="section-title">Player stats &amp; ratings</div>
    <p class="hint" style="margin-top:-2px">Goals &amp; assists per player — leave blank for none. Tap <b>★ MOTM</b> to name a man of the match (any number, either team). Tap <b>+ more</b> for your rating and the full stat set.</p>
    <div class="stat-list">${teamStats(g.teams?.bibs, 'Bibs', 'bibs')}${teamStats(g.teams?.nonbibs, 'Non-bibs', 'nonbibs')}</div>
    ${highlightsFields(g)}
    <button class="btn-primary mt" onclick="saveStattoGame('${g.id}')">Save record</button>
  </div>`;
}

// Highlights entry (YouTube links + a note), shared by Statto and Organiser.
function highlightsFields(g) {
  const h = g.highlights || {};
  return `<div class="section-title">Highlights</div>
    <p class="hint" style="margin-top:-2px">Paste YouTube links, one per line — they appear on the game's History page.</p>
    <textarea id="hlVids" class="hl-input" rows="2" placeholder="https://youtu.be/…">${esc((h.videos || []).join('\n'))}</textarea>
    <label class="field">Match note (optional)</label>
    <textarea id="hlNote" class="hl-input" rows="2" placeholder="End-to-end stuff — Bibs edged it late on.">${esc(h.note || '')}</textarea>`;
}
// Read the highlights fields back into a record, preserving any committed clips.
function readHighlights(g) {
  const vEl = document.getElementById('hlVids');
  const nEl = document.getElementById('hlNote');
  if (!vEl && !nEl) return undefined; // fields not on screen — don't touch
  const videos = vEl ? vEl.value.split('\n').map(s => s.trim()).filter(Boolean) : ((g.highlights || {}).videos || []);
  const note = nEl ? nEl.value.trim() : ((g.highlights || {}).note || '');
  const clips = (g.highlights || {}).clips || [];
  const out = {};
  if (videos.length) out.videos = videos;
  if (clips.length) out.clips = clips;
  if (note) out.note = note;
  return Object.keys(out).length ? out : null;
}

// ---- render ---------------------------------------------------------------
const SCREENS = {
  week: weekScreen, join: joinScreen, history: historyScreen, game: gameDetailScreen,
  table: tableScreen, performances: performancesScreen, chemistry: chemistryScreen, profile: playerProfileScreen,
  you: youScreen, rules: rulesScreen, admin: adminScreen, statto: stattoScreen
};
function render() {
  if (!state) return;
  renderTopbar();
  const screen = SCREENS[tab] || weekScreen;
  $app.innerHTML = offlineBanner() + demoBanner() + `<main>${screen()}</main>` + proofModal();
  maybeAutoWrapped();
  maybePostGame();
}

// ---- after the game: rate yourself and log your goals -------------------------
// Uber-style: next time someone who played opens the app after the result's in,
// a sheet asks for a star rating plus goals and assists, saved in one tap.
// Skipping takes a second "are you sure?". Saved goals feed the score and stats
// exactly as from My games.
let postGame = null; // { game, rating, g, a, confirmSkip, saving }
let postGameShown = new Set(); // asked about this visit (don't re-pop after closing)
const postGameSkipKey = (pid, gid) => `tntf.postGameSkip.${pid}.${gid}`;
function maybePostGame() {
  if (postGame || wrapped || !state?.me || !history || tab === 'admin' || tab === 'statto') return;
  const me = state.me;
  const g = logic.postGamePrompt(history, me.id, me.postGameSkipped || {});
  if (!g || postGameShown.has(g.id) || lsGet(postGameSkipKey(me.id, g.id))) return;
  postGameShown.add(g.id);
  const line = logic.playerLine(g, me.id);
  postGame = { game: g, rating: 0, g: line.g || 0, a: line.a || 0, official: line.source === 'official', confirmSkip: false, saving: false };
  renderPostGame();
}
function renderPostGame() {
  let el = document.getElementById('postgame');
  if (!postGame) { if (el) el.remove(); document.body.classList.remove('pg-open'); return; }
  // Build the overlay and sheet once (so the slide-up plays only on opening),
  // then just refresh what's inside on each tap.
  if (!el) {
    el = document.createElement('div'); el.id = 'postgame'; el.className = 'pg-wrap';
    el.setAttribute('role', 'dialog'); el.setAttribute('aria-modal', 'true'); el.setAttribute('aria-label', 'Rate your game');
    el.innerHTML = '<div class="pg-sheet"></div>';
    document.body.appendChild(el);
  }
  document.body.classList.add('pg-open');
  const { game: g, rating, confirmSkip, saving } = postGame;
  const me = state.me.id;
  const side = (g.teams.bibs || []).includes(me) ? 'bibs' : 'nonbibs';
  const b = g.scores?.bibs, n = g.scores?.nonbibs;
  const hasScore = Number.isFinite(Number(b)) && Number.isFinite(Number(n));
  const mine = side === 'bibs' ? b : n, theirs = side === 'bibs' ? n : b;
  const res = hasScore ? (mine > theirs ? 'You won' : mine < theirs ? 'You lost' : 'A draw') : '';
  const step = (key, label) => `<div class="pg-step"><span class="pg-step-l">${label}</span>
      <button type="button" class="pg-btn" aria-label="One fewer ${label.toLowerCase()}" onclick="pgStep('${key}',-1)" ${postGame[key] <= 0 ? 'disabled' : ''}>−</button>
      <span class="pg-num" aria-live="polite">${postGame[key]}</span>
      <button type="button" class="pg-btn" aria-label="One more ${label.toLowerCase().replace(/s$/, '')}" onclick="pgStep('${key}',1)">+</button></div>`;
  el.querySelector('.pg-sheet').innerHTML = `${confirmSkip ? `
      <h2>Skip rating this game?</h2>
      <p class="hint">Your rating and goals keep the stats — and the score — right, and it only takes a few seconds. If you skip, we won't ask about this game again (you can still add them later under You → My games).</p>
      <div class="pg-actions">
        <button type="button" class="btn-primary" onclick="pgBack()">Go back and rate</button>
        <button type="button" class="btn-ghost" onclick="pgSkipConfirmed()">Yes, skip this game</button>
      </div>` : `
      <div class="pg-kicker">${esc(gameLabel(g))}</div>
      <h2>How did you play?</h2>
      ${hasScore ? `<p class="hint pg-score">${res} · Bibs ${b}–${n} Non-bibs · you were ${side === 'bibs' ? 'Bibs' : 'Non-bibs'}</p>` : ''}
      <div class="pg-stars" role="radiogroup" aria-label="Your rating">${[1, 2, 3, 4, 5].map(i =>
        `<button type="button" role="radio" aria-checked="${rating === i}" aria-label="${i} star${i > 1 ? 's' : ''}" class="pg-star${i <= rating ? ' on' : ''}" onclick="pgRate(${i})">★</button>`).join('')}</div>
      <p class="small pg-hint">${rating ? ['', 'Tough night', 'Not my best', 'Decent', 'Good game', 'Top game'][rating] : 'Tap a star'}</p>
      ${step('g', 'Goals')}
      ${step('a', 'Assists')}
      ${postGame.official ? '<p class="small">The Statto has logged your goals for this game — theirs count if they differ.</p>' : ''}
      <div class="pg-actions">
        <button type="button" class="btn-primary" onclick="pgSave()" ${!rating || saving ? 'disabled' : ''}>${saving ? 'Saving…' : rating ? 'Save' : 'Pick a star rating to save'}</button>
        <button type="button" class="pg-skip" onclick="pgSkip()">Skip</button>
      </div>`}`;
}
window.pgRate = i => { if (!postGame) return; postGame.rating = postGame.rating === i ? 0 : i; renderPostGame(); };
window.pgStep = (key, d) => { if (!postGame) return; postGame[key] = logic.cleanSelfStat(postGame[key] + d); renderPostGame(); };
window.pgSkip = () => { if (!postGame) return; postGame.confirmSkip = true; renderPostGame(); };
window.pgBack = () => { if (!postGame) return; postGame.confirmSkip = false; renderPostGame(); };
window.pgSkipConfirmed = async () => {
  if (!postGame) return;
  const gid = postGame.game.id, pid = state.me.id;
  lsSet(postGameSkipKey(pid, gid), '1');
  postGame = null; renderPostGame();
  db.setPostGameSkipped(pid, gid).catch(() => {});
  toast('Skipped — you can still add it under You → My games');
};
window.pgSave = async () => {
  if (!postGame || !postGame.rating || postGame.saving) return;
  const { game, rating, g: goals, a: assists } = postGame;
  postGame.saving = true; renderPostGame();
  try {
    await db.setSelfRating(game.id, state.me.id, rating);
    const written = await db.saveSelfStats(game.id, state.me.id, { g: goals, a: assists });
    const h = (history || []).find(x => x.id === game.id);
    if (h) { Object.assign(h, written); h.selfRatings = { ...(h.selfRatings || {}), [state.me.id]: rating }; }
    history = history.slice();
    postGame = null; renderPostGame(); render();
    toast(`Thanks — ${rating}★${goals ? `, ${goals} goal${goals === 1 ? '' : 's'}` : ''}${assists ? `, ${assists} assist${assists === 1 ? '' : 's'}` : ''} saved`);
  } catch (e) { postGame.saving = false; renderPostGame(); toast(e.message, true); }
};
document.addEventListener('keydown', e => { if (postGame && e.key === 'Escape') window.pgSkip(); });

// ---- TNTF Wrapped ------------------------------------------------------------
// A Spotify-style story of each player's year: full-screen slides that move on
// by themselves (or tap right / left), with Skip on every one. It pops up once
// by itself in December and January; after that it's on the You page. It lives
// in its own element on <body>, so the app re-rendering underneath (live
// sign-ups and so on) doesn't restart a slide.
const WRAPPED_SLIDE_MS = 7000;
let wrapped = null; // { slides, i, timer, year }
const wrappedSeenKey = year => `tntf.wrapped.${year}.${state?.me?.id || ''}`;
function myWrapped(year = logic.wrappedYear()) {
  if (!state?.me || !history) return null;
  const c = getChemistry();
  const dream = c && c.squads && c.squads[0] ? c.squads[0].squad : [];
  return logic.wrappedStats(state.me.id, history, state.playersById, year, { dreamTeam: dream });
}
function maybeAutoWrapped() {
  if (wrapped || !state?.me || !logic.wrappedSeason() || tab === 'admin' || tab === 'statto') return;
  const year = logic.wrappedYear();
  if (lsGet(wrappedSeenKey(year)) || state.me.wrappedSeen?.[year]) return;
  if (history === null) { ensureHistory(); return; } // re-renders when loaded
  if (myWrapped(year)) openWrapped(year);
}
const wFirst = name => String(name || '').trim().split(/\s+/)[0];
const wName = id => esc(shortName(id, 'first'));
const wDate = g => esc(logic.gameDateLabel(g, state.config).replace(/ \d{4}$/, ''));
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
function wrappedSlides(w) {
  const S = [];
  const slide = (theme, html) => S.push({ theme, html });
  slide('green', `<div class="w-kicker">TNTF Wrapped</div><div class="w-huge">${w.year}</div>
    <p class="w-lead">${esc(wFirst(w.name))}, here's your year of Tuesday nights.</p><p class="w-small">Tap to go on →</p>`);
  const rank = w.appsRank === 1 ? 'Nobody turned up more. Legend.' : w.appsRank <= 5 ? `Only ${w.appsRank - 1} ${w.appsRank === 2 ? 'player' : 'players'} turned up more.` : '';
  slide('ink', `<div class="w-kicker">You turned up</div><div class="w-huge">${w.played}</div><div class="w-unit">${w.played === 1 ? 'time' : 'times'}</div>
    <p class="w-lead">${w.attendancePct >= 50 ? `That's ${w.attendancePct}% of the ${w.clubGames} games we played — about` : 'About'} ${(w.played * 60).toLocaleString('en-GB')} minutes on the pitch.</p>
    ${rank ? `<p class="w-lead"><b>${rank}</b></p>` : ''}
    ${w.busiestMonth && w.busiestMonth.games > 1 ? `<p class="w-small">Busiest month: ${MONTHS[w.busiestMonth.month]} (${w.busiestMonth.games} games).</p>` : ''}`);
  if (w.decided) {
    const r = w.record;
    const lucky = w.luckySide ? `<p class="w-small">Lucky colours: <b>${w.luckySide === 'bibs' ? 'bibs' : 'non-bibs'}</b> — ${w.side[w.luckySide].w} wins in ${w.side[w.luckySide].n} games.</p>` : '';
    slide('amber', `<div class="w-kicker">Your record</div><div class="w-huge">${r.w}</div><div class="w-unit">${r.w === 1 ? 'win' : 'wins'}</div>
      <p class="w-lead">${r.d} ${r.d === 1 ? 'draw' : 'draws'}, ${r.l} ${r.l === 1 ? 'loss' : 'losses'} — you won ${w.winPct}% of your games.</p>${lucky}`);
  }
  if (w.logged && (w.goals || w.assists)) {
    const lead = w.goals ? [w.goals, w.goals === 1 ? 'goal' : 'goals'] : [w.assists, w.assists === 1 ? 'assist' : 'assists'];
    slide('red', `<div class="w-kicker">${w.goals ? 'In front of goal' : 'The provider'}</div><div class="w-huge">${lead[0]}</div><div class="w-unit">${lead[1]}</div>
      ${w.goals && w.assists ? `<p class="w-lead">…and ${w.assists} ${w.assists === 1 ? 'assist' : 'assists'}.</p>` : ''}
      ${w.bestGoals && w.bestGoals.goals > 1 ? `<p class="w-lead">Best night: <b>${w.bestGoals.goals} goals</b> on ${wDate(w.bestGoals.game)}.</p>` : ''}
      ${w.motm ? `<p class="w-lead">Man of the match ${w.motm === 1 ? 'once' : `${w.motm} times`}.</p>` : ''}
      <p class="w-small">From the ${w.logged} ${w.logged === 1 ? 'game' : 'games'} where goals were logged.</p>`);
  } else if (w.motm) {
    slide('red', `<div class="w-kicker">Man of the match</div><div class="w-huge">${w.motm}×</div><p class="w-lead">Not bad at all.</p>`);
  }
  if (w.bestWinRun >= 2 || w.bestAttRun >= 3) {
    slide('blue', `<div class="w-kicker">On a roll</div>
      ${w.bestWinRun >= 2 ? `<div class="w-big">${w.bestWinRun} wins in a row</div><p class="w-lead">Your longest winning run.</p>` : ''}
      ${w.bestAttRun >= 3 ? `<div class="w-big">${w.bestAttRun} games straight</div><p class="w-lead">Your longest run without missing a Tuesday.</p>` : ''}`);
  }
  if (w.sidekick) {
    const wp = w.winningPartner && w.winningPartner.id !== w.sidekick.id ? w.winningPartner : null;
    slide('green', `<div class="w-kicker">Your partner in crime</div><div class="w-big">${wName(w.sidekick.id)}</div>
      <p class="w-lead">${w.sidekick.n} games on the same side${w.sidekick.w ? ` — and ${w.sidekick.w} ${w.sidekick.w === 1 ? 'win' : 'wins'} together` : ''}.</p>
      ${wp ? `<p class="w-lead">Best results with <b>${wName(wp.id)}</b>: won ${wp.w} of ${wp.n} together.</p>` : ''}`);
  }
  if (w.nemesis) {
    const fav = w.favourite && w.favourite.id !== w.nemesis.id ? w.favourite : null;
    slide('ink', `<div class="w-kicker">Your nemesis</div><div class="w-big">${wName(w.nemesis.id)}</div>
      <p class="w-lead">Beat you ${w.nemesis.l} ${w.nemesis.l === 1 ? 'time' : 'times'} in ${w.nemesis.n} games against each other.</p>
      ${fav ? `<p class="w-lead">…but you had the better of <b>${wName(fav.id)}</b>: ${fav.w} ${fav.w === 1 ? 'win' : 'wins'} against them.</p>` : '<p class="w-small">Revenge in the new year?</p>'}`);
  }
  if (w.biggestWin) {
    slide('amber', `<div class="w-kicker">Your biggest win</div><div class="w-huge">${w.biggestWin.gf}–${w.biggestWin.ga}</div>
      <p class="w-lead">On ${wDate(w.biggestWin.game)}. A night to remember.</p>`);
  }
  if (w.inDreamTeam) {
    slide('green', `<div class="w-kicker">And finally…</div><div class="w-big">You made the Dream team</div>
      <p class="w-lead">On the numbers, you're in the best seven at TNTF. See it on the Dream team page.</p>`);
  }
  const tiles = [[w.played, 'games'], [w.record.w, 'wins'], ...(w.logged && w.goals ? [[w.goals, 'goals']] : []), [`${w.winPct}%`, 'won'], ...(w.sidekick ? [[wName(w.sidekick.id), 'partner in crime']] : [])];
  slide('ink final', `<div class="w-kicker">${esc(wFirst(w.name))}'s ${w.year} at TNTF</div>
    <div class="w-tiles">${tiles.map(([n, l]) => `<div class="w-tile"><div class="w-tile-n">${n}</div><div class="w-tile-l">${l}</div></div>`).join('')}</div>
    <div class="w-actions">
      <button type="button" class="w-btn" onclick="event.stopPropagation();shareWrapped()">Share</button>
      <button type="button" class="w-btn ghost" onclick="event.stopPropagation();wrappedGo(0)">Watch again</button>
      <button type="button" class="w-btn ghost" onclick="event.stopPropagation();closeWrapped()">Done</button>
    </div>
    <p class="w-small">You can watch it again any time from the You page.</p>`);
  return S;
}
function openWrapped(year = logic.wrappedYear()) {
  const w = myWrapped(year);
  if (!w) return toast('No games for you that year yet', true);
  lsSet(wrappedSeenKey(year), '1'); // seen once it's opened, even if skipped
  if (state.me && !state.me.wrappedSeen?.[year]) db.setWrappedSeen(state.me.id, year).catch(() => {}); // …on every device
  wrapped = { w, slides: wrappedSlides(w), i: 0, timer: null };
  renderWrapped();
}
function renderWrapped() {
  let el = document.getElementById('wrapped');
  if (!wrapped) { if (el) el.remove(); document.body.classList.remove('w-open'); return; }
  if (!el) { el = document.createElement('div'); el.id = 'wrapped'; document.body.appendChild(el); }
  document.body.classList.add('w-open');
  const { slides, i } = wrapped, s = slides[i], last = i === slides.length - 1;
  el.className = `w-wrap w-${s.theme.split(' ')[0]}`;
  el.setAttribute('role', 'dialog'); el.setAttribute('aria-modal', 'true'); el.setAttribute('aria-label', `TNTF Wrapped ${wrapped.w.year}`);
  el.innerHTML = `<div class="w-bars">${slides.map((_, k) => `<span class="w-bar${k < i ? ' done' : ''}"><i${k === i && !last ? ` style="animation-duration:${WRAPPED_SLIDE_MS}ms"` : ''}${k === i ? ' class="run"' : ''}></i></span>`).join('')}</div>
    <button type="button" class="w-skip" onclick="closeWrapped()">${last ? 'Close' : 'Skip'} ✕</button>
    <div class="w-tap w-prev" onclick="wrappedGo(${i - 1})" aria-label="Back"></div>
    <div class="w-tap w-next" onclick="wrappedGo(${i + 1})" aria-label="Next"></div>
    <div class="w-slide" aria-live="polite">${s.html}</div>`;
  clearTimeout(wrapped.timer);
  if (!last) wrapped.timer = setTimeout(() => window.wrappedGo(wrapped.i + 1), WRAPPED_SLIDE_MS);
}
window.wrappedGo = i => { if (!wrapped) return; wrapped.i = Math.max(0, Math.min(wrapped.slides.length - 1, i)); renderWrapped(); };
window.closeWrapped = () => { if (wrapped) clearTimeout(wrapped.timer); wrapped = null; renderWrapped(); maybePostGame(); };
window.openWrapped = year => { if (history === null) { ensureHistory(); return toast('Loading your year — tap again in a moment'); } openWrapped(year); };
window.shareWrapped = async () => {
  if (!wrapped) return;
  const w = wrapped.w;
  const text = `My TNTF ${w.year}: ${w.played} games, ${w.record.w} wins${w.logged && w.goals ? `, ${w.goals} goals` : ''}${w.sidekick ? `, partner in crime ${shortName(w.sidekick.id, 'first')}` : ''}. ⚽`;
  try {
    if (navigator.share) { await navigator.share({ text, url: location.href.split('#')[0] }); return; }
    await navigator.clipboard.writeText(text); toast('Copied — paste it in the group');
  } catch { /* cancelled */ }
};
document.addEventListener('keydown', e => {
  if (!wrapped) return;
  if (e.key === 'Escape') window.closeWrapped();
  else if (e.key === 'ArrowRight' || e.key === ' ') window.wrappedGo(wrapped.i + 1);
  else if (e.key === 'ArrowLeft') window.wrappedGo(wrapped.i - 1);
});
// You page: replay this year's (or last year's) Wrapped.
function wrappedCard() {
  if (!history) return '';
  const year = logic.wrappedYear();
  if (!myWrapped(year)) return '';
  return `<div class="card wrapped-card">
    <div class="wrapped-card-row"><div><div class="w-card-kicker">TNTF Wrapped</div><h2>Your ${year}</h2>
      <p class="hint" style="margin:2px 0 0">Your year of Tuesday nights — games, wins, goals, partner in crime and more.</p></div>
      <button class="btn-primary" onclick="openWrapped(${year})">Play ▶</button></div>
  </div>`;
}

// Full-screen viewer for one player's proof of payment (player or organiser).
// The image is only ever a validated raster data URL (logic.isProofDataUrl),
// so it can't smuggle markup into the attribute.
function proofModal() {
  if (!proofView) return '';
  const v = proofView;
  let body;
  if (v.loading) body = '<p class="hint">Loading…</p>';
  else if (v.error) body = `<p class="hint">${esc(v.error)}</p>`;
  else if (!v.record || !logic.isProofDataUrl(v.record.image)) body = '<p class="hint">No proof on file for this game.</p>';
  else body = `<img class="proof-img" src="${v.record.image}" alt="Proof of payment from ${esc(v.name)}" />
      <p class="small">Uploaded ${esc(fmtShortTime(v.record.uploadedAt))} · deleted automatically ${logic.PROOF_RETENTION_DAYS} days after upload</p>`;
  return `<div class="proof-overlay" onclick="if (event.target === this) closeProof()" role="dialog" aria-modal="true" aria-label="Proof of payment from ${esc(v.name)}">
    <div class="proof-sheet">
      <div class="proof-head"><h2>${esc(v.name)} — proof of payment</h2><button class="btn-ghost pay-btn" onclick="closeProof()">Close</button></div>
      ${body}
    </div>
  </div>`;
}

// Load completed-game history once — used by Table (form) and You (analytics).
async function ensureHistory() {
  if (history !== null) return;
  history = [];
  try {
    history = await db.loadHistory();
    // Guests are stored only on match records. Hydrate their display records for
    // history and stat views without adding them to the live roster or table.
    if (state) for (const game of history) {
      for (const [id, guest] of Object.entries(game.guests || {})) {
        if (!state.playersById[id]) state.playersById[id] = { id, name: typeof guest === 'string' ? guest : guest?.name, guest: true, loyalty: 0, gamesPlayed: 0, dropouts: 0 };
      }
    }
    render();
  } catch (e) { console.error(e); }
}

// Per-player analytics, computed once per history change. `history` is a brand-new
// array on every load and null on every invalidation, so its reference is a
// perfect cache key — screens read O(1) lookups instead of re-crunching history
// on every render/sort.
function getStatsIndex() {
  if (!history || !state) return null;
  if (statsIndexFor !== history) {
    statsIndex = logic.buildStatsIndex(history, state.playersById);
    statsIndexFor = history;
  }
  return statsIndex;
}
// The same, for one format only ('5' or '7-8') — Table and Performances.
const formatIndexes = new Map(); let formatIndexesFor = null;
function getFormatIndex(format) {
  if (!format || format === 'all') return getStatsIndex();
  if (!history || !state) return null;
  if (formatIndexesFor !== history) { formatIndexes.clear(); formatIndexesFor = history; }
  if (!formatIndexes.has(format)) formatIndexes.set(format, logic.buildStatsIndex(logic.gamesOfFormat(history, format), state.playersById));
  return formatIndexes.get(format);
}
// Performances by season: this calendar year by default (a fresh start each
// January), any earlier year, or all time. Not remembered — it always opens on
// the current year.
let perfYear = new Date().getFullYear();
const perfIndexes = new Map(); let perfIndexesFor = null;
function getPerfIndex(year, format) {
  if (year === 'all') return getFormatIndex(format);
  if (!history || !state) return null;
  if (perfIndexesFor !== history) { perfIndexes.clear(); perfIndexesFor = history; }
  const key = `${year}|${format}`;
  if (!perfIndexes.has(key)) perfIndexes.set(key, logic.buildStatsIndex(logic.gamesOfFormat(logic.gamesOfYear(history, year), format), state.playersById));
  return perfIndexes.get(key);
}
window.setPerfYear = y => { perfYear = y === 'all' ? 'all' : Number(y); render(); };
function seasonSwitch() {
  const played = (history || []).filter(g => g.status === 'completed');
  const years = logic.seasonYears(played);
  const n = y => logic.gamesOfFormat(logic.gamesOfYear(played, y), statsFormat).length;
  return `<div class="aside-row fmt-switch season-switch" role="tablist" aria-label="Season">${[...years, 'all'].map(y =>
    `<button type="button" role="tab" aria-selected="${perfYear === y}" class="aside-btn${perfYear === y ? ' on' : ''}" onclick="setPerfYear('${y}')">${y === 'all' ? 'All time' : y} <span class="fmt-n">${n(y)}</span></button>`).join('')}</div>`;
}

// Which format the Table and Performances show — remembered on this device.
let statsFormat = (() => { try { const v = localStorage.getItem('tntf.statsFormat'); return logic.GAME_FORMATS.some(([k]) => k === v) ? v : 'all'; } catch { return 'all'; } })();
window.setStatsFormat = f => { statsFormat = f; try { localStorage.setItem('tntf.statsFormat', f); } catch { /* fine */ } render(); };
function formatSwitch(year = 'all') {
  const played = logic.gamesOfYear((history || []).filter(g => g.status === 'completed'), year);
  const counts = Object.fromEntries(logic.GAME_FORMATS.map(([k]) => [k, logic.gamesOfFormat(played, k).length]));
  return `<div class="aside-row fmt-switch" role="tablist" aria-label="Which games">${logic.GAME_FORMATS.map(([k, l]) =>
    `<button type="button" role="tab" aria-selected="${statsFormat === k}" class="aside-btn${statsFormat === k ? ' on' : ''}" onclick="setStatsFormat('${k}')">${l} <span class="fmt-n">${counts[k]}</span></button>`).join('')}</div>`;
}

// ---- actions --------------------------------------------------------------
// Top-nav navigation is a fresh context — clears the back-button history.
window.go = t => { tab = t; menuOpen = false; pendingAction = null; navStack = []; if (t !== 'game') detailId = null; if (t === 'you') youTab = 'overview'; render(); window.scrollTo(0, 0); };
window.installAppNow = async () => {
  if (!installPromptEvent) return toast('Use your browser menu and choose Add to Home screen', true);
  try {
    installPromptEvent.prompt();
    await installPromptEvent.userChoice;
  } finally {
    installPromptEvent = null;
    render();
  }
};
window.shareTNTF = async () => {
  const share = { title: state?.config?.clubName || 'Tuesday Night Total Football', text: 'Join TNTF for the weekly game.', url: location.href };
  try {
    if (navigator.share) { await navigator.share(share); return; }
    await navigator.clipboard.writeText(share.url);
    toast('TNTF link copied');
  } catch (e) {
    if (e?.name !== 'AbortError') toast('Could not share the link', true);
  }
};
// Record the current view before drilling into a game or a player's profile.
function pushView() { navStack.push({ tab, detailId, profileId }); }
// Back button: return to wherever we came from (or This week as a fallback).
window.navBack = () => {
  const prev = navStack.pop();
  if (prev) { tab = prev.tab; detailId = prev.detailId; profileId = prev.profileId; }
  else { tab = 'week'; }
  menuOpen = false; render(); window.scrollTo(0, 0);
};
// Open any player's public profile from wherever their name appears.
window.viewPlayer = (id) => {
  if (!id) return;
  pushView(); profileId = id; tab = 'profile'; menuOpen = false;
  render(); window.scrollTo(0, 0);
};
// Tap a table heading to sort by it; tap the same one again to reverse.
window.sortTable = (key) => {
  if (tableSort.key === key) tableSort.dir = tableSort.dir === 'asc' ? 'desc' : 'asc';
  else tableSort = { key, dir: key === 'name' ? 'asc' : 'desc' };
  render();
};
window.sortPerf = (key) => {
  if (perfSort.key === key) perfSort.dir = perfSort.dir === 'asc' ? 'desc' : 'asc';
  else perfSort = { key, dir: key === 'name' ? 'asc' : 'desc' };
  render();
};
window.toggleMenu = () => { menuOpen = !menuOpen; render(); };
window.viewGame = id => {
  pushView(); detailId = id; tab = 'game'; menuOpen = false;
  const g = history && history.find(x => x.id === id);
  if (g) loadGameMedia(gameDateKey(g));
  render(); window.scrollTo(0, 0);
};

// demo-mode name pick
window.join = async () => {
  const name = document.getElementById('nameInput').value.trim();
  if (!name) return toast('Enter your name', true);
  try { LS.id = await db.upsertPlayer(name); buildView(); render(); toast(`Welcome, ${name}`); }
  catch (e) { toast(e.message, true); }
};
// cloud-mode: OAuth sign-in (Google etc.)
window.signIn = async (provider) => {
  try { await auth.signIn(provider); /* onChange handles the rest */ }
  catch (e) { toast(e.message || 'Sign-in failed', true); }
};
window.setAuthMode = (mode) => { authMode = mode; render(); };

// Friendly messages for the common Firebase Auth error codes.
function authErrorMessage(e) {
  switch (e.code) {
    case 'auth/email-already-in-use': return 'That email already has an account — try signing in.';
    case 'auth/invalid-email': return 'Enter a valid email address.';
    case 'auth/missing-password': return 'Enter a password.';
    case 'auth/weak-password': return 'Password should be at least 6 characters.';
    case 'auth/wrong-password':
    case 'auth/user-not-found':
    case 'auth/invalid-credential': return 'Wrong email or password.';
    case 'auth/too-many-requests': return 'Too many attempts — try again in a bit.';
    default: return e.message || 'Something went wrong.';
  }
}
window.emailSignUp = async () => {
  const name = document.getElementById('authName')?.value.trim();
  const email = document.getElementById('authEmail')?.value.trim();
  const password = document.getElementById('authPassword')?.value || '';
  if (!name) return toast('Enter your name', true);
  if (!email) return toast('Enter your email', true);
  if (password.length < 6) return toast('Password should be at least 6 characters', true);
  pendingName = name;
  try { await auth.signUpEmail(email, password, name); /* onChange handles the rest */ }
  catch (e) {
    pendingName = null;
    if (e.code === 'auth/email-already-in-use') { authMode = 'signin'; render(); }
    toast(authErrorMessage(e), true);
  }
};
window.emailSignIn = async () => {
  const email = document.getElementById('authEmail')?.value.trim();
  const password = document.getElementById('authPassword')?.value || '';
  if (!email) return toast('Enter your email', true);
  if (!password) return toast('Enter your password', true);
  try { await auth.signInEmail(email, password); }
  catch (e) { toast(authErrorMessage(e), true); }
};
window.resetPw = async () => {
  const email = document.getElementById('authEmail')?.value.trim();
  if (!email) return toast('Enter your email first, then tap reset', true);
  try { await auth.resetPassword(email); toast('Password reset link sent. Check your inbox.'); }
  catch (e) { toast(authErrorMessage(e), true); }
};
window.signOutUser = async () => { try { await auth.signOut(); LS.id = ''; toast('Signed out'); } catch (e) { toast(e.message, true); } };
window.forgetMe = () => { LS.id = ''; buildView(); render(); };

window.enablePushNow = async () => {
  try {
    const token = await enablePush();
    await db.savePushToken(state.me.id, token);
    localStorage.setItem('tntf.pushOn', '1');
    render(); toast('Push notifications on');
  } catch (e) { toast(e.message, true); }
};

function dataUrlFromBlob(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(new Error('Could not read the resized picture'));
    reader.readAsDataURL(blob);
  });
}
async function prepareProfilePhoto(file) {
  if (!file || !/^image\/(jpeg|png|webp)$/.test(file.type)) throw new Error('Choose a JPEG, PNG or WebP picture');
  if (file.size > 12 * 1024 * 1024) throw new Error('Choose a picture smaller than 12 MB');
  const sourceUrl = URL.createObjectURL(file);
  try {
    const image = await new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error('That picture could not be opened'));
      img.src = sourceUrl;
    });
    const side = Math.min(image.naturalWidth, image.naturalHeight);
    if (!side) throw new Error('That picture has no usable image data');
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 320;
    const context = canvas.getContext('2d');
    context.drawImage(image, (image.naturalWidth - side) / 2, (image.naturalHeight - side) / 2, side, side, 0, 0, 320, 320);
    for (const quality of [.84, .72, .60]) {
      const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', quality));
      if (!blob) continue;
      const dataUrl = await dataUrlFromBlob(blob);
      if (dataUrl.length <= 230000) return dataUrl;
    }
    throw new Error('That picture could not be made small enough. Try a different photo.');
  } finally {
    URL.revokeObjectURL(sourceUrl);
  }
}
window.profilePhotoSelected = async (event) => {
  const file = event.target.files?.[0];
  if (!file) return;
  try {
    toast('Preparing your picture…');
    profilePhotoDraft = await prepareProfilePhoto(file);
    render(); toast('Picture ready. Save profile to use it.');
  } catch (e) {
    event.target.value = '';
    toast(e.message, true);
  }
};
window.clearOwnProfilePhoto = () => { profilePhotoDraft = null; render(); };
// The You page is split into sections so it isn't one endless scroll: the
// headline numbers up front, then your games (to log goals and assists), the
// deeper stats, and settings. Same pill tabs as the Organiser area.
const YOU_TABS = [['overview', 'Overview'], ['games', 'My games'], ['stats', 'Stats'], ['settings', 'Settings']];
function youSubnav() {
  return `<div class="subnav fit" role="tablist" aria-label="Your page">${YOU_TABS.map(([k, l]) =>
    `<button type="button" role="tab" aria-selected="${youTab === k}" class="subnav-btn${youTab === k ? ' on' : ''}" onclick="setYouTab('${k}')">${l}</button>`).join('')}</div>`;
}
function youSection(me, { notif, account, finalAccountAction }) {
  const empty = msg => `<div class="card"><p class="hint" style="margin:0">${msg}</p></div>`;
  switch (youTab) {
    case 'games':
      return selfStatsCard(me) || empty(history ? 'Once you\'ve played a game, it shows up here so you can log your goals and assists.' : 'Loading your games…');
    case 'stats':
      return (formOverTimeCard(me) + playsWithCard(me, true) + upAgainstCard(me, true) + performanceStatsCard(me, true))
        || empty(history ? 'Your charts and head-to-heads appear once you\'ve played a few games with a recorded score.' : 'Loading your stats…');
    case 'settings':
      return `${notif}${account}${installScreen()}${finalAccountAction}`;
    default:
      return (wrappedCard() + formRecordCard(me) + recordStatsCard(me, true)) || empty('Your numbers appear here once you\'ve played a game.');
  }
}
window.setYouTab = (t) => { youTab = YOU_TABS.some(([k]) => k === t) ? t : 'overview'; render(); };

window.saveOwnProfile = async () => {
  if (!state?.me) return;
  const name = document.getElementById('profileName')?.value.trim().replace(/\s+/g, ' ') || '';
  if (name.length < 2) return toast('Use at least two characters for your display name', true);
  try {
    await db.updatePlayerProfile(state.me.id, {
      name,
      ...(profilePhotoDraft !== undefined ? { photoData: profilePhotoDraft, photoHidden: profilePhotoDraft === null } : {})
    });
    profilePhotoDraft = undefined;
    profileEditing = false;
    toast('Profile saved');
  } catch (e) { toast(e.message, true); }
};

// Two-tap confirm: first tap arms the confirmation, second tap does it.
window.askSignup = () => { pendingAction = 'in'; render(); };
window.askWithdraw = () => { pendingAction = 'out'; render(); };
window.cancelPending = () => { pendingAction = null; render(); };
window.signup = async () => {
  pendingAction = null;
  try { await db.signup(state.me.id, state.game.id); buildView(); render();
    toast(state.game?.me?.status === 'waitlist' ? "Added — you're on the waitlist" : "You're in ✅"); }
  catch (e) { toast(e.message, true); }
};
window.withdraw = async () => {
  pendingAction = null;
  try { const r = await db.withdraw(state.me.id, state.game.id);
    toast(r.penalty > 0 ? `Withdrawn · -${r.penalty} loyalty (${r.label})` : 'Withdrawn · no penalty'); }
  catch (e) { toast(e.message, true); }
};
window.markUnavailable = async () => {
  try { await db.setUnavailable(state.me.id, state.game.id, true); buildView(); render(); toast("Marked as out this week — thanks for letting us know"); }
  catch (e) { toast(e.message, true); }
};
window.clearUnavailable = async () => {
  try { await db.setUnavailable(state.me.id, state.game.id, false); buildView(); render(); toast('Back to undecided'); }
  catch (e) { toast(e.message, true); }
};
window.setFmtPref = async (pref) => {
  if (!state.me) return;
  const n = Number(pref);
  try { await db.setFormatPref(state.me.id, n); buildView(); render();
    toast(n === 7 || n === 8 ? `Preference saved: ${n}-a-side` : 'Preference cleared'); }
  catch (e) { toast(e.message, true); }
};

window.adminLogin = async () => {
  const pin = document.getElementById('pinInput').value;
  try { if (!(await db.checkPin(pin))) return toast('Wrong PIN', true);
    adminUnlocked = true; render(); toast('Unlocked'); }
  catch (e) { toast(e.message, true); }
};
window.adminLogout = () => { adminUnlocked = false; render(); toast('Logged out'); };

// ---- statto actions --------------------------------------------------------
window.stattoLogin = async () => {
  const pin = document.getElementById('stattoPin').value;
  try { if (!(await db.checkStattoPin(pin))) return toast('Wrong PIN', true); stattoUnlocked = true; render(); toast('Statto unlocked'); }
  catch (e) { toast(e.message, true); }
};
window.stattoLogout = () => { stattoUnlocked = false; stattoGameId = null; render(); toast('Statto locked'); };
window.selectStattoGame = (id) => { stattoGameId = id; render(); window.scrollTo(0, 0); };
window.stattoBack = () => { stattoGameId = null; render(); window.scrollTo(0, 0); };
window.toggleMore = (id) => { const el = document.getElementById('rest-' + id); if (el) el.hidden = !el.hidden; };
// Toggle a star widget's value (tap the same star again to clear). No re-render,
// so other unsaved edits on the form are preserved.
window.pickStar = (group, nn) => {
  const inp = document.getElementById(group + '-val');
  const cur = inp ? Number(inp.value) || 0 : 0;
  const val = cur === nn ? 0 : nn;
  if (inp) inp.value = val;
  document.querySelectorAll(`[data-star-group="${group}"] .star`).forEach((el, i) => el.classList.toggle('on', i < val));
};
// Toggle a man-of-the-match marker for a player in the Statto editor.
window.toggleMotm = (id) => {
  const btn = document.getElementById('motm-' + id); if (!btn) return;
  const on = !btn.dataset.on;
  btn.dataset.on = on ? '1' : '';
  btn.classList.toggle('on', on);
};
window.toggleOgSection = () => { const el = document.getElementById('ogSection'); if (el) el.hidden = !el.hidden; };
// A player rating their own performance from the History detail (0 clears it).
window.rateSelf = async (group, nn) => {
  if (!state.me) return toast('Sign in to rate yourself', true);
  const gameId = group.replace(/^self-/, '');
  const g = (history || []).find(x => x.id === gameId);
  const cur = g && g.selfRatings ? Number(g.selfRatings[state.me.id]) || 0 : 0;
  const val = cur === nn ? 0 : nn;
  try {
    await db.setSelfRating(gameId, state.me.id, val);
    history = null; ensureHistory(); render();
    toast(val ? `Rated ${val}★` : 'Rating cleared');
  } catch (e) { toast(e.message, true); }
};
window.saveStattoGame = async (id) => {
  const g = (history || []).find(x => x.id === id); if (!g) return;
  const bibs = document.getElementById('ssBibs').value.trim();
  const non = document.getElementById('ssNon').value.trim();
  const scores = (bibs !== '' && non !== '') ? { bibs: Number(bibs), nonbibs: Number(non) } : null;
  const stats = {}, goals = {}, stattoRatings = {}, ownGoals = {}, motm = [];
  for (const pid of logic.gamePlayers(g)) {
    const obj = {};
    for (const s of logic.STATS) {
      const el = document.getElementById(`st-${pid}-${s.key}`);
      const v = el ? Number(el.value) : 0;
      if (v > 0) obj[s.key] = v;
    }
    if (Object.keys(obj).length) stats[pid] = obj;
    if (obj.g > 0) goals[pid] = obj.g; // keep the goals map in sync for the History view
    const rEl = document.getElementById(`sr-${pid}-val`);
    const rv = rEl ? Number(rEl.value) : 0;
    if (rv > 0) stattoRatings[pid] = rv;
    const ogEl = document.getElementById(`og-${pid}`);
    const ov = ogEl ? Number(ogEl.value) : 0;
    if (ov > 0) ownGoals[pid] = ov;
    const mEl = document.getElementById(`motm-${pid}`);
    if (mEl && mEl.dataset.on) motm.push(pid);
  }
  const highlights = readHighlights(g);
  try { await db.saveGameStats(id, { scores, goals, stats, highlights, stattoRatings, motm, ownGoals }); history = null; ensureHistory(); stattoGameId = null; render(); toast('Record saved'); }
  catch (e) { toast(e.message, true); }
};
window.importPerf = async () => {
  if (!confirm('Import the recorded stats from the spreadsheet into the last two games? This overwrites those games’ current goals & stats.')) return;
  try { const n = await db.importPerf(); history = null; ensureHistory(); render(); toast(`Imported stats for ${n} game${n === 1 ? '' : 's'}`); }
  catch (e) { toast(e.message, true); }
};
// --- generic spreadsheet import (import.js) --------------------------------
// Keep whatever's typed so a re-render (for the preview) doesn't wipe it.
function stashImportInputs() {
  const url = document.getElementById('impUrl')?.value || '';
  const text = document.getElementById('impText')?.value || '';
  const targetGameId = document.getElementById('impTarget')?.value || null;
  importDraft = { ...(importDraft || {}), url, text, targetGameId };
}
window.copyTemplate = async () => {
  try { await navigator.clipboard.writeText(sheet.templateText()); toast('Template copied — paste it into a new sheet'); }
  catch { stashImportInputs(); importDraft.text = sheet.templateText(); render(); toast('Template dropped into the paste box'); }
};
function resolveImportText(text) {
  const parsed = sheet.parseStatsSheet(text);
  const completed = (history || []).filter(g => g.status === 'completed');
  const resolved = sheet.resolveImport(parsed, { players: state.playersById, games: completed, targetGameId: importDraft.targetGameId });
  importDraft.resolved = resolved;
}
window.importFetch = async () => {
  stashImportInputs();
  const csvUrl = sheet.toCsvUrl(importDraft.url);
  if (!csvUrl) return toast('That doesn’t look like a Google Sheets link', true);
  toast('Fetching the sheet…');
  try {
    const r = await fetch(csvUrl);
    if (!r.ok) throw new Error('status ' + r.status);
    const text = await r.text();
    if (/^\s*</.test(text)) throw new Error('got a web page, not CSV'); // sign-in/permission page
    importDraft.text = text;
    resolveImportText(text);
    render(); toast('Sheet loaded — check the preview below');
  } catch (e) {
    render();
    toast('Couldn’t read that link — make it “anyone with the link can view”, or paste the data instead', true);
  }
};
window.importPreviewNow = () => {
  stashImportInputs();
  if (!importDraft.text.trim()) return toast('Paste the sheet or fetch a link first', true);
  try { resolveImportText(importDraft.text); render(); }
  catch (e) { toast(e.message, true); }
};
window.importApply = async () => {
  const res = importDraft?.resolved; if (!res) return;
  try {
    const { games } = await db.applyImport(res.byGame);
    importDraft = null; history = null; ensureHistory(); render();
    toast(`Imported ${res.summary.matched} record${res.summary.matched === 1 ? '' : 's'} into ${games} game${games === 1 ? '' : 's'}`);
  } catch (e) { toast(e.message, true); }
};
// Read a chosen CSV/TSV file's text (shared by both importers).
function readFileText(input) {
  return new Promise((resolve, reject) => {
    const f = input.files && input.files[0]; if (!f) return reject(new Error('No file'));
    const fr = new FileReader();
    fr.onload = () => resolve(String(fr.result || ''));
    fr.onerror = () => reject(new Error('Could not read file'));
    fr.readAsText(f);
  });
}
window.importFile = async (ev) => {
  stashImportInputs();
  try { importDraft.text = await readFileText(ev.target); resolveImportText(importDraft.text); render(); toast('File loaded — check the preview'); }
  catch (e) { toast(e.message, true); }
};

// --- player-ratings import (Organiser) ------------------------------------
function stashRatingsInputs() {
  const url = document.getElementById('ratUrl')?.value || '';
  const text = document.getElementById('ratText')?.value || '';
  ratingsImport = { ...(ratingsImport || {}), url, text };
}
function resolveRatingsText(text) {
  const parsed = sheet.parseRatingsSheet(text);
  ratingsImport.resolved = sheet.resolveRatings(parsed, { players: state.playersById });
}
window.copyRatingsTemplate = async () => {
  try { await navigator.clipboard.writeText(sheet.templateRatings()); toast('Ratings template copied'); }
  catch { stashRatingsInputs(); ratingsImport.text = sheet.templateRatings(); render(); toast('Template dropped into the paste box'); }
};
window.ratingsFile = async (ev) => {
  stashRatingsInputs();
  try { ratingsImport.text = await readFileText(ev.target); resolveRatingsText(ratingsImport.text); render(); toast('File loaded — check the preview'); }
  catch (e) { toast(e.message, true); }
};
window.ratingsFetch = async () => {
  stashRatingsInputs();
  const csvUrl = sheet.toCsvUrl(ratingsImport.url);
  if (!csvUrl) return toast('That doesn’t look like a Google Sheets link', true);
  toast('Fetching the sheet…');
  try {
    const r = await fetch(csvUrl);
    if (!r.ok) throw new Error('status ' + r.status);
    const text = await r.text();
    if (/^\s*</.test(text)) throw new Error('got a web page, not CSV');
    ratingsImport.text = text; resolveRatingsText(text); render(); toast('Sheet loaded — check the preview');
  } catch (e) { render(); toast('Couldn’t read that link — make it “anyone with the link can view”, or paste the data', true); }
};
window.ratingsPreviewNow = () => {
  stashRatingsInputs();
  if (!ratingsImport.text.trim()) return toast('Paste the sheet, upload a CSV, or fetch a link first', true);
  try { resolveRatingsText(ratingsImport.text); render(); }
  catch (e) { toast(e.message, true); }
};
window.ratingsApply = async () => {
  const res = ratingsImport?.resolved; if (!res) return;
  try {
    const { players } = await db.applyRatings(res.byPlayer);
    ratingsImport = null; render();
    toast(`Updated ratings for ${players} player${players === 1 ? '' : 's'} ⚙️`);
  } catch (e) { toast(e.message, true); }
};
window.admin = async (method, id, ok) => {
  try { await db[method](id); toast(ok || 'Done'); }
  catch (e) { toast(e.message, true); }
};
// Fill the open-game capacity field from an a-side quick pick (no save yet).
window.pickOpenCap = (cap) => {
  const el = document.getElementById('gCap'); if (el) el.value = cap;
  document.querySelectorAll('.open-aside').forEach(b => b.classList.toggle('on', Number(b.dataset.cap) === cap));
};
// Change a live game's squad size — confirmed/reserves recalc on the re-render.
window.setCapacity = async (id, cap) => {
  const n = Number(cap);
  if (!n || n < 2) return toast('Squad size must be at least 2', true);
  try { await db.setCapacity(id, n); toast(`Squad locked at ${n}${n % 2 === 0 ? ` (${n / 2}-a-side)` : ' players'}`); }
  catch (e) { toast(e.message, true); }
};
window.setCapacityCustom = (id) => window.setCapacity(id, document.getElementById('capCustom')?.value);
// Finalise the current (live-recommended) squad size — locks it against the vote.
window.finaliseCapacity = (id, cap) => window.setCapacity(id, cap);
// Hand the squad size back to the live recommendation.
window.unlockCapacity = async (id) => {
  try { await db.setCapacityAuto(id); toast('Squad size now follows the vote'); }
  catch (e) { toast(e.message, true); }
};
window.openGame = async () => {
  const dateLabel = document.getElementById('gLabel').value.trim();
  const capacity = Number(document.getElementById('gCap').value);
  const venue = document.getElementById('gVenue').value.trim();
  const kick = document.getElementById('gKick').value;
  const body = { dateLabel, capacity, venue };
  if (kick) {
    body.kickoffAt = logic.clubDateTimeToISO(kick, state.config);
    if (!body.kickoffAt) return toast('Enter a valid kickoff date and time', true);
  }
  // Stay on Organiser so the announcement review card (who it's going to,
  // countdown to auto-send) is right in front of the organiser.
  try { await db.openGame(body); render(); toast('Game opened ⚽ — review the announcement below'); }
  catch (e) { toast(e.message, true); }
};
// Shift the current game's day/time/venue (poor turnout, one-off change, …).
window.rescheduleGame = async (id) => {
  const kick = document.getElementById('reKick').value;
  const venue = document.getElementById('reVenue').value.trim();
  let dateLabel = document.getElementById('reLabel').value.trim();
  if (!kick) return toast('Pick a new kickoff date & time', true);
  const kickoffAt = logic.clubDateTimeToISO(kick, state.config);
  if (!kickoffAt) return toast('Enter a valid kickoff date and time', true);
  // Label left as it was (or blank) → follow the new date, so a game moved to
  // Wednesday isn't still announced as "Tuesday …".
  const g = state.game && state.game.id === id ? state.game : null;
  if (!dateLabel || (g && dateLabel === g.dateLabel)) dateLabel = logic.dayLabel(kickoffAt, state.config);
  try {
    await db.rescheduleGame(id, { kickoffAt, venue, dateLabel });
    delete weatherCache['g-' + id]; delete weatherCache['h-' + id]; // refetch for the new kickoff
    toast('Kickoff updated ⏰');
  } catch (e) { toast(e.message, true); }
};
// Skip the week — call off an open game (no loyalty banked).
window.cancelWeek = async (id) => {
  if (!confirm("Call off this week's game? The poll closes and no loyalty is banked. You can open a fresh game any time.")) return;
  // Stay on Organiser so the "no game this week" announcement is there to review.
  try { await db.cancelGame(id); render(); toast("Called off — review the announcement below"); }
  catch (e) { toast(e.message, true); }
};
window.completeGame = async (id) => {
  const g = state.game && state.game.id === id ? state.game : null;
  const iso = g ? gameISO(g) : new Date().toISOString();
  // Fetch the game's weather for the record (frozen onto the result in History).
  let weather = null;
  const { lat, lon } = state.config;
  if (lat != null && lon != null) { try { weather = await fetchWeather(lat, lon, iso); } catch {} }
  const s = logic.withDefaults(state.config).scoring;
  // Conditions bonus: the organiser's checkboxes decide (auto-detection only
  // pre-ticked them), so a mild night gets no bonus even if the forecast was off.
  const wxOn = !!document.getElementById('cWxBonus')?.checked;
  const coldOn = !!document.getElementById('cColdBonus')?.checked;
  const { bonus, reasons } = logic.completionBonus(state.config, { adverseWeather: wxOn, coldSeason: coldOn });
  const base = s.playedReward;
  // Late-cover bonus: whoever the organiser has ticked in the completion form
  // (auto-detected are pre-ticked). Full late award each; empty array = none.
  const lateEach = (s.playedReward || 0) * (s.lateSignupBonusGames || 0);
  const lateBonusIds = (g ? g.confirmed || [] : []).map(r => r.playerId)
    .filter(pid => document.getElementById('late-' + pid)?.checked);
  const lateCount = lateBonusIds.length;
  const lateNote = lateCount > 0 ? ` ${lateCount} player${lateCount === 1 ? '' : 's'} who stepped in late get +${lateEach} each.` : '';
  // Read the entered score (optional but recommended).
  const bibsRaw = document.getElementById('scoreBibs')?.value.trim();
  const nonbibsRaw = document.getElementById('scoreNonbibs')?.value.trim();
  const hasScore = bibsRaw !== '' && bibsRaw != null && nonbibsRaw !== '' && nonbibsRaw != null;
  const scores = hasScore ? { bibs: Number(bibsRaw), nonbibs: Number(nonbibsRaw) } : null;
  const highlights = readHighlights(g || {});
  const scoreNote = scores ? `Final score Bibs ${scores.bibs}–${scores.nonbibs} Non-bibs. ` : 'No score entered (you can add it later). ';
  const msg = scoreNote + (bonus > 0
    ? `Everyone in the squad gets +${base + bonus} (+${base} for playing, +${bonus} for ${reasons.map(r => r.replace(/ \+\d+$/, '')).join(' & ')}).`
    : `The confirmed squad each get +${base}.`) + lateNote + ' Confirm and archive?';
  if (!confirm(msg)) return;
  try {
    await db.completeGame(id, { bonus, weather, reasons, scores, highlights, lateBonusIds });
    history = null; ensureHistory();   // the just-completed game joins history — reload so This week shows it
    toast('Result saved · loyalty banked · archived');
  } catch (e) { toast(e.message, true); }
};
window.adjust = async (id, delta) => { try { await db.adjustLoyalty(id, delta); } catch (e) { toast(e.message, true); } };
window.reverseWithdrawal = async (gameId, playerId) => {
  const name = state.playersById[playerId]?.name || 'player';
  try {
    const { refunded } = await db.reverseWithdrawal(playerId, gameId);
    history = null; ensureHistory();       // reload history so the reversal reindexes
    buildView(); render();
    toast(refunded > 0 ? `Penalty reversed — +${refunded} refunded to ${name}` : `Withdrawal cleared for ${name} (no penalty had been applied)`);
  } catch (e) { toast(e.message, true); }
};
const asBool = v => v === true || v === 'true';
window.markPaid = async (gameId, paid) => {
  try { await db.setPaid(state.me.id, gameId, asBool(paid)); toast(asBool(paid) ? 'Payment confirmed' : 'Marked unpaid'); }
  catch (e) { toast(e.message, true); }
};
window.togglePaid = async (playerId, gameId, paid) => {
  try { await db.setPaid(playerId, gameId, asBool(paid)); }
  catch (e) { toast(e.message, true); }
};

// ---- player-entered goals & assists ------------------------------------------
window.stepSelfStat = (gameId, key, delta) => {
  const g = (history || []).find(x => x.id === gameId); if (!g || !state.me) return;
  const saved = (g.selfStats && g.selfStats[state.me.id]) || { g: 0, a: 0 };
  const d = selfDraft[gameId] || { g: saved.g || 0, a: saved.a || 0 };
  selfDraft[gameId] = { ...d, [key]: logic.cleanSelfStat(d[key] + delta) };
  render();
};
window.saveSelfStat = async (gameId) => {
  const d = selfDraft[gameId]; if (!d || !state.me) return;
  try {
    const written = await db.saveSelfStats(gameId, state.me.id, d);
    // Patch the loaded history in place rather than re-fetching every game, and
    // give it a new array identity so the stats index (cached on it) rebuilds.
    const g = (history || []).find(x => x.id === gameId);
    if (g) Object.assign(g, written);
    history = history.slice();
    delete selfDraft[gameId];
    render();
    toast(written.scoresAuto ? `Saved — score now Bibs ${written.scores.bibs}–${written.scores.nonbibs} Non-bibs` : 'Saved');
  } catch (e) { toast(e.message, true); }
};
window.toggleSelfShowAll = () => { selfShowAll = !selfShowAll; render(); };
// Organiser: replace their score with what the players' goals add up to.
window.useAutoScore = async (gameId) => {
  try { await db.useAutoScore(gameId); history = null; ensureHistory(); toast('Score now follows the players\' goals'); }
  catch (e) { toast(e.message, true); }
};

// ---- proof of payment ------------------------------------------------------
// Shrink a picked screenshot/photo to a JPEG small enough for one Firestore
// doc. Tries progressively smaller sizes and qualities until it fits; a
// banking-app screenshot normally fits first time at full readable size. The
// canvas is painted white first so a transparent PNG doesn't turn black.
async function compressProof(file) {
  if (!file) throw new Error('No picture chosen');
  if (file.type && !/^image\//.test(file.type)) throw new Error('That isn\'t a picture — choose a screenshot or photo.');
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise((resolve, reject) => {
      const i = new Image();
      i.onload = () => resolve(i);
      i.onerror = () => reject(new Error('Couldn\'t open that picture — try a screenshot instead.'));
      i.src = url;
    });
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    for (const edge of [logic.PROOF_MAX_EDGE, 1280, 1000, 800]) {
      const { width, height } = logic.proofDimensions(img.naturalWidth, img.naturalHeight, edge);
      canvas.width = width; canvas.height = height;
      ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, width, height);
      ctx.drawImage(img, 0, 0, width, height);
      for (const quality of [0.8, 0.65, 0.5]) {
        const image = canvas.toDataURL('image/jpeg', quality);
        if (logic.isProofDataUrl(image)) return { image, width, height };
      }
    }
    throw new Error('That picture is too big to upload — try a screenshot instead.');
  } finally { URL.revokeObjectURL(url); }
}

// Firestore refuses the write when the signed-in account isn't this player's
// own — or when the proofs rule hasn't been published to the project yet.
function proofError(e) {
  if (e && e.code === 'permission-denied') return 'Upload refused — make sure you\'re signed in with your own account. If it keeps happening, tell the organiser.';
  return (e && e.message) || 'Upload failed — try again';
}

window.uploadProof = async (input, gameId) => {
  const file = input.files && input.files[0];
  input.value = ''; // so picking the same file again after an error still fires
  if (!file || !state.me || proofUploading) return;
  proofUploading = true; render();
  try {
    const shrunk = await compressProof(file);
    await db.uploadPaymentProof(state.me.id, gameId, { ...shrunk, uid: user ? user.uid : null });
    toast('Proof uploaded — you\'re ticked off as paid');
  } catch (e) { toast(proofError(e), true); }
  finally { proofUploading = false; render(); }
};

window.viewProof = async (playerId, gameId) => {
  const name = state.playersById[playerId]?.name || 'Player';
  proofView = { playerId, gameId, name, loading: true };
  render();
  try {
    const record = await db.getPaymentProof(playerId, gameId);
    if (!proofView || proofView.playerId !== playerId) return; // closed or switched meanwhile
    proofView = { ...proofView, loading: false, record };
  } catch (e) {
    if (!proofView || proofView.playerId !== playerId) return;
    proofView = { ...proofView, loading: false, error: e && e.code === 'permission-denied' ? 'Sign in to view payment proofs.' : (e.message || 'Couldn\'t load the proof') };
  }
  render();
};
window.closeProof = () => { proofView = null; render(); };
document.addEventListener('keydown', e => { if (e.key === 'Escape' && proofView) window.closeProof(); });

window.removeProof = async gameId => {
  if (!state.me) return;
  if (!confirm('Remove your proof of payment? You\'ll be marked as unpaid.')) return;
  try { await db.removePaymentProof(state.me.id, gameId); proofView = null; toast('Proof removed'); }
  catch (e) { toast(proofError(e), true); }
};
// Organiser sub-nav + per-match editing.
window.setAdminTab = (t) => { adminTab = t; adminMatchId = null; if (t === 'matches') ensureHistory(); render(); window.scrollTo(0, 0); };
window.setFormMetric = (m) => { formMetric = m; render(); };
window.openAdminMatch = (id) => { adminMatchId = id; render(); window.scrollTo(0, 0); };
window.closeAdminMatch = () => { adminMatchId = null; render(); window.scrollTo(0, 0); };
window.saveMatchScore = async (id) => {
  const bibs = Number(document.getElementById('mScoreBibs').value);
  const nonbibs = Number(document.getElementById('mScoreNonbibs').value);
  if (!Number.isFinite(bibs) || !Number.isFinite(nonbibs)) return toast('Enter both scores', true);
  try { await db.saveGameStats(id, { scores: { bibs, nonbibs } }); history = null; ensureHistory(); toast('Score saved'); }
  catch (e) { toast(e.message, true); }
};
window.applyMatchBonus = async () => {
  const id = document.getElementById('mAdjPlayer').value;
  const amt = Number(document.getElementById('mAdjAmount').value);
  if (!id) return toast('Pick a player', true);
  if (!amt) return toast('Enter an amount (e.g. 3 or -2)', true);
  try { await db.adjustLoyalty(id, amt); document.getElementById('mAdjAmount').value = ''; toast(`${amt > 0 ? '+' : ''}${amt} loyalty applied`); }
  catch (e) { toast(e.message, true); }
};
window.setMatchConditions = async (gameId) => {
  const wxOn = !!document.getElementById('mcWxBonus')?.checked;
  const coldOn = !!document.getElementById('mcColdBonus')?.checked;
  try {
    const { bonus, delta, players } = await db.setConditionsBonus(gameId, wxOn, coldOn);
    history = null; ensureHistory();
    toast(delta === 0 ? `Conditions bonus: +${bonus} each` : `Conditions bonus now +${bonus} each · ${delta > 0 ? '+' : ''}${delta} to ${players} player${players === 1 ? '' : 's'}`);
  } catch (e) { toast(e.message, true); }
};
window.editPlayer = async (id) => {
  const cur = state.roster.find(p => p.id === id);
  const name = prompt('Edit name', cur ? cur.name : '');
  if (name == null || !name.trim()) return;
  try { await db.renamePlayer(id, name.trim()); toast('Name updated'); } catch (e) { toast(e.message, true); }
};
// Takes only the id: the player's name used to be pasted into the onclick
// handler too, and a name with an apostrophe ("Lee's mate") turned it into
// broken JavaScript — the button silently did nothing.
window.removePlayer = async (id) => {
  const name = state.playersById[id]?.name || 'this player';
  if (!confirm(`Remove ${name} from the roster and all game records? This can't be undone.`)) return;
  try { await db.deletePlayer(id); history = null; ensureHistory(); toast('Player removed'); } catch (e) { toast(e.message, true); }
};
window.mergePlayers = async () => {
  const keep = document.getElementById('mergeKeep').value;
  const drop = document.getElementById('mergeDrop').value;
  if (!keep || !drop) return toast('Pick both players', true);
  if (keep === drop) return toast('Pick two different players', true);
  const kn = state.roster.find(p => p.id === keep)?.name, dn = state.roster.find(p => p.id === drop)?.name;
  if (!confirm(`Merge "${dn}" into "${kn}"? All of ${dn}'s history and loyalty move onto ${kn}, and ${dn} is removed.`)) return;
  try { await db.mergePlayers(keep, drop); history = null; ensureHistory(); toast('Profiles merged'); } catch (e) { toast(e.message, true); }
};
// Link a new Google sign-in to a historic record: keep the historic profile,
// merge the fresh account into it (transfers the account's uid/email across).
window.linkAccount = async (accountId) => {
  const target = document.getElementById(`acct-${accountId}`)?.value;
  if (!target) return toast('Pick who they are', true);
  if (target === accountId) return toast('Pick a different record', true);
  const an = state.roster.find(p => p.id === accountId)?.name;
  const tn = state.roster.find(p => p.id === target)?.name;
  if (!confirm(`Link ${an}'s sign-in to ${tn}? ${tn}'s history and loyalty stay, and that record becomes their account. The "${an}" entry is removed.`)) return;
  try { await db.mergePlayers(target, accountId); history = null; ensureHistory(); toast(`Linked to ${tn} ✅`); }
  catch (e) { toast(e.message, true); }
};
window.keepAsNew = async (id) => {
  const nm = state.roster.find(p => p.id === id)?.name;
  if (!confirm(`Keep ${nm} as a brand-new player (no past history to link)?`)) return;
  try { await db.clearAccount(id); toast('Marked as a new player'); }
  catch (e) { toast(e.message, true); }
};
window.addPlayer = async () => {
  const name = document.getElementById('newPlayer').value.trim();
  if (!name) return toast('Enter a name', true);
  try { await db.upsertPlayer(name); toast('Player added'); } catch (e) { toast(e.message, true); }
};
window.saveRatings = async () => {
  // Read every box first, then save them all in one go: saving re-renders the
  // page, which used to wipe the numbers typed further down before they were read.
  const full = a => Object.fromEntries(logic.ATTRS.map(k => [k, a && Number.isFinite(a[k]) ? a[k] : 10]));
  const changes = {};
  for (const p of state.roster) {
    const before = full(p.attrs); const attrs = { ...before }; let any = false;
    for (const k of logic.ATTRS) {
      const el = document.getElementById(`attr-${p.id}-${k}`);
      const raw = el ? el.value.trim() : '';
      if (raw !== '') { any = true; attrs[k] = Math.max(0, Math.min(20, Number(raw) || 0)); }
    }
    if (any && JSON.stringify(attrs) !== JSON.stringify(before)) changes[p.id] = attrs;
  }
  const n = Object.keys(changes).length;
  if (!n) return toast('No changes');
  try { await db.applyRatings(changes); toast(`Saved ratings for ${n} player${n === 1 ? '' : 's'}`); }
  catch (e) { toast(e.message, true); }
};
// The fairest splits of whoever is in the teams; pressing again steps through
// other, equally fair options so the same teams don't come up every week.
let fairOptions = null, fairIdx = 0, fairKey = '';
window.autoBalance = () => {
  const g = state.game; if (!g || !lineupDraft) return;
  if (history === null) { ensureHistory(); return toast('Loading results — try again in a moment'); }
  // Balance whoever is currently in the teams (keeps hand-added / hand-removed).
  const ids = [...new Set([...lineupDraft.bibs, ...lineupDraft.nonbibs])];
  const key = [...ids].sort().join();
  if (fairOptions && fairKey === key) fairIdx = (fairIdx + 1) % fairOptions.length;
  else {
    const { model, strengths } = lineupStrengths(ids);
    fairOptions = logic.fairTeams(ids, strengths, model); fairIdx = 0; fairKey = key;
  }
  const t = fairOptions[fairIdx];
  lineupDraft = { bibs: t.bibs, nonbibs: t.nonbibs }; render();
};
// Pull anyone from the squad into the teams (e.g. a last-minute WhatsApp reply).
window.lineupAdd = () => {
  const sel = document.getElementById('lineupAddSel'); const id = sel && sel.value;
  if (!id || !lineupDraft) return;
  lineupAdded.add(id); lineupRemoved.delete(id);
  if (![...lineupDraft.bibs, ...lineupDraft.nonbibs].includes(id)) {
    (lineupDraft.bibs.length <= lineupDraft.nonbibs.length ? lineupDraft.bibs : lineupDraft.nonbibs).push(id);
  }
  render();
};
// Take a player out of the teams; they won't be auto-added back.
window.lineupRemove = (id) => {
  if (!lineupDraft) return;
  lineupDraft.bibs = lineupDraft.bibs.filter(x => x !== id);
  lineupDraft.nonbibs = lineupDraft.nonbibs.filter(x => x !== id);
  if (lineupGuests[id]) { delete lineupGuests[id]; lineupAdded.delete(id); }
  else { lineupRemoved.add(id); lineupAdded.delete(id); }
  render();
};
window.flipSide = (id) => {
  if (!lineupDraft) return;
  if (lineupDraft.bibs.includes(id)) { lineupDraft.bibs = lineupDraft.bibs.filter(x => x !== id); lineupDraft.nonbibs.push(id); }
  else { lineupDraft.nonbibs = lineupDraft.nonbibs.filter(x => x !== id); lineupDraft.bibs.push(id); }
  render();
};
window.lineupDragStart = (ev, id) => { ev.dataTransfer.setData('text/plain', id); ev.dataTransfer.effectAllowed = 'move'; };
window.lineupDrop = (ev, side) => {
  ev.preventDefault();
  const id = ev.dataTransfer.getData('text/plain'); if (!id || !lineupDraft) return;
  lineupDraft.bibs = lineupDraft.bibs.filter(x => x !== id); lineupDraft.nonbibs = lineupDraft.nonbibs.filter(x => x !== id);
  lineupDraft[side].push(id); render();
};
window.addGuestToLineup = () => {
  const name = document.getElementById('lineupGuestName')?.value.trim().replace(/\s+/g, ' ') || '';
  const sideChoice = document.getElementById('lineupGuestSide')?.value || 'auto';
  if (name.length < 2) return toast('Enter the guest player’s name', true);
  if (!lineupDraft) return;
  const id = `guest_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
  lineupGuests[id] = name; lineupAdded.add(id);
  const side = sideChoice === 'bibs' || sideChoice === 'nonbibs' ? sideChoice : (lineupDraft.bibs.length <= lineupDraft.nonbibs.length ? 'bibs' : 'nonbibs');
  lineupDraft[side].push(id); render();
};
window.saveLineup = async (finalised) => {
  const g = state.game; if (!g || !lineupDraft) return;
  try { await db.saveLineup(g.id, lineupDraft, finalised, lineupGuests); toast(finalised ? 'Teams published to This Week' : 'Draft saved'); }
  catch (e) { toast(e.message, true); }
};
window.saveConfig = async () => {
  const latRaw = document.getElementById('cLat').value.trim();
  const lonRaw = document.getElementById('cLon').value.trim();
  const patch = {
    clubName: document.getElementById('cName').value.trim(),
    venue: document.getElementById('cVenue').value.trim(),
    lat: latRaw === '' ? null : Number(latRaw),
    lon: lonRaw === '' ? null : Number(lonRaw),
    gameDay: document.getElementById('cDay').value,
    kickoff: document.getElementById('cKick').value.trim(),
    timeZone: document.getElementById('cTimeZone').value.trim(),
    pollOpenDay: document.getElementById('cOpenDay').value,
    pollOpenTime: document.getElementById('cOpenTime').value.trim(),
    squadLockTime: document.getElementById('cLockTime').value.trim(),
    announceGraceMinutes: Number(document.getElementById('cGrace').value),
    lineupHoursBefore: Number(document.getElementById('cLineupH').value),
    pitchCost: Number(document.getElementById('cPitchCost').value),
    pitchCost5: Number(document.getElementById('cPitchCost5').value),
    promptHours: Number(document.getElementById('cPromptH').value),
    lateLoyaltyFactor: Number(document.getElementById('cLateFactor').value),
    capacity: Number(document.getElementById('cCap').value),
    eightASideBias: Number(document.getElementById('cEightBias').value) || 1.25,
    fiveASideBelow: Math.max(2, Math.round(Number(document.getElementById('cFiveBelow').value)) || 13),
    organiserEmail: document.getElementById('cOrg').value.trim(),
    notifyChannels: Object.fromEntries(logic.NOTIFY_KINDS.map(k => [k.key, {
      email: !!document.querySelector(`.nc[data-kind="${k.key}"][data-ch="email"]`)?.checked,
      push: !!document.querySelector(`.nc[data-kind="${k.key}"][data-ch="push"]`)?.checked
    }])),
    scoring: {
      playedReward: Number(document.getElementById('cReward').value),
      weatherBonus: Number(document.getElementById('cWx').value),
      coldSeasonBonus: Number(document.getElementById('cCold').value),
      promptBonus: Number(document.getElementById('cPrompt').value),
      lateSignupBonusGames: Number(document.getElementById('cLate').value)
    }
  };
  const pin = document.getElementById('cPin')?.value.trim();
  if (pin) patch.adminPin = pin;
  const spin = document.getElementById('cStatto')?.value.trim();
  if (spin) patch.stattoPin = spin;
  // Times are read as 24-hour HH:MM everywhere; refuse anything else rather
  // than save something the schedule would quietly misread.
  const badTime = [['kickoff', 'Kickoff'], ['pollOpenTime', 'Poll opening time'], ['squadLockTime', 'Squad-set time']]
    .find(([k]) => !/^([01]?\d|2[0-3]):[0-5]\d$/.test(patch[k]));
  if (badTime) return toast(`${badTime[1]} must be a 24-hour time like 10:00`, true);
  try { weatherCache = {}; await db.updateConfig(patch); render(); toast('Settings saved'); }
  catch (e) { toast(e.message, true); }
};

// --- announcement review controls (organiser) ------------------------------
window.announceToggle = async (id) => {
  const a = state.announcement; if (!a) return;
  const ex = new Set(a.excludedIds || []);
  ex.has(id) ? ex.delete(id) : ex.add(id);
  try { await db.updateAnnouncement({ excludedIds: [...ex] }); }
  catch (e) { toast(e.message, true); }
};
window.announceSendNow = async () => {
  try {
    await db.updateAnnouncement({ sendAfter: new Date().toISOString() });
    toast(db.mode === 'cloud' ? 'Sending — goes out within a few minutes' : 'Marked to send');
  } catch (e) { toast(e.message, true); }
};
window.announceCancel = async () => {
  if (!confirm("Hold this announcement? Nobody will be emailed or notified about it.")) return;
  try { await db.updateAnnouncement({ status: 'cancelled', resolvedAt: new Date().toISOString() }); toast('Held — no announcement sent'); }
  catch (e) { toast(e.message, true); }
};
// Draw the line-up as a portrait PNG (paper background, serif, two team columns)
// so it can be shared as an image into WhatsApp. Returns a Blob, or null.
async function lineupImageBlob(a, config) {
  const teams = a.teams || { bibs: [], nonbibs: [] };
  const W = 1080, H = 1350, PAD = 80;
  const paper = '#fbfaf8', ink = '#171614', muted = '#9a9488', green = '#4a795d', line = '#e2ddd1';
  const canvas = document.createElement('canvas');
  canvas.width = W; canvas.height = H;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = paper; ctx.fillRect(0, 0, W, H);
  const F = (w, px) => `${w} ${px}px 'Newsreader', Georgia, serif`;
  try { await Promise.all([document.fonts.load(F(600, 44)), document.fonts.load(F(500, 40)), document.fonts.load(F(400, 40))]); } catch {}

  // Masthead: crest + club name.
  let headY = PAD + 10;
  try {
    const img = new Image(); img.src = 'icon-192.png'; await img.decode();
    const s = 66; roundedImage(ctx, img, PAD, headY - 20, s, s, 14);
    ctx.fillStyle = ink; ctx.font = F(600, 40); ctx.textBaseline = 'middle';
    ctx.fillText(config.clubName || 'Tuesday Night Total Football', PAD + s + 22, headY + 14);
  } catch {
    ctx.fillStyle = ink; ctx.font = F(600, 40); ctx.textBaseline = 'middle';
    ctx.fillText(config.clubName || 'Tuesday Night Total Football', PAD, headY + 14);
  }
  ctx.strokeStyle = line; ctx.lineWidth = 2; ctx.beginPath(); ctx.moveTo(PAD, headY + 62); ctx.lineTo(W - PAD, headY + 62); ctx.stroke();

  // Title + subtitle.
  ctx.textBaseline = 'alphabetic'; ctx.fillStyle = ink; ctx.font = F(600, 58);
  ctx.fillText('Line-up', PAD, headY + 150);
  const when = a.kickoffAt ? new Date(a.kickoffAt).toLocaleString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' }) : '';
  const sub = [a.venue, when].filter(Boolean).join(' · ');
  if (sub) { ctx.fillStyle = muted; ctx.font = F(400, 32); ctx.fillText(sub, PAD, headY + 200); }
  // green accent rule
  ctx.fillStyle = green; ctx.fillRect(PAD, headY + 222, 60, 5);

  // Two columns, each headed with its bib icon.
  const colY = headY + 300, colW = (W - PAD * 2 - 40) / 2, lh = 62;
  const drawCol = (x, cls, label, names) => {
    drawBib(ctx, x, colY - 26, 32, cls === 'bibs');
    ctx.fillStyle = green; ctx.font = F(600, 34); ctx.fillText(label, x + 42, colY);
    ctx.strokeStyle = line; ctx.beginPath(); ctx.moveTo(x, colY + 18); ctx.lineTo(x + colW, colY + 18); ctx.stroke();
    ctx.fillStyle = ink; ctx.font = F(400, 38);
    (names || []).forEach((n, i) => ctx.fillText(`${i + 1}.  ${n}`, x, colY + 70 + i * lh));
  };
  drawCol(PAD, 'bibs', 'Bibs', teams.bibs);
  drawCol(PAD + colW + 40, 'nonbibs', 'Non-bibs', teams.nonbibs);

  // Reserves (if any) below the longer column.
  const rows = Math.max((teams.bibs || []).length, (teams.nonbibs || []).length);
  let y = colY + 70 + rows * lh + 44;
  if ((a.reserves || []).length) {
    ctx.fillStyle = green; ctx.font = F(600, 30); ctx.fillText('Reserves', PAD, y);
    ctx.fillStyle = ink; ctx.font = F(400, 34);
    ctx.fillText(a.reserves.map((n, i) => `${i + 1}. ${n}`).join('   ·   '), PAD, y + 44);
    y += 100;
  }

  // Cost line, then the sign-off.
  const per = logic.perPlayerCost(a);
  if (per) {
    ctx.fillStyle = ink; ctx.font = F(600, 36);
    ctx.fillText(`£${per.toFixed(2)} each  ·  pitch £${Number(a.pitchCost).toFixed(2)} split ${a.capacity} ways`, PAD, Math.min(y + 10, H - PAD - 70));
  }
  ctx.fillStyle = muted; ctx.font = F(400, 28);
  ctx.fillText('See you on the pitch ⚽', PAD, H - PAD + 10);

  return await new Promise(res => canvas.toBlob(res, 'image/png'));
}
// Draw a bib pennant (filled = bibs, outline = non-bibs) matching the app icon.
function drawBib(ctx, x, y, size, filled) {
  const s = size / 52;
  ctx.save();
  ctx.translate(x, y); ctx.scale(s, s);
  const p = new Path2D('M16 10 L23 16 L29 16 L36 10 L38 22 V40 H14 V22 Z');
  if (filled) { ctx.fillStyle = '#3f6146'; ctx.fill(p); }
  ctx.lineWidth = 1.8; ctx.strokeStyle = '#1c1c1a'; ctx.stroke(p);
  const c = new Path2D(); c.arc(26, 7, 2.8, 0, Math.PI * 2); ctx.stroke(c);
  ctx.restore();
}
// Draw an image clipped to a rounded square (for the crest).
function roundedImage(ctx, img, x, y, w, h, r) {
  ctx.save();
  ctx.beginPath();
  ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
  ctx.clip(); ctx.drawImage(img, x, y, w, h); ctx.restore();
}

// Share the staged announcement to WhatsApp. Text for most kinds; for the
// line-up it attaches a picture via the native share sheet (mobile), falling
// back on desktop to downloading the image + opening WhatsApp with the text.
window.shareAnnouncement = async () => {
  const a = state.announcement; if (!a) return;
  const content = logic.announcementContent(a, state.config.clubName);
  const text = content.paragraphs.join('\n\n');
  try {
    let files = [];
    if (a.kind === 'lineup') {
      const blob = await lineupImageBlob(a, state.config);
      if (blob) files = [new File([blob], `lineup-${(a.dateLabel || 'teams').replace(/\W+/g, '-')}.png`, { type: 'image/png' })];
    }
    if (files.length && navigator.canShare && navigator.canShare({ files })) {
      await navigator.share({ files, text });
      return;
    }
    if (files.length) {
      // Desktop: no file-share — download the picture and open WhatsApp with text.
      const url = URL.createObjectURL(files[0]);
      const link = document.createElement('a'); link.href = url; link.download = files[0].name; link.click();
      setTimeout(() => URL.revokeObjectURL(url), 4000);
      window.open('https://wa.me/?text=' + encodeURIComponent(text), '_blank');
      toast('Line-up image downloaded — attach it in WhatsApp');
      return;
    }
    if (navigator.share) { await navigator.share({ text }); return; }
    window.open('https://wa.me/?text=' + encodeURIComponent(text), '_blank');
  } catch (e) {
    if (e && e.name === 'AbortError') return; // user dismissed the share sheet
    window.open('https://wa.me/?text=' + encodeURIComponent(text), '_blank');
  }
};

window.addEventListener('beforeinstallprompt', event => {
  event.preventDefault();
  installPromptEvent = event;
  if (tab === 'you') render();
});
window.addEventListener('appinstalled', () => {
  installPromptEvent = null;
  if (tab === 'you') render();
});

// foreground push → in-app toast
window.addEventListener('tntf-push', e => {
  const n = e.detail?.notification || e.detail?.data || {};
  toast(n.title ? `${n.title}${n.body ? ' — ' + n.body : ''}` : 'Update');
});

// ---- boot -----------------------------------------------------------------
(async () => {
  try {
    db = await createDB();
    auth = await createAuth();
    if (auth.enabled) {
      await auth.complete().catch(err => console.error('sign-in redirect', err));
      auth.onChange(u => { user = u; history = null; if (u) ensureAccount(u); buildView(); render(); ensureHistory(); refreshRoles(); });
    }
    db.subscribe(raw => { lastRaw = raw; buildView(); render(); maybeMigrateConfig(); refreshRoles(); maybeDedupe(); maybeAutoOpen(); });
    ensureHistory(); // load past results for form/analytics on Table & You
  } catch (e) {
    console.error(e);
    $app.innerHTML = `<div class="loading">Couldn't start: ${esc(e.message || e)}.<br>If you just added Firebase config, check firestore.rules are published.</div>`;
  }
  // keep countdown / penalty text fresh
  // Refresh the countdown/penalty text on the week screen — but only actually
  // re-render when a real change happened (the minute rolled over or status moved),
  // so an idle tab doesn't rebuild the DOM every 20s.
  setInterval(() => {
    if (document.visibilityState !== 'visible' || !lastRaw || tab !== 'week') return;
    buildView();
    const g = state && state.game;
    const sig = g ? `${g.status}|${fmtCountdown(g.kickoffAt)}` : 'none';
    if (sig === lastTickSig) return;
    lastTickSig = sig;
    render();
  }, 20000);
})();
