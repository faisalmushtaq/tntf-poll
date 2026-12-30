// logic.js — pure selection/loyalty logic. No I/O, no framework.
// Imported by both the browser app and the Node tests, so it stays testable.

export const DEFAULT_CONFIG = {
  clubName: 'Tuesday Night Total Football',
  gameDay: 'Tuesday',
  kickoff: '20:00',        // 24h local time; default next Tuesday 8pm
  venue: 'Pitch 10 - Nou Camp', // default venue; editable per game / in settings
  lat: 53.81928,           // venue latitude  (Pitch 10 - Nou Camp); editable in Settings
  lon: -1.74367,           // venue longitude (Open-Meteo, no API key needed)
  capacity: 14,            // 7-a-side default
  adminPin: '07525418924', // organiser PIN; change from Settings
  stattoPin: '7869',       // stats-keeper role: edit scores + enter goalscorers
  configVersion: 4,        // bump to trigger a one-time config self-heal (see configMigrationPatch)
  pollOpenDay: 'Friday',   // the notifier auto-opens the next poll on this day…
  pollOpenTime: '10:00',   // …at this time (once last week's result is recorded)
  squadLockTime: '10:00',  // the squad is set at this time on the day before the game (everyone's told where they stand; registration locks if it's full)
  timeZone: 'Europe/London', // club wall-clock time for schedules, labels and automated cut-offs
  announceGraceMinutes: 60, // review window before most announcement emails auto-send
  lineupHoursBefore: 2,     // the line-up email auto-sends this many hours before kickoff
  pitchCost: 113,           // total £ to hire the (7-a-side) pitch; split across the squad for per-player cost
  pitchCost5: 70,           // total £ for a 5-a-side pitch (used when the squad is 10 or fewer)
  promptHours: 24,         // sign up within this long of the poll opening → full loyalty counts…
  lateLoyaltyFactor: 0.5,  // …sign up after that and your loyalty counts this fraction for a spot
  fiveASideBelow: 13,      // past the squad deadline with fewer than this many in → 5-a-side (top 10); otherwise 7-a-side
  eightASideBias: 1.25,    // 7-a-side is the weekly default; only auto-switch to 8 when the loyalty behind "8" beats the loyalty behind "7" by MORE than this multiple. Biases us toward 7; reviewable.
  organiserEmail: '',      // where the auto-close squad alert is sent
  scoring: {
    playedReward: 2,       // loyalty gained for turning up
    weatherBonus: 1,       // extra loyalty when the game is cold/wet (adverse)
    coldSeasonBonus: 1,    // extra loyalty for playing in the cold-season months
    promptBonus: 1,        // extra loyalty (on top of the played reward) for a prompt sign-up who's benched — so a keen reserve earns one MORE than a player, and climbs faster
    coldMonths: [10, 11, 0, 1, 2], // Nov–Mar (0-indexed) count as cold season
    lateSignupBonusGames: 4, // stepping in late (see lateSignupHours) is worth this many games' reward
    lateSignupHours: 24,     // "last minute" = signed up within this many hours of kickoff
    // Time-weighted dropout penalty. The first tier whose `hoursBefore`
    // cutoff the withdrawal is still outside of applies. Cutoffs are hours
    // before kickoff; for the usual Tue 8pm game that reads as:
    //   >=27h (before 5pm Mon) free · <27h (after 5pm Mon) -3 ·
    //   <12h (from 8am) -5 · <6h (from 2pm) -8 · <3h (from 5pm) / no-show -10.
    dropoutTiers: [
      { hoursBefore: 27, penalty: 0,  label: 'before 5pm Monday' },
      { hoursBefore: 12, penalty: 3,  label: 'after 5pm Monday' },
      { hoursBefore: 6,  penalty: 5,  label: 'within 12 hours (from 8am)' },
      { hoursBefore: 3,  penalty: 8,  label: 'within 6 hours' },
      { hoursBefore: 0,  penalty: 10, label: 'within 3 hours / no-show' }
    ]
  }
};

// Merge a stored config over the defaults so new keys always exist.
// One-time config self-heal: brings a stored config up to the current defaults
// for the venue name and pitch coordinates (which older seeds saved as the old
// placeholder / null). Returns the patch to apply, or {} if already current.
export function configMigrationPatch(config = {}) {
  const c = withDefaults(config);
  const patch = {};
  if (c.venue === 'Pitch 10') patch.venue = DEFAULT_CONFIG.venue; // the old placeholder default
  if (c.lat == null) patch.lat = DEFAULT_CONFIG.lat;
  if (c.lon == null) patch.lon = DEFAULT_CONFIG.lon;
  // Version-gated one-time self-heals. Gated on the stored version (not
  // withDefaults') so each applies exactly once and never overrides a value the
  // organiser later changes in Settings.
  const v = Number(config.configVersion) || 0;
  if (v < 2) { // adopt the current organiser + Statto PINs
    patch.adminPin = DEFAULT_CONFIG.adminPin;
    patch.stattoPin = DEFAULT_CONFIG.stattoPin;
  }
  if (v < 3) { // adopt the current dropout-penalty tiers
    patch.scoring = { ...(patch.scoring || {}), dropoutTiers: DEFAULT_CONFIG.scoring.dropoutTiers };
  }
  if (v < 4) patch.timeZone = DEFAULT_CONFIG.timeZone;
  if (v < 4) patch.configVersion = 4;
  return patch;
}

// Find duplicate player records that are provably the same person (they share
// a Firebase uid) and return the merges to collapse them: [{ keep, drop }].
// Keeps the richest record — most games, then a real profile over a bare
// account, then higher loyalty, then the oldest — and folds the rest into it.
export function duplicateMerges(playersById = {}) {
  const groups = {};
  for (const p of Object.values(playersById)) {
    if (!p.uid) continue;
    (groups[p.uid] ||= []).push(p);
  }
  const merges = [];
  for (const group of Object.values(groups)) {
    if (group.length < 2) continue;
    group.sort((a, b) =>
      (b.gamesPlayed || 0) - (a.gamesPlayed || 0) ||
      ((a.account ? 1 : 0) - (b.account ? 1 : 0)) ||
      (b.loyalty || 0) - (a.loyalty || 0) ||
      String(a.createdAt || '').localeCompare(String(b.createdAt || '')));
    const keep = group[0];
    for (const drop of group.slice(1)) merges.push({ keep: keep.id, drop: drop.id });
  }
  return merges;
}

export function withDefaults(config = {}) {
  return {
    ...DEFAULT_CONFIG,
    ...config,
    scoring: { ...DEFAULT_CONFIG.scoring, ...(config.scoring || {}) }
  };
}

export function hoursUntilKickoff(kickoffAt, now = Date.now()) {
  return (new Date(kickoffAt).getTime() - now) / 3_600_000;
}

// The players who took part in a game (both teams; falls back to the result).
export function gamePlayers(g) {
  if (g.teams) return [...new Set([...(g.teams.bibs || []), ...(g.teams.nonbibs || [])])];
  if (g.result) return [...new Set(g.result.confirmed || [])];
  return [];
}

// Recompute every player's loyalty purely from the completed match history,
// applying the played reward plus the weather (adverse) and cold-season bonuses.
// `adverseByGameId` says which games were cold/wet (the caller fetches weather).
// Returns { [playerId]: { loyalty, gamesPlayed } }.
export function recomputeLoyalty(games = [], config = {}, adverseByGameId = {}) {
  const s = withDefaults(config).scoring;
  const totals = {};
  for (const g of games) {
    if (g.status !== 'completed') continue;
    const cold = isColdSeason(g.date || g.completedAt || g.kickoffAt || 0, config);
    const per = s.playedReward + (adverseByGameId[g.id] ? (s.weatherBonus || 0) : 0) + (cold ? (s.coldSeasonBonus || 0) : 0);
    for (const id of gamePlayers(g)) {
      (totals[id] ||= { loyalty: 0, gamesPlayed: 0 });
      totals[id].loyalty += per;
      totals[id].gamesPlayed += 1;
    }
  }
  return totals;
}

// Is this date in the configured cold-season months?
export function isColdSeason(date, config = {}) {
  const months = withDefaults(config).scoring.coldMonths || [];
  return months.includes(new Date(date).getMonth());
}

// Did this sign-up happen inside the "last minute" window before kickoff?
export function isLateSignup(config = {}, joinedAt, kickoffAt) {
  if (!joinedAt || !kickoffAt) return false;
  const s = withDefaults(config).scoring;
  return hoursUntilKickoff(kickoffAt, new Date(joinedAt).getTime()) <= (s.lateSignupHours ?? 24);
}

// Which confirmed players earn the last-minute "stepping in" bonus, and how
// much each. Only rewards genuine gap-filling: if the players who signed up in
// good time already fill the squad, nobody needed to step in, so no bonus. The
// number of bonuses is capped at the number of gaps (capacity minus the count
// of non-late active sign-ups), handed to the highest-ranked late sign-ups.
// Returns { [playerId]: loyaltyAmount }.
export function lateSignupAwards(signups = [], playersById = {}, config = {}, kickoffAt, capacity = 14, pollOpenAt = null) {
  const s = withDefaults(config).scoring;
  const games = s.lateSignupBonusGames || 0;
  const perAward = s.playedReward * games;
  const out = {};
  if (!games || !perAward || !kickoffAt) return out;
  const active = signups.filter(x => x.status !== 'withdrawn');
  const nonLate = active.filter(su => !isLateSignup(config, su.joinedAt, kickoffAt)).length;
  let gaps = Math.max(0, capacity - nonLate);
  if (gaps <= 0) return out;
  for (const r of rankSignups(active, playersById, capacity, { pollOpenAt, config })) {
    if (r.status !== 'confirmed' || gaps <= 0) break;
    if (isLateSignup(config, r.joinedAt, kickoffAt)) { out[r.playerId] = perAward; gaps--; }
  }
  return out;
}

// Bonus loyalty for playing a game in tough conditions. Adverse weather
// (cold/wet) and the cold season stack. Returns the total and human reasons.
export function completionBonus(config = {}, { adverseWeather = false, coldSeason = false } = {}) {
  const s = withDefaults(config).scoring;
  let bonus = 0; const reasons = [];
  if (adverseWeather && s.weatherBonus) { bonus += s.weatherBonus; reasons.push(`adverse weather +${s.weatherBonus}`); }
  if (coldSeason && s.coldSeasonBonus) { bonus += s.coldSeasonBonus; reasons.push(`cold season +${s.coldSeasonBonus}`); }
  return { bonus, reasons };
}

// Which penalty applies to a withdrawal `hours` before kickoff.
export function penaltyForHours(hours, config = DEFAULT_CONFIG) {
  const tiers = withDefaults(config).scoring.dropoutTiers;
  for (const t of tiers) if (hours >= t.hoursBefore) return t;
  return tiers[tiers.length - 1];
}

// Was a sign-up "prompt" — made within promptHours of the poll opening?
export function isPromptSignup(config = {}, joinedAt, pollOpenAt) {
  if (!pollOpenAt || !joinedAt) return true; // no release time known → treat as prompt
  const h = withDefaults(config).promptHours ?? 24;
  return (new Date(joinedAt).getTime() - new Date(pollOpenAt).getTime()) <= h * 3600000;
}

// The loyalty a sign-up carries into the ranking. Sign up promptly (within
// promptHours of the poll opening) and your full loyalty counts; sign up later
// and it counts only `lateLoyaltyFactor` of it — so a keen early sign-up can
// leapfrog a higher-loyalty regular who's slow off the mark.
export function effectiveLoyalty(rawLoyalty = 0, joinedAt, pollOpenAt, config = {}) {
  if (isPromptSignup(config, joinedAt, pollOpenAt)) return rawLoyalty;
  const f = withDefaults(config).lateLoyaltyFactor;
  return rawLoyalty * (Number.isFinite(f) ? f : 0.5);
}

// The heart of it: rank active sign-ups by their *effective* loyalty (desc),
// tie-break by the time they registered. Top `capacity` are confirmed, the rest
// waitlist. A regular who signs up in good time still ranks above a casual who
// got in early — which kills the "fastest tapper wins" problem — but a regular
// who's slow (past the prompt window) has their loyalty halved, opening the door
// to keen early birds. Pass opts.pollOpenAt (the poll's release time) + config
// to enable this; without it, ranking falls back to raw loyalty.
export function rankSignups(signups = [], playersById = {}, capacity = 14, opts = {}) {
  const { pollOpenAt = null, config = {} } = opts;
  const active = signups
    .filter(s => s.status !== 'withdrawn' && s.status !== 'out')
    .map(s => {
      const player = playersById[s.playerId];
      const eff = pollOpenAt && player ? effectiveLoyalty(player.loyalty, s.joinedAt, pollOpenAt, config) : (player ? player.loyalty : 0);
      return { ...s, player, eff, prompt: isPromptSignup(config, s.joinedAt, pollOpenAt) };
    })
    .filter(s => s.player);

  active.sort((a, b) => {
    if (b.eff !== a.eff) return b.eff - a.eff;
    return new Date(a.joinedAt) - new Date(b.joinedAt);
  });

  return active.map((s, i) => ({
    playerId: s.playerId,
    name: s.player.name,
    loyalty: s.player.loyalty,
    effLoyalty: s.eff,
    prompt: s.prompt,
    gamesPlayed: s.player.gamesPlayed || 0,
    joinedAt: s.joinedAt,
    rank: i + 1,
    status: i < capacity ? 'confirmed' : 'waitlist'
  }));
}

// The reserve list for a finalised line-up: available sign-ups (in loyalty
// rank order) who are NOT on the team sheet. So anyone the organiser placed
// into a team — even a waitlisted player promoted into the squad, or a
// last-minute add-in — drops off the reserves, and anyone taken out of the
// squad rejoins them. Keeps the announcement's reserves from duplicating
// names already in the line-up. Returns player names.
export function lineupReserves(signups = [], playersById = {}, teams = {}, capacity = 14, opts = {}) {
  const inTeam = new Set([...(teams.bibs || []), ...(teams.nonbibs || [])]);
  return rankSignups(signups, playersById, capacity, opts)
    .filter(r => !inTeam.has(r.playerId))
    .map(r => r.name);
}

// The "prompt sign-up" reward: a keen reserve who signed up promptly but didn't
// make the squad gets the played reward PLUS the prompt bonus — i.e. one more
// point than the players who actually played. This is the incentive that keeps
// new/keen players signing up (and softens the disappointment of missing out),
// so they climb and eventually get a game. Returns { [playerId]: loyaltyAmount }.
export function promptSignupAwards(signups = [], playersById = {}, config = {}, pollOpenAt = null, capacity = 14, playedIds = null) {
  const s = withDefaults(config).scoring;
  const bonus = Number(s.promptBonus) || 0;
  const out = {};
  if (!bonus) return out;
  const award = (Number(s.playedReward) || 0) + bonus;
  // "Didn't play" is the actual team sheet when the organiser finalised it
  // (they may have added/removed people); otherwise it's the ranked reserves.
  const played = playedIds ? new Set(playedIds) : null;
  for (const r of rankSignups(signups, playersById, capacity, { pollOpenAt, config })) {
    const missedOut = played ? !played.has(r.playerId) : r.status === 'waitlist';
    if (missedOut && r.prompt) out[r.playerId] = award;
  }
  return out;
}

// Decide the format — 5, 7 or 8-a-side — from turnout and preferences.
//
//  · Turnout is the number of sign-ups who are in (not out / withdrawn).
//  · 14 = a full 7-a-side, 16 = a full 8-a-side, 10 = a 5-a-side.
//  · 7-a-side is the weekly default. It only flips to 8-a-side when there are
//    enough bodies (>=16) AND the loyalty behind the "8" camp beats the loyalty
//    behind the "7" camp by MORE than the `eightASideBias` multiple (1.25). So
//    it takes an overwhelming, loyalty-weighted preference to override the
//    default — a slim majority won't do it.
//  · Until the squad deadline (config.squadLockTime the day before — Monday
//    10:00) it stays 7-a-side however few are in, so there's time to fill it.
//  · Only once the deadline has passed with fewer than config.fiveASideBelow
//    (13) in does it drop to 5-a-side: the top 10 by the usual loyalty ranking
//    play, the rest go to the bench. 5-a-side needs an alternative (smaller)
//    pitch — `needsPitch` flags that.
//  · Before the deadline, with fewer than 13 in, `atRisk` is set: the squad is
//    14 for now but anyone below 10th could drop to the bench if it stays short.
//    `opts` = { kickoffAt, now } supplies the deadline; without a kickoff the
//    deadline is taken as not yet reached.
//
// A player's preference comes from the sign-up (`formatPref`, a per-week
// override) or the player's standing `formatPref` (7 or 8); anyone with no
// preference is happy with the default and counts for neither camp.
export function recommendedFormat(signups = [], playersById = {}, config = DEFAULT_CONFIG, opts = {}) {
  const c = withDefaults(config);
  const minFor7 = Number(c.fiveASideBelow) > 0 ? Number(c.fiveASideBelow) : 13;
  const cutoffISO = opts.kickoffAt ? squadLockCutoffISO(opts.kickoffAt, c) : null;
  const pastDeadline = !!cutoffISO && asTime(opts.now || new Date()) >= new Date(cutoffISO).getTime();
  const bias = Number(c.eightASideBias) > 0 ? Number(c.eightASideBias) : 1.25;
  const avail = signups.filter(s => s && s.status !== 'out' && s.status !== 'withdrawn');
  const count = avail.length;

  // Loyalty (and headcount) behind each of the 7- vs 8-a-side camps.
  let pts7 = 0, pts8 = 0, n7 = 0, n8 = 0;
  for (const s of avail) {
    const p = playersById[s.playerId];
    const pref = Number(s.formatPref) || (p && Number(p.formatPref)) || 0;
    const loyalty = p ? (Number(p.loyalty) || 0) : 0;
    if (pref === 8) { pts8 += loyalty; n8++; }
    else if (pref === 7) { pts7 += loyalty; n7++; }
  }
  const wantsEight = pts8 > pts7 * bias;
  const threshold = pts7 * bias;

  let format, capacity, needsPitch = false, note = '';
  if (count >= 16 && wantsEight) {
    format = 8; capacity = 16;
    note = `The loyalty behind 8-a-side (${pts8}) beats 7-a-side's ${pts7} × ${bias} = ${round1(threshold)}, so it flips to 8.`;
  } else if (count < minFor7 && pastDeadline) {
    format = 5; capacity = 10; needsPitch = true;
    note = `Only ${count} in at the squad deadline — under ${minFor7}, so it's 5-a-side: the top 10 play, if a smaller pitch can be found; otherwise change the date/time or cancel.`;
  } else if (count < minFor7) {
    format = 7; capacity = 14;
    note = `Only ${count} in so far. We need to get to at least ${minFor7} by the squad deadline to have a chance of this being 7-a-side; if we're still under ${minFor7} then, it drops to 5-a-side and only the top 10 play.`;
  } else {
    format = 7; capacity = 14;
    note = (n8 && count < 16)
      ? `${n8} would prefer 8-a-side, but there aren't ${16} in for it — staying 7-a-side.`
      : `7-a-side is the weekly default; the 8-camp's loyalty (${pts8}) doesn't clear ${pts7} × ${bias} = ${round1(threshold)}.`;
  }
  const atRisk = !pastDeadline && count < minFor7;
  return { format, capacity, count, wantsEight, pts7, pts8, n7, n8, eightBias: bias, threshold, needsPitch, note, atRisk, minFor7, pastDeadline, deadlineISO: cutoffISO };
}

function round1(n) { return Math.round(n * 10) / 10; }

// The squad size to actually use for a game. While the organiser hasn't locked
// it (game.capacityLocked), it follows the recommended format live: 14 by
// default, 16 on a winning 8-a-side vote, and 10 only once the squad deadline
// has passed with too few in. Once locked (a manual size, or "finalise"), the
// stored capacity wins. Falls back to the config default when there's no game.
export function effectiveCapacity(game, signups = [], playersById = {}, config = DEFAULT_CONFIG, now = new Date()) {
  if (!game) return withDefaults(config).capacity;
  if (game.capacityLocked) return Number(game.capacity) || withDefaults(config).capacity;
  return recommendedFormat(signups, playersById, config, { kickoffAt: game.kickoffAt, now }).capacity;
}

// Map a ranked list to { playerId: 'confirmed' | 'waitlist' } for diffing.
export function statusMap(ranked = []) {
  const m = {};
  for (const r of ranked) m[r.playerId] = r.status;
  return m;
}

// Compare two status maps and return the transitions worth notifying about.
// We only care about players who moved between confirmed and waitlist while
// still signed up — that's a promotion or a bump caused by someone else.
// Brand-new sign-ups (no previous status) are self-initiated, so we skip them.
export function diffStatuses(prev = {}, curr = {}) {
  const changes = [];
  for (const [playerId, to] of Object.entries(curr)) {
    const from = prev[playerId];
    if (!from || from === to) continue;
    if (from === 'waitlist' && to === 'confirmed') changes.push({ playerId, from, to, kind: 'promoted' });
    else if (from === 'confirmed' && to === 'waitlist') changes.push({ playerId, from, to, kind: 'bumped' });
  }
  return changes;
}

// Freeze the outcome of a game at completion time so history stays accurate
// (it doesn't depend on today's loyalty). Returns { confirmed, reserves }.
export function finalResult(ranked = []) {
  return {
    confirmed: ranked.filter(r => r.status === 'confirmed').map(r => r.playerId),
    reserves: ranked.filter(r => r.status === 'waitlist').map(r => r.playerId)
  };
}

// Per-player attendance stats from the archived completed games, using the
// frozen result recorded on each game (see finalResult / completeGame).
export function playerStats(playerId, games = []) {
  let played = 0, invited = 0, dropouts = 0, total = 0;
  const history = [];
  for (const g of games) {
    if (g.status !== 'completed' || !g.result) continue;
    total += 1; // every completed game the club has played
    const signup = (g.signups || []).find(s => s.playerId === playerId);
    // Prefer the denormalized withdrawnIds (so history loads don't need signups);
    // fall back to the per-signup status for older games / the live game object.
    const withdrew = Array.isArray(g.withdrawnIds)
      ? g.withdrawnIds.includes(playerId)
      : !!(signup && signup.status === 'withdrawn');
    const wasConfirmed = g.result.confirmed.includes(playerId);
    const wasReserve = g.result.reserves.includes(playerId);
    if (!wasConfirmed && !wasReserve && !withdrew && !signup) continue; // wasn't involved
    invited += 1;
    if (wasConfirmed) played += 1;
    if (withdrew) dropouts += 1;
    history.push({ gameId: g.id, dateLabel: g.dateLabel, kickoffAt: g.kickoffAt, date: g.date, completedAt: g.completedAt, played: wasConfirmed, reserve: wasReserve && !wasConfirmed, withdrew });
  }
  history.sort((a, b) => new Date(b.completedAt || 0) - new Date(a.completedAt || 0));
  // Attendance is turnout across ALL the club's games, not just those you were in.
  return { played, invited, dropouts, total, attendancePct: total ? Math.round(played / total * 100) : 0, history };
}

// Organiser-only player attributes, each rated /20. Missing → treated as 10.
export const ATTRS = ['fitness', 'skill', 'strength', 'speed'];
export function attrOverall(player) {
  const a = (player && player.attrs) || {};
  return ATTRS.reduce((s, k) => s + (Number.isFinite(a[k]) ? a[k] : 10), 0);
}

// Split a set of players into two balanced sides (bibs / nonbibs) by overall
// rating. Greedy: strongest first, each goes to the smaller side, or — when
// sides are level — to the one with the lower running total. Keeps sizes
// within one of each other and totals close.
export function balanceTeams(playerIds = [], playersById = {}) {
  const players = playerIds
    .map(id => ({ id, o: attrOverall(playersById[id]) }))
    .sort((a, b) => b.o - a.o || String(a.id).localeCompare(String(b.id)));
  const bibs = [], nonbibs = []; let bt = 0, nt = 0;
  for (const p of players) {
    if (bibs.length < nonbibs.length) { bibs.push(p.id); bt += p.o; }
    else if (nonbibs.length < bibs.length) { nonbibs.push(p.id); nt += p.o; }
    else if (bt <= nt) { bibs.push(p.id); bt += p.o; }
    else { nonbibs.push(p.id); nt += p.o; }
  }
  return { bibs, nonbibs, bibsTotal: bt, nonbibsTotal: nt };
}

// Win/loss analytics from games that recorded two teams + a score.
// Each such game has teams:{bibs:[ids],nonbibs:[ids]} and scores:{bibs,nonbibs}.
export function playerAnalytics(playerId, games = []) {
  const rel = games
    .filter(g => g.status === 'completed' && g.teams && g.scores)
    // Oldest → newest. Games completed in-app have no `date`, so fall back to
    // completedAt/kickoffAt — otherwise the chronological order (and with it the
    // form guide and current streak) breaks. Sort before mapping so the entries
    // stay clean.
    .slice()
    .sort((a, b) => new Date(a.date || a.completedAt || a.kickoffAt || 0) - new Date(b.date || b.completedAt || b.kickoffAt || 0))
    .map(g => {
      const side = (g.teams.bibs || []).includes(playerId) ? 'bibs'
        : (g.teams.nonbibs || []).includes(playerId) ? 'nonbibs' : null;
      if (!side) return null;
      const other = side === 'bibs' ? 'nonbibs' : 'bibs';
      const gf = g.scores[side], ga = g.scores[other];
      const pg = playerLine(g, playerId).g; // personal goals this game
      return { date: g.date, dateLabel: g.dateLabel, gf, ga, pg, outcome: gf > ga ? 'W' : gf < ga ? 'L' : 'D' };
    })
    .filter(Boolean);

  const played = rel.length;
  const wins = rel.filter(r => r.outcome === 'W').length;
  const draws = rel.filter(r => r.outcome === 'D').length;
  const losses = rel.filter(r => r.outcome === 'L').length;
  const gf = rel.reduce((s, r) => s + r.gf, 0);
  const ga = rel.reduce((s, r) => s + r.ga, 0);
  const pg = rel.reduce((s, r) => s + r.pg, 0); // total personal goals

  let longestWin = 0, longestUnbeaten = 0, w = 0, u = 0;
  for (const r of rel) {
    w = r.outcome === 'W' ? w + 1 : 0; longestWin = Math.max(longestWin, w);
    u = r.outcome !== 'L' ? u + 1 : 0; longestUnbeaten = Math.max(longestUnbeaten, u);
  }
  let current = { type: null, count: 0 };
  for (let i = rel.length - 1; i >= 0; i--) {
    if (current.type === null) current = { type: rel[i].outcome, count: 1 };
    else if (rel[i].outcome === current.type) current.count++;
    else break;
  }
  return {
    played, wins, draws, losses,
    winPct: played ? Math.round(wins / played * 100) : 0,
    gf, ga, gd: gf - ga, pg,
    currentStreak: current, longestWin, longestUnbeaten,
    form: rel.slice(-6).reverse().map(r => r.outcome),   // newest first
    log: rel.slice().reverse()
  };
}

// Per-player match performance stats, in priority order (goals first). Stored
// per game as game.stats[playerId] = { g, a, sv, ... }. Realistically only the
// early ones (goals, assists) get filled in each week; the rest when we have it.
export const STATS = [
  { key: 'g', label: 'Goals', short: 'G' },
  { key: 'a', label: 'Assists', short: 'A' },
  { key: 'sv', label: 'Saves', short: 'Sv' },
  { key: 'sh', label: 'Shots', short: 'Sh' },
  { key: 'sot', label: 'On target', short: 'SoT' },
  { key: 'tkl', label: 'Tackles', short: 'Tkl' },
  { key: 'blk', label: 'Blocks', short: 'Blk' },
  { key: 'pass', label: 'Passes', short: 'Pass' },
  { key: 'passc', label: 'Passes completed', short: 'Pass✓' },
  { key: 'pp', label: 'Progressive passes', short: 'PP' },
  { key: 'ppc', label: 'Prog. passes completed', short: 'PP✓' },
  { key: 'ww', label: 'Hit woodwork', short: 'WW' }
];

// A player's rating for one game: the average of their self-rating and the
// Statto's rating when both exist, otherwise whichever one is present (1–5),
// or null when neither has been given.
export function effectiveRating(g, playerId) {
  if (!g) return null;
  const self = g.selfRatings && Number(g.selfRatings[playerId]);
  const statto = g.stattoRatings && Number(g.stattoRatings[playerId]);
  const vals = [self, statto].filter(v => Number.isFinite(v) && v > 0);
  if (!vals.length) return null;
  return vals.reduce((a, b) => a + b, 0) / vals.length;
}

// Was this player named man of the match in this game?
export function isMotm(g, playerId) {
  return Array.isArray(g && g.motm) && g.motm.includes(playerId);
}

// --- player-entered goals & assists ----------------------------------------
// Players can log their own goals and assists for games they played (stored
// per game as selfStats: { playerId: { g, a, at } }), so the organiser and the
// Statto don't have to chase everyone. Official numbers always win: a stat line
// from the Statto/organiser (g.stats) or the quick scorer entry (g.goals) for
// that player overrides what they entered themselves.
export const SELF_STAT_MAX = 20;

// The goals/assists that count for a player in a game, and where they came from:
// 'official' (Statto/organiser), 'self' (the player), or null (nothing logged).
export function playerLine(g, playerId) {
  const st = g && g.stats && g.stats[playerId];
  if (st) return { g: Number(st.g) || 0, a: Number(st.a) || 0, source: 'official' };
  const quick = g && g.goals && Number(g.goals[playerId]);
  if (quick > 0) return { g: quick, a: 0, source: 'official' };
  const self = g && g.selfStats && g.selfStats[playerId];
  if (self) return { g: Number(self.g) || 0, a: Number(self.a) || 0, source: 'self' };
  return { g: 0, a: 0, source: null };
}

// Everyone who scored in a game, as [[playerId, goals], …], most goals first —
// for the scorer lines on This week, the match record and the Statto's list.
// Uses playerLine, so a player's own entry shows up unless the Statto or
// organiser has recorded them (then theirs does).
export function gameScorers(g) {
  if (!g) return [];
  const ids = new Set([
    ...((g.teams && g.teams.bibs) || []), ...((g.teams && g.teams.nonbibs) || []),
    ...Object.keys(g.stats || {}), ...Object.keys(g.goals || {}), ...Object.keys(g.selfStats || {})
  ]);
  return [...ids].map(id => [id, playerLine(g, id).g]).filter(([, n]) => n > 0).sort((a, b) => b[1] - a[1]);
}

// Clamp a player's own entry to a sane whole number.
export function cleanSelfStat(v) {
  const n = Math.floor(Number(v));
  return Number.isFinite(n) ? Math.min(SELF_STAT_MAX, Math.max(0, n)) : 0;
}

// The score the players' goals add up to: each side's goals (as playerLine
// counts them) plus own goals by the other side. `goals` is the total, so a
// game where nobody has logged anything reads as nothing, not 0–0.
export function playersScore(g) {
  const bibs = (g && g.teams && g.teams.bibs) || [], nonbibs = (g && g.teams && g.teams.nonbibs) || [];
  const og = id => (g.ownGoals && Number(g.ownGoals[id])) || 0;
  const side = (mine, theirs) => mine.reduce((n, id) => n + playerLine(g, id).g, 0) + theirs.reduce((n, id) => n + og(id), 0);
  const s = { bibs: side(bibs, nonbibs), nonbibs: side(nonbibs, bibs) };
  return { ...s, goals: s.bibs + s.nonbibs };
}

// Is this game's score the organiser's own (an override), rather than filled in
// from the players' goals? Any score without the scoresAuto flag counts as the
// organiser's — that includes every score entered before this feature existed.
export function scoreIsManual(g) {
  return !!(g && g.scores && !g.scoresAuto);
}

// What to write to a game so its score follows the players' goals — or null if
// nothing should change (the organiser set the score, or it's already right).
// Clears an automatic score if every goal it was built from has been taken back.
export function autoScorePatch(g) {
  if (!g || scoreIsManual(g) || !g.teams) return null;
  const ps = playersScore(g);
  if (!ps.goals) return g.scores ? { scores: null, scoresAuto: false } : null;
  const next = { bibs: ps.bibs, nonbibs: ps.nonbibs };
  if (g.scores && g.scoresAuto && g.scores.bibs === next.bibs && g.scores.nonbibs === next.nonbibs) return null;
  return { scores: next, scoresAuto: true };
}

// The organiser set the score, but the players' goals add up to something else:
// worth flagging so they can check it (and switch to the players' total).
export function scoreDiscrepancy(g) {
  if (!scoreIsManual(g) || !g.teams) return null;
  const ps = playersScore(g);
  if (!ps.goals) return null;
  if (Number(g.scores.bibs) === ps.bibs && Number(g.scores.nonbibs) === ps.nonbibs) return null;
  return { recorded: { bibs: Number(g.scores.bibs), nonbibs: Number(g.scores.nonbibs) }, players: { bibs: ps.bibs, nonbibs: ps.nonbibs } };
}

// The Statto's and organiser's forms re-submit whatever score is showing. Only
// treat it as the organiser overriding the score when it actually differs from
// an automatic one — saving other stats mustn't freeze an auto score in place.
export function isScoreOverride(g, scores) {
  if (!scores) return false;
  const b = Number(scores.bibs), n = Number(scores.nonbibs);
  if (g && g.scores && g.scoresAuto && Number(g.scores.bibs) === b && Number(g.scores.nonbibs) === n) return false;
  return true;
}

// Everything a Statto/organiser stats save should write to a game: the edit
// itself, the score (an override, or recalculated if it follows the players),
// and the scoresAuto flag. `edit` is { scores, goals, stats, highlights,
// stattoRatings, motm, ownGoals }; undefined fields are left alone.
export function statsEditPatch(g, edit = {}) {
  const patch = {};
  for (const k of ['goals', 'stats', 'highlights', 'stattoRatings', 'motm', 'ownGoals']) {
    if (edit[k] !== undefined && (k === 'highlights' || k === 'stattoRatings' || k === 'motm' || k === 'ownGoals' || edit[k])) patch[k] = edit[k];
  }
  if (isScoreOverride(g, edit.scores)) {
    patch.scores = { bibs: Number(edit.scores.bibs), nonbibs: Number(edit.scores.nonbibs) };
    patch.scoresAuto = false;
    return patch;
  }
  const auto = autoScorePatch({ ...g, ...patch });
  return auto ? { ...patch, ...auto } : patch;
}

// The organiser choosing the players' total over their own score.
export function useAutoScorePatch(g) {
  if (!g || !playersScore(g).goals) return {}; // nothing logged: keep the organiser's score
  return autoScorePatch({ ...g, scoresAuto: true }) || { scoresAuto: true };
}

// Completed games a player played (on the team sheet), most recent first —
// the ones they can log goals and assists for.
export function selfStatGames(games = [], playerId) {
  return games
    .filter(g => g.status === 'completed' && g.teams && ((g.teams.bibs || []).includes(playerId) || (g.teams.nonbibs || []).includes(playerId)))
    .slice()
    .sort((a, b) => new Date(b.date || b.completedAt || b.kickoffAt || 0) - new Date(a.date || a.completedAt || a.kickoffAt || 0));
}

// Sum a player's stats across all games that have them recorded, plus the
// season-long extras: average rating, man-of-the-match count and own goals.
export function playerPerformance(playerId, games = []) {
  const t = {}; for (const s of STATS) t[s.key] = 0;
  let n = 0, ratingSum = 0, ratingGames = 0, motm = 0, og = 0, appearances = 0;
  for (const g of games) {
    if (g.status !== 'completed') continue;
    // Games played: on the team sheet (or the result) — counts whether or not
    // any goals/stats were logged, so a player who turned out and didn't score
    // still shows a game played.
    if (gamePlayers(g).includes(playerId)) appearances++;
    const st = g.stats && g.stats[playerId];
    if (st) {
      // Full stat line. (When it's present, g.goals is derived from it, so we
      // read goals from here — never both — to avoid double-counting.)
      n++;
      for (const s of STATS) t[s.key] += Number(st[s.key]) || 0;
    } else {
      // No full line, but a goal logged via the quick scorer entry (g.goals)
      // still counts the game as recorded and the goal toward the total —
      // that's the usual weekly case where only goals get noted. Failing that,
      // the player's own entry (selfStats) counts.
      const gq = (g.goals && Number(g.goals[playerId])) || 0;
      const self = g.selfStats && g.selfStats[playerId];
      if (gq > 0) { n++; t.g += gq; }
      else if (self) { n++; t.g += Number(self.g) || 0; t.a += Number(self.a) || 0; }
    }
    const r = effectiveRating(g, playerId);
    if (r != null) { ratingSum += r; ratingGames++; }
    if (isMotm(g, playerId)) motm++;
    og += (g.ownGoals && Number(g.ownGoals[playerId])) || 0;
  }
  t.games = n;
  t.appearances = appearances;
  t.passPct = t.pass ? Math.round(t.passc / t.pass * 100) : 0;
  t.ppPct = t.pp ? Math.round(t.ppc / t.pp * 100) : 0;
  t.sotPct = t.sh ? Math.round(t.sot / t.sh * 100) : 0;
  t.ratingGames = ratingGames;
  t.rating = ratingGames ? Math.round(ratingSum / ratingGames * 10) / 10 : 0;
  t.motm = motm;
  t.og = og;
  return t;
}

// Build a per-player stats index in one pass over history, so screens don't
// recompute analytics on every render. Returns IDs only (names are resolved at
// render time). For each player: the existing analytics/performance/attendance
// (reused verbatim, so output is identical to computing them ad hoc), plus a
// teammates matrix (same-side co-appearances), an opponents matrix (faced), and
// a chronological per-game `series` for the form-over-time plots.
export function buildStatsIndex(games = [], playersById = {}) {
  // Completed games with two teams and a score, oldest first.
  const rel = games
    .filter(g => g.status === 'completed' && g.teams && g.scores)
    .slice()
    .sort((a, b) => new Date(a.date || a.completedAt || 0) - new Date(b.date || b.completedAt || 0));

  const acc = {}; // id -> { teammates:{}, opponents:{}, series:[] }
  const ensure = id => (acc[id] ||= { teammates: {}, opponents: {}, series: [] });
  const credit = (bucket, key, outcome) => {
    const m = (bucket[key] ||= { id: key, games: 0, wins: 0, draws: 0, losses: 0 });
    m.games++; if (outcome === 'W') m.wins++; else if (outcome === 'D') m.draws++; else m.losses++;
  };

  for (const g of rel) {
    const bibs = g.teams.bibs || [], nonbibs = g.teams.nonbibs || [];
    for (const side of ['bibs', 'nonbibs']) {
      const mine = side === 'bibs' ? bibs : nonbibs;
      const theirs = side === 'bibs' ? nonbibs : bibs;
      const other = side === 'bibs' ? 'nonbibs' : 'bibs';
      const gf = Number(g.scores[side]) || 0, ga = Number(g.scores[other]) || 0;
      const outcome = gf > ga ? 'W' : gf < ga ? 'L' : 'D';
      for (const id of mine) {
        const rec = ensure(id);
        for (const t of mine) if (t !== id) credit(rec.teammates, t, outcome);
        for (const o of theirs) credit(rec.opponents, o, outcome);
        const pg = playerLine(g, id).g;
        rec.series.push({ date: g.date, dateLabel: g.dateLabel, gf, ga, pg, outcome, rating: effectiveRating(g, id) });
      }
    }
  }

  const withPct = m => ({ ...m, winPct: m.games ? Math.round(m.wins / m.games * 100) : 0 });
  const rank = obj => Object.values(obj).map(withPct)
    .sort((a, b) => b.games - a.games || b.winPct - a.winPct || String(a.id).localeCompare(String(b.id)));

  const out = { version: rel.length, players: {} };
  const ids = new Set([...Object.keys(playersById), ...Object.keys(acc)]);
  for (const id of ids) {
    const rec = acc[id] || { teammates: {}, opponents: {}, series: [] };
    let cumPts = 0, cumGD = 0; const recent = [];
    const series = rec.series.map(s => {
      cumPts += s.outcome === 'W' ? 3 : s.outcome === 'D' ? 1 : 0;
      cumGD += s.gf - s.ga;
      recent.push(s.outcome === 'W' ? 1 : 0);
      const last = recent.slice(-5);
      const rollWin = Math.round(last.reduce((a, b) => a + b, 0) / last.length * 100);
      return { ...s, cumPts, cumGD, rollWin };
    });
    out.players[id] = {
      analytics: playerAnalytics(id, games),
      performance: playerPerformance(id, games),
      attendance: playerStats(id, games),
      teammates: rank(rec.teammates),
      opponents: rank(rec.opponents),
      series
    };
  }
  return out;
}

const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

// Scheduling is club-local rather than device-local. This keeps the browser,
// GitHub Actions and organisers travelling outside the UK aligned through DST.
export function clubTimeZone(config = DEFAULT_CONFIG) {
  const candidate = String(withDefaults(config).timeZone || DEFAULT_CONFIG.timeZone).trim();
  try {
    Intl.DateTimeFormat('en-GB', { timeZone: candidate }).format();
    return candidate;
  } catch {
    return DEFAULT_CONFIG.timeZone;
  }
}

function zonedParts(date, timeZone) {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone, weekday: 'long', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23'
  }).formatToParts(date);
  const get = type => parts.find(p => p.type === type)?.value;
  return {
    year: Number(get('year')), month: Number(get('month')), day: Number(get('day')),
    hour: Number(get('hour')), minute: Number(get('minute')), second: Number(get('second')),
    weekday: get('weekday')
  };
}

function civilDateShift({ year, month, day }, days) {
  const d = new Date(Date.UTC(year, month - 1, day + days));
  return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate() };
}

// Convert a club-wall-clock date and time into an absolute ISO time. Weekly
// evening sessions avoid ambiguous DST transition hours; a second pass still
// ensures the current offset is used after a seasonal clock change.
function zonedISO({ year, month, day, hour, minute }, timeZone) {
  const wallUtc = Date.UTC(year, month - 1, day, hour, minute, 0);
  const offsetAt = instant => {
    const p = zonedParts(new Date(instant), timeZone);
    return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - instant;
  };
  let instant = wallUtc - offsetAt(wallUtc);
  instant = wallUtc - offsetAt(instant);
  return new Date(instant).toISOString();
}

function timeParts(value, fallbackHour) {
  const [rawHour, rawMinute] = String(value || '').split(':').map(Number);
  return {
    hour: Number.isInteger(rawHour) && rawHour >= 0 && rawHour <= 23 ? rawHour : fallbackHour,
    minute: Number.isInteger(rawMinute) && rawMinute >= 0 && rawMinute <= 59 ? rawMinute : 0
  };
}

// Convert a datetime-local field into an absolute instant using the club clock,
// not the organiser's browser clock. Returns null for an invalid entry.
export function clubDateTimeToISO(value, config = DEFAULT_CONFIG) {
  const m = String(value || '').trim().match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/);
  if (!m) return null;
  const [year, month, day, hour, minute] = m.slice(1).map(Number);
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59) return null;
  return zonedISO({ year, month, day, hour, minute }, clubTimeZone(config));
}

// Format an absolute instant for a datetime-local field in the club timezone.
export function clubDateTimeInput(iso, config = DEFAULT_CONFIG) {
  const d = new Date(iso); if (Number.isNaN(d.getTime())) return '';
  const p = zonedParts(d, clubTimeZone(config));
  const pad = n => String(n).padStart(2, '0');
  return `${p.year}-${pad(p.month)}-${pad(p.day)}T${pad(p.hour)}:${pad(p.minute)}`;
}

// When the squad is set each week: config.squadLockTime (default 10:00) on the
// club-calendar day before kickoff — so Monday 10am for the usual Tuesday game.
export function squadLockCutoffISO(kickoffAt, config = DEFAULT_CONFIG) {
  const d = new Date(kickoffAt); if (Number.isNaN(d.getTime())) return null;
  const c = withDefaults(config), timeZone = clubTimeZone(c);
  const local = zonedParts(d, timeZone);
  const prior = civilDateShift(local, -1);
  const { hour, minute } = timeParts(c.squadLockTime, 10);
  return zonedISO({ ...prior, hour, minute }, timeZone);
}

// Should the "squad's set — here's where you stand" notices go out now? Once
// the deadline has passed and before kickoff, for a poll that was already open
// before the deadline (a poll opened afterwards has no "set" moment to report).
// Only within SQUAD_SET_WINDOW_HOURS of the deadline: if the notifier was down
// for longer, a "you're in" a day late would just confuse people.
export const SQUAD_SET_WINDOW_HOURS = 12;
export function squadSetDue(game, now = new Date(), config = DEFAULT_CONFIG) {
  if (!game || !game.kickoffAt || (game.status !== 'open' && game.status !== 'locked')) return false;
  const cutoff = new Date(squadLockCutoffISO(game.kickoffAt, config)).getTime();
  const kickoff = new Date(game.kickoffAt).getTime();
  const t = asTime(now);
  if (!Number.isFinite(cutoff) || t < cutoff || t >= kickoff) return false;
  if (t - cutoff > SQUAD_SET_WINDOW_HOURS * 3600000) return false;
  if (game.createdAt && new Date(game.createdAt).getTime() >= cutoff) return false;
  return true;
}

// The per-player "squad's set" messages: everyone in the squad hears they're
// in, and each reserve hears their place in the queue. Returns
// [{ playerId, title, heading, body }], ranked order.
export function squadSetMessages(ranked = [], game = {}, config = DEFAULT_CONFIG) {
  const label = game.dateLabel || 'this week';
  const at = game.venue ? ` at ${game.venue}` : '';
  const when = game.kickoffAt
    ? new Date(game.kickoffAt).toLocaleString('en-GB', { weekday: 'long', hour: '2-digit', minute: '2-digit', timeZone: clubTimeZone(withDefaults(config)) })
    : label;
  const out = [];
  let reserve = 0;
  for (const r of ranked) {
    if (r.status === 'confirmed') {
      out.push({ playerId: r.playerId, title: `You're in ✅ — ${label}`, heading: "You're in the squad",
        body: `The squad's set and you're in for ${when}${at}. If you can't make it any more, withdraw in the app as soon as you can so a reserve can take your place.` });
    } else if (r.status === 'waitlist') {
      reserve++;
      out.push({ playerId: r.playerId, title: `You're reserve #${reserve} — ${label}`, heading: `You're reserve #${reserve}`,
        body: `The squad's set for ${when}${at}, and you're reserve #${reserve}. If someone drops out you'll move up automatically, and we'll tell you straight away.` });
    }
  }
  return out;
}

export function nextKickoffISO(config = DEFAULT_CONFIG, now = new Date()) {
  const c = withDefaults(config), timeZone = clubTimeZone(c);
  const local = zonedParts(now, timeZone);
  const targetDow = DAYS.indexOf(c.gameDay);
  const { hour, minute } = timeParts(c.kickoff, 20);
  let add = ((targetDow < 0 ? 2 : targetDow) - DAYS.indexOf(local.weekday) + 7) % 7;
  let civil = civilDateShift(local, add);
  let result = zonedISO({ ...civil, hour, minute }, timeZone);
  if (new Date(result) <= now) {
    civil = civilDateShift(civil, 7);
    result = zonedISO({ ...civil, hour, minute }, timeZone);
  }
  return result;
}

export function nextGameLabel(config = DEFAULT_CONFIG, now = new Date()) {
  return dayLabel(nextKickoffISO(withDefaults(config), now), config);
}

// "Tue 6 Oct" (or "Tue 6 Oct 2026" with { year: true }) for a moment,
// on the club's calendar. Month names are spelt out here rather than left to
// the browser, which writes September as "Sep" on some devices and "Sept" on
// others.
const MONTHS_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export function dayLabel(iso, config = DEFAULT_CONFIG, { year = false, timeZone } = {}) {
  const d = new Date(iso);
  if (!iso || Number.isNaN(d.getTime())) return '';
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone: timeZone || clubTimeZone(withDefaults(config)), weekday: 'long', day: 'numeric', month: 'numeric', year: 'numeric' }).formatToParts(d);
  const get = t => parts.find(p => p.type === t)?.value;
  return `${get('weekday').slice(0, 3)} ${Number(get('day'))} ${MONTHS_SHORT[Number(get('month')) - 1]}${year ? ` ${get('year')}` : ''}`;
}

// How a game's date is shown in History and on match records: worked out from
// when it actually kicked off, with the year — so a game opened with a
// placeholder label ("Tuesday game") still shows its real date, and seasons
// don't run together. Falls back to the stored label if there's no date.
export function gameDateLabel(game, config = DEFAULT_CONFIG) {
  if (!game) return '';
  const fromKickoff = game.kickoffAt ? dayLabel(game.kickoffAt, config, { year: true }) : '';
  if (fromKickoff) return fromKickoff;
  // Imported games carry just a calendar date (YYYY-MM-DD): read it as that day.
  if (/^\d{4}-\d{2}-\d{2}$/.test(game.date || '')) return dayLabel(`${game.date}T12:00:00Z`, config, { year: true, timeZone: 'UTC' });
  return game.dateLabel || '';
}

// The most recent occurrence of `dayName` at HH:MM in the club's timezone.
export function mostRecentWeekly(dayName, time, now = new Date(), timeZone = DEFAULT_CONFIG.timeZone) {
  const zone = clubTimeZone({ timeZone });
  const local = zonedParts(now, zone);
  const dow = DAYS.indexOf(dayName);
  const { hour, minute } = timeParts(time, 0);
  let back = (DAYS.indexOf(local.weekday) - (dow < 0 ? 5 : dow) + 7) % 7;
  let civil = civilDateShift(local, -back);
  let result = zonedISO({ ...civil, hour, minute }, zone);
  if (back === 0 && new Date(result) > now) {
    civil = civilDateShift(civil, -7);
    result = zonedISO({ ...civil, hour, minute }, zone);
  }
  return new Date(result);
}

// Decide whether the notifier should auto-open a new poll right now.
// Returns { kickoffAt, dateLabel } when it should, or null when it should not.
// Guard: never opens while last week's game is still open/locked (unresolved) —
// the organiser needs to record the result first, which banks loyalty. Once the
// previous game is completed or cancelled, opening becomes safe.
export function autoOpenPlan(config, currentGame, now = new Date(), alreadyOpenedKickoff = null) {
  const c = withDefaults(config);
  if (currentGame && currentGame.status !== 'completed' && currentGame.status !== 'cancelled') return null;
  const openMoment = mostRecentWeekly(c.pollOpenDay, c.pollOpenTime, now, clubTimeZone(c));
  const kickoffAt = nextKickoffISO(c, openMoment);
  if (alreadyOpenedKickoff === kickoffAt) return null; // already opened this week's poll
  if (new Date(kickoffAt) <= now) return null;         // kickoff already passed — nothing to open
  // Never re-open for a kickoff at or before the game we just had (e.g. don't
  // re-open the same week a game was cancelled — wait for next week's slot).
  if (currentGame && currentGame.kickoffAt && new Date(kickoffAt) <= new Date(currentGame.kickoffAt)) return null;
  return { kickoffAt, dateLabel: nextGameLabel(c, openMoment) };
}

// True once an open/locked game's kickoff time has passed — registration should
// close ("the poll closes after the game starts").
export function pastKickoff(game, now = new Date()) {
  return !!(game && game.kickoffAt && new Date(game.kickoffAt) <= now
    && game.status !== 'completed' && game.status !== 'cancelled');
}

// --- which notifications go out, and how ------------------------------------
// The organiser decides, per type of notification, whether it goes by email,
// by push, both or neither (config.notifyChannels: { kind: { email, push } }).
// Anything not set defaults to both, so nothing goes quiet by accident.
export const NOTIFY_KINDS = [
  { key: 'poll-open',    label: 'Poll\'s open',                       who: 'Everyone' },
  { key: 'squad-set',    label: 'Squad set (you\'re in / reserve #n)', who: 'Everyone signed up' },
  { key: 'promoted',     label: 'Moved up into the squad',              who: 'That player' },
  { key: 'bumped',       label: 'Dropped to the reserves',              who: 'That player' },
  { key: 'lineup',       label: 'Line-up',                              who: 'The squad' },
  { key: 'reschedule',   label: 'Game moved',                           who: 'Everyone' },
  { key: 'cancellation', label: 'No game this week',                    who: 'Everyone' },
  { key: 'short',        label: 'We\'re short — call-out',               who: 'Everyone not signed up' },
  { key: 'pay-reminder', label: 'Payment reminder (day after)',          who: 'Players who haven\'t paid' },
  { key: 'rate-nudge',   label: 'Rate your game (after the result)',     who: 'Players who haven\'t rated' },
  { key: 'squad-locked', label: 'Squad locked (to you)',                who: 'Organiser' }
];
export function notifyChannelsFor(config, kind) {
  const c = (config && config.notifyChannels && config.notifyChannels[kind]) || {};
  return { email: c.email !== false, push: c.push !== false };
}

// --- group announcements, held for organiser review -------------------------
// Broadcasts to the group (poll opening, a time/venue change, a cancellation,
// the line-up) aren't emailed straight away. We stage each as a pending
// announcement the organiser previews (message + who it's going to), trims,
// sends early, or holds. If untouched it auto-sends once the grace window
// elapses. `kind` is one of: 'poll-open' | 'reschedule' | 'cancellation' |
// 'lineup'. `teams` (line-up only) is { bibs: [names], nonbibs: [names] }.
// `sendNow`: skip the review window and send on the next notifier run — used
// when the weekly poll opens itself at its scheduled time, so the "poll's open"
// message goes out at that time rather than an hour later.
export function buildAnnouncement(kind, { game = {}, recipients = [], config = {}, teams = null, reserves = [], sendNow = false, extra = {} } = {}, now = new Date()) {
  const c = withDefaults(config);
  // A published line-up can contain more or fewer players than the stored game
  // capacity. Price the announcement from the actual unique team-sheet size.
  const lineupSize = kind === 'lineup' && teams
    ? new Set([...(teams.bibs || []), ...(teams.nonbibs || [])]).size
    : 0;
  const capacity = lineupSize || game.capacity || null;
  const grace = Number(c.announceGraceMinutes);
  const mins = Number.isFinite(grace) && grace >= 0 ? grace : 60;
  // The line-up goes out a set time before kickoff (default 2h); everything else
  // after a short review grace window.
  let sendAfter;
  if (kind === 'lineup' && game.kickoffAt) {
    const lead = Number(c.lineupHoursBefore);
    const h = Number.isFinite(lead) && lead >= 0 ? lead : 2;
    sendAfter = new Date(new Date(game.kickoffAt).getTime() - h * 3600000).toISOString();
  } else {
    sendAfter = new Date(now.getTime() + (sendNow ? 0 : mins) * 60000).toISOString();
  }
  return {
    kind: kind || 'poll-open',
    gameId: game.id || null,
    dateLabel: game.dateLabel || '',
    kickoffAt: game.kickoffAt || null,
    venue: game.venue || '',
    teams: teams || null,
    reserves: reserves || [],
    capacity,
    pitchCost: gamePitchCost(game, c),
    recipients: recipients.map(r => ({ id: r.id, name: r.name, email: r.email || null })),
    excludedIds: [],
    graceMinutes: mins,
    sendAfter,
    status: 'pending',
    createdAt: now.toISOString(),
    ...extra
  };
}

// "We're short" call-out, sent by the organiser when the squad's not filling.
// Goes to everyone on the roster who hasn't already answered — not those who
// are in, nor those who've said they can't make it or dropped out — and goes
// out on the notifier's next run (the organiser pressed the button, so there's
// no review wait; they can still untick people or hold it). `note` is an
// optional line of the organiser's own.
export function shortCallout({ game = {}, signups = [], players = {}, config = {}, note = '' } = {}, now = new Date()) {
  const answered = new Set((signups || []).filter(s => ['in', 'out', 'withdrawn'].includes(s.status)).map(s => s.playerId));
  const count = (signups || []).filter(s => s.status === 'in').length;
  const capacity = effectiveCapacity(game, signups, players, config, now);
  const recipients = Object.values(players || {}).filter(p => p && p.id && !p.guest && !answered.has(p.id));
  return buildAnnouncement('short', {
    game: { ...game, capacity }, recipients, config, sendNow: true,
    extra: { count, needed: Math.max(0, capacity - count), note: String(note || '').trim().slice(0, 280) }
  }, now);
}

// What this week's pitch costs. The organiser can set it for a game (a
// different pitch, a one-off deal); otherwise it follows the format: a squad of
// 10 or fewer plays 5-a-side on the cheaper pitch (config.pitchCost5, £70 by
// default), anything bigger on the usual one (config.pitchCost).
export function gamePitchCost(game = {}, config = {}) {
  if (game && typeof game.pitchCost === 'number' && Number.isFinite(game.pitchCost) && game.pitchCost >= 0) return game.pitchCost;
  const c = withDefaults(config);
  const cap = Number(game && game.capacity) || Number(c.capacity) || 14;
  return cap <= 10 ? (Number(c.pitchCost5) || 0) : (Number(c.pitchCost) || 0);
}

// Per-player pitch cost for an announcement (total ÷ squad size), or 0.
export function perPlayerCost(ann = {}) {
  const cap = Number(ann.capacity) || 0;
  const total = Number(ann.pitchCost) || 0;
  return cap > 0 && total > 0 ? total / cap : 0;
}

// The message for an announcement, by kind. Returns { subject, heading,
// paragraphs } — rendered as an email by the notifier and as an in-app preview
// by the organiser, so the wording lives in exactly one place.
export function announcementContent(ann = {}, clubName = 'the club') {
  const when = ann.kickoffAt
    ? new Date(ann.kickoffAt).toLocaleString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' })
    : (ann.dateLabel || 'this week');
  const label = ann.dateLabel || 'this week';
  const at = ann.venue ? ` at ${ann.venue}` : '';
  switch (ann.kind) {
    case 'reschedule':
      return { subject: `${clubName} — game moved`, heading: 'The game has moved',
        paragraphs: [`This week's game has moved to ${when}${at}.`] };
    case 'cancellation':
      return { subject: `${clubName} — no game this week`, heading: 'No game this week',
        paragraphs: [`This week's game (${label}) has been called off.`, `No game this week — we'll be back in the app for the next one.`] };
    case 'lineup': {
      const t = ann.teams || {};
      const bibs = (t.bibs || []).join(', ') || '—';
      const nonbibs = (t.nonbibs || []).join(', ') || '—';
      const paragraphs = [
        `Here's the line-up as it stands right now — kick-off ${when}${at}.`,
        `Bibs: ${bibs}`,
        `Non-bibs: ${nonbibs}`
      ];
      if ((ann.reserves || []).length) paragraphs.push(`Reserves: ${ann.reserves.join(', ')}`);
      const per = perPlayerCost(ann);
      if (per) paragraphs.push(`It's £${per.toFixed(2)} each this week — the pitch is £${Number(ann.pitchCost).toFixed(2)} split ${ann.capacity} ways.`);
      paragraphs.push(`There may be a few last-minute changes — check the app for the latest.`);
      return { subject: `${clubName} — line-up for ${label}`, heading: `Line-up`, paragraphs };
    }
    case 'short': {
      const need = Number(ann.needed) || 0;
      const paragraphs = [
        `We're short for ${label} — only ${Number(ann.count) || 0} in so far${need ? `, and we need ${need} more` : ''}. Kick-off ${when}${at}.`
      ];
      if (ann.note) paragraphs.push(ann.note);
      paragraphs.push(`Free? Get your name in on the app — and bring a mate if you can.`);
      return { subject: `🆘 ${clubName} — we're short for ${label}`, heading: need ? `We need ${need} more` : `We're short`, paragraphs };
    }
    case 'poll-open':
    default:
      return { subject: `⚽ ${clubName} — poll's open for ${label}`, heading: `Poll's open — ${label}`,
        paragraphs: [`The poll for ${label} is open${at}.`, `Kick-off ${when}. Get your name in to claim a spot.`] };
  }
}

// How long until the notifier gets another turn. GitHub throttles scheduled
// workflows on repositories with no recent pushes, so the every-5-minutes cron
// in notify.yml is aspirational — in practice the gap between runs can stretch
// to hours. We therefore measure the real gaps rather than trust the schedule.
// The estimate is the worst recent gap, because that's the one that makes us miss
// a deadline — but with the single largest sample discarded once we have a few,
// so that one outage (a workflow switched off for a fortnight, say) doesn't have
// us sending every line-up half a day early for the next dozen runs. Floored at
// the nominal interval so a healthy notifier stays responsive, and capped so a
// wild sample can't push the estimate past all usefulness.
export const MAX_RUN_ESTIMATE_MINUTES = 720; // 12h
export const RUN_ESTIMATE_TRIM_FROM = 4;     // samples needed before we trim
export function nextRunEstimateMinutes(recentGaps = [], nominalMinutes = 5) {
  const nominal = Number(nominalMinutes) > 0 ? Number(nominalMinutes) : 5;
  const gaps = (Array.isArray(recentGaps) ? recentGaps : [])
    .map(Number).filter(n => Number.isFinite(n) && n > 0)
    .sort((a, b) => a - b);
  if (gaps.length >= RUN_ESTIMATE_TRIM_FROM) gaps.pop();
  const worst = gaps.length ? gaps[gaps.length - 1] : 0;
  return Math.min(MAX_RUN_ESTIMATE_MINUTES, Math.max(nominal, worst));
}

// A pending announcement is due to send once its grace window has elapsed — or,
// for the line-up, once we can no longer count on getting another run in before
// kick-off (see announcementDeadlineDue).
export function announcementReady(ann, now = new Date(), opts = {}) {
  if (!ann || ann.status !== 'pending' || !ann.sendAfter) return false;
  if (new Date(ann.sendAfter).getTime() <= asTime(now)) return true;
  return announcementDeadlineDue(ann, now, opts);
}

// The line-up has a hard deadline the other announcements don't: once the game
// has kicked off it's no use to anybody. Only the notifier can actually email or
// push, so if it won't be back before kick-off, waiting for `sendAfter` means the
// line-up never goes out at all. Send it now instead — a line-up that arrives
// earlier than intended beats one that arrives after the final whistle.
//
// Pass `nextRunMinutes` (from nextRunEstimateMinutes) to enable this; without it
// the behaviour is exactly the plain grace-window rule, so callers that can't
// measure the cadence — the browser, which isn't allowed to read meta/notify —
// are unaffected.
export function announcementDeadlineDue(ann, now = new Date(), opts = {}) {
  if (!ann || ann.kind !== 'lineup' || !ann.kickoffAt) return false;
  const nextRun = Number(opts.nextRunMinutes);
  if (!Number.isFinite(nextRun) || nextRun <= 0) return false;
  const t = asTime(now);
  const kickoff = new Date(ann.kickoffAt).getTime();
  // Kick-off already gone: `sendAfter` has necessarily passed too, so the plain
  // rule in announcementReady has already decided this one.
  if (!Number.isFinite(kickoff) || kickoff <= t) return false;
  return t + nextRun * 60000 >= kickoff;
}

// Where a pending announcement stands, for the organiser's review card. The app
// can't see the notifier's bookkeeping (meta/notify is Admin-SDK only), but
// "sendAfter has passed and this is *still* pending" is proof the robot hasn't
// been round yet — worth saying out loud, because the organiser can post it to
// WhatsApp themselves in one tap instead of waiting on a late cron.
//   held    — waiting on its grace window / pre-kickoff time, as designed.
//   due     — its moment has come; the next notifier run should carry it.
//   late    — overdue by more than `overdueAfterMinutes`; the notifier is behind.
//   missed  — a line-up still sitting here after kick-off. Too late to matter.
export function announcementProgress(ann, now = new Date(), overdueAfterMinutes = 10) {
  if (!ann || ann.status !== 'pending' || !ann.sendAfter) return null;
  const t = asTime(now);
  const kickoff = ann.kickoffAt ? new Date(ann.kickoffAt).getTime() : NaN;
  const minutesToKickoff = Number.isFinite(kickoff) ? Math.round((kickoff - t) / 60000) : null;
  const overdueMinutes = Math.round((t - new Date(ann.sendAfter).getTime()) / 60000);
  let state;
  if (ann.kind === 'lineup' && Number.isFinite(kickoff) && kickoff <= t) state = 'missed';
  else if (overdueMinutes < 0) state = 'held';
  else if (overdueMinutes <= Math.max(0, Number(overdueAfterMinutes) || 0)) state = 'due';
  else state = 'late';
  return { state, overdueMinutes: Math.max(0, overdueMinutes), minutesToKickoff };
}

function asTime(now) {
  return now instanceof Date ? now.getTime() : new Date(now).getTime();
}

// Whether a staged announcement still matches the game it was for (so we don't
// send a stale one). Cancellations are valid against the cancelled game;
// everything else against the live open/locked poll.
export function announcementValid(ann, game, currentGameId) {
  if (!ann || !game || ann.gameId !== currentGameId) return false;
  if (ann.kind === 'cancellation') return game.status === 'cancelled';
  if (ann.kind === 'short') return game.status === 'open'; // no use once registration's closed
  return game.status === 'open' || game.status === 'locked';
}

// The recipients an announcement will actually reach (roster minus the ones the
// organiser deselected).
export function announcementAudience(ann) {
  const ex = new Set((ann && ann.excludedIds) || []);
  return ((ann && ann.recipients) || []).filter(r => !ex.has(r.id));
}

// --- proof of payment -------------------------------------------------------
// Players upload a screenshot (or a photo) of their bank transfer instead of
// posting it in the group chat. There's no Cloud Storage bucket on the free
// plan, so the picture is shrunk on the phone and stored as a JPEG data URL in
// its own Firestore doc (games/{gameId}/proofs/{playerId}) — kept apart from
// the sign-ups so the live squad listener never has to download images.
//
// A Firestore document tops out at 1 MiB including field names, so we keep the
// image comfortably under that. A banking-app screenshot is mostly flat colour
// and text, and compresses to well under this at a readable size.
export const PROOF_MAX_CHARS = 900000;
export const PROOF_MAX_EDGE = 1600;

// Receipts are bank screenshots, so we don't keep them forever: the notifier
// deletes each one this many days after it was uploaded. A month is ample time
// to settle any "did you actually pay?" question.
export const PROOF_RETENTION_DAYS = 30;

// --- looking back at past weeks' payments ------------------------------------
// The organiser can go back over the last few weeks to chase payments and check
// receipts. Played games that kicked off in the last `days` days, newest first.
// (Receipts are kept PROOF_RETENTION_DAYS, so four weeks is all still on file.)
export const PAST_PAYMENT_DAYS = 28;
const gameTime = g => {
  const t = new Date(g.kickoffAt || (g.date ? `${g.date}T12:00:00Z` : g.completedAt || '')).getTime();
  return Number.isNaN(t) ? null : t;
};
export function pastPaymentGames(games, now = new Date(), { days = PAST_PAYMENT_DAYS, excludeId = null } = {}) {
  const from = now.getTime() - days * 86400000;
  return (games || [])
    .filter(g => g && g.status === 'completed' && g.id !== excludeId)
    .map(g => ({ g, t: gameTime(g) }))
    .filter(x => x.t != null && x.t >= from && x.t <= now.getTime())
    .sort((a, b) => b.t - a.t)
    .map(x => x.g);
}

// Who owed for a past game: its team sheet (or, failing that, everyone who was
// signed up and didn't withdraw), plus anyone marked paid or with a receipt, so
// no payment is ever hidden. Sorted by name, unpaid first.
export function pastPaymentRoster(game, signups, playersById) {
  const by = {};
  for (const s of signups || []) if (s.status !== 'withdrawn') by[s.playerId] = s;
  const teamIds = game && game.teams ? [...(game.teams.bibs || []), ...(game.teams.nonbibs || [])] : [];
  const ids = teamIds.length ? teamIds : Object.values(by).filter(s => s.status === 'in').map(s => s.playerId);
  for (const s of Object.values(by)) if (s.paid || s.proofAt) ids.push(s.playerId);
  const guests = (game && game.guests) || {};
  const nameOf = id => playersById?.[id]?.name || (typeof guests[id] === 'string' ? guests[id] : guests[id]?.name) || null;
  const seen = new Set(), out = [];
  for (const id of ids) {
    if (seen.has(id)) continue; seen.add(id);
    const name = nameOf(id); if (!name) continue;
    out.push({ playerId: id, name, paid: !!by[id]?.paid, proofAt: by[id]?.proofAt || null });
  }
  return out.sort((a, b) => (a.paid - b.paid) || a.name.localeCompare(b.name));
}

// Has this proof passed its retention period? A record with no readable upload
// time is treated as expired — it can't be dated, so it shouldn't linger.
export function proofExpired(record, now = new Date(), days = PROOF_RETENTION_DAYS) {
  const at = record && record.uploadedAt ? new Date(record.uploadedAt).getTime() : NaN;
  if (!Number.isFinite(at)) return true;
  return asTime(now) - at >= days * 86400000;
}

// Scale (w, h) down so the longer edge is at most `maxEdge`, keeping the aspect
// ratio. Never scales up.
export function proofDimensions(width, height, maxEdge = PROOF_MAX_EDGE) {
  const w = Math.max(1, Math.round(Number(width) || 0));
  const h = Math.max(1, Math.round(Number(height) || 0));
  const scale = Math.min(1, maxEdge / Math.max(w, h));
  return { width: Math.max(1, Math.round(w * scale)), height: Math.max(1, Math.round(h * scale)) };
}

// Is this a stored proof image we're prepared to show? Only raster data URLs of
// a sane size — never an arbitrary URL, and never SVG (which can carry script).
const PROOF_DATA_URL = /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/]+={0,2}$/;
export function isProofDataUrl(s) {
  return typeof s === 'string' && s.length <= PROOF_MAX_CHARS && PROOF_DATA_URL.test(s);
}

// The proof document as written to Firestore. `uid` is the signed-in account
// that uploaded it — the security rules check it matches the player's own
// linked account, so nobody can file a proof on someone else's behalf.
export function buildProofRecord({ image, uid = null, width = 0, height = 0 } = {}, now = new Date()) {
  if (!isProofDataUrl(image)) throw new Error('That image couldn\'t be read — try a screenshot instead.');
  return {
    image,
    type: image.slice(5, image.indexOf(';')),
    width: Math.round(Number(width) || 0),
    height: Math.round(Number(height) || 0),
    uid: uid || null,
    uploadedAt: now.toISOString()
  };
}

// The sign-up fields an upload sets. Uploading proof ticks the player off as
// paid straight away — the organiser can still untick them if it doesn't check
// out, and the proof stays attached for them to look at.
export function proofSignupPatch(now = new Date()) {
  const at = now.toISOString();
  return { paid: true, paidAt: at, proofAt: at };
}

// Seed roster from the group so the app is usable on day one.
export const SEED_NAMES = [
  'Faisal', 'Haroon Hanif', 'Haseeb', 'Shergal Rodaina', 'Tom Exon',
  'Haris Farooq', 'Suki', 'Darren Ellis', 'Matthew Eastwood', 'Ismael Nazar',
  'Lee', 'Hamad', 'James Roberts', 'Marc Coleman', 'Shakeel', 'Oli Scott',
  'Tom Clapham'
];

// --- chemistry: who's good, who clicks, and the dream team ------------------
// Built from every played game with two teams and a score.
//
// 1. Impact: goals a game each player adds to a side. One model fitted over
//    all games at once — a ridge regression, the "adjusted plus-minus" used in
//    basketball and ice hockey:
//      goal difference = Σ impact(bibs) − Σ impact(non-bibs)
//    The ridge penalty (worth CHEM_RIDGE games of "exactly average") pulls
//    players with few games towards 0, so one big night doesn't make a star.
// 2. Chemistry: for each pair, how much better (or worse) their side did than
//    those impacts predicted, over the games they were teammates — shrunk
//    towards 0 for pairs with only a few (sum ÷ (games + CHEM_SHRINK)).
//    Goals a game. With a few dozen games it's a hint, not proof: two players
//    who are nearly always picked together can't be told apart from two good
//    players.
// 3. A squad's rating: its players' impacts added up, plus the average
//    chemistry of its pairs — goals a game better than an average side.
export const CHEM_RIDGE = 5;
export const CHEM_SHRINK = 4;
export const CHEM_MIN_TOGETHER = 5; // games as teammates before a partnership is shown
export const CHEM_MIN_GAMES = 5;

function solveLinear(A, b) {
  // Gaussian elimination with partial pivoting; A is small (one row per player).
  const n = b.length, M = A.map((row, i) => [...row, b[i]]);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    [M[c], M[p]] = [M[p], M[c]];
    const d = M[c][c] || 1e-12;
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = M[r][c] / d;
      if (f) for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k];
    }
  }
  return M.map((row, i) => row[n] / (row[i] || 1e-12));
}

export function chemistryModel(games = [], { ridge = CHEM_RIDGE, shrink = CHEM_SHRINK } = {}) {
  const rel = [];
  for (const g of games || []) {
    if (!g || g.status !== 'completed' || !g.teams || !g.scores) continue;
    const a = [...new Set(g.teams.bibs || [])], b = [...new Set(g.teams.nonbibs || [])].filter(id => !a.includes(id));
    const sa = Number(g.scores.bibs), sb = Number(g.scores.nonbibs);
    if (!a.length || !b.length || !Number.isFinite(sa) || !Number.isFinite(sb)) continue;
    rel.push({ a, b, gd: sa - sb, won: Math.sign(sa - sb) });
  }
  const key = (p, q) => (p < q ? `${p}|${q}` : `${q}|${p}`);
  const ids = [...new Set(rel.flatMap(g => [...g.a, ...g.b]))];
  const ix = Object.fromEntries(ids.map((id, i) => [id, i]));
  const n = ids.length;
  const played = Object.fromEntries(ids.map(id => [id, 0]));
  const XtX = Array.from({ length: n }, () => new Array(n).fill(0)), Xty = new Array(n).fill(0);
  for (const g of rel) {
    const xs = [...g.a.map(id => [ix[id], 1]), ...g.b.map(id => [ix[id], -1])];
    for (const [i, xi] of xs) { Xty[i] += xi * g.gd; played[ids[i]]++; for (const [j, xj] of xs) XtX[i][j] += xi * xj; }
  }
  for (let i = 0; i < n; i++) XtX[i][i] += ridge;
  const beta = n ? solveLinear(XtX, Xty) : [];
  const acc = {};
  for (const g of rel) {
    const resid = g.gd - g.a.reduce((s, id) => s + beta[ix[id]], 0) + g.b.reduce((s, id) => s + beta[ix[id]], 0);
    for (const [side, sign, res] of [[g.a, 1, g.won], [g.b, -1, -g.won]]) {
      for (let i = 0; i < side.length; i++) for (let j = i + 1; j < side.length; j++) {
        const k = key(side[i], side[j]);
        const t = (acc[k] ||= { a: side[i] < side[j] ? side[i] : side[j], b: side[i] < side[j] ? side[j] : side[i], games: 0, wins: 0, draws: 0, losses: 0, resid: 0 });
        t.games++; t.resid += sign * resid;
        if (res > 0) t.wins++; else if (res < 0) t.losses++; else t.draws++;
      }
    }
  }
  const pairs = {};
  for (const [k, { resid, ...t }] of Object.entries(acc)) pairs[k] = { ...t, chem: resid / (t.games + shrink) };
  const impact = Object.fromEntries(ids.map((id, i) => [id, beta[i]]));
  return { games: rel.length, ids, impact, played, pairs, chem: (p, q) => (pairs[key(p, q)]?.chem || 0), pair: (p, q) => pairs[key(p, q)] || null };
}

export function squadRating(model, squad) {
  const k = squad.length; if (!k) return 0;
  let imp = 0, ch = 0;
  for (let i = 0; i < k; i++) {
    imp += model.impact[squad[i]] || 0;
    for (let j = i + 1; j < k; j++) ch += model.chem(squad[i], squad[j]);
  }
  const np = k * (k - 1) / 2;
  return imp + (np ? ch / np : 0);
}

// The best squad of `size` from `candidates`, by checking every combination
// (26 regulars choose 7 is ~660k — a fraction of a second). Exact, not a guess.
export function bestSquad(model, candidates, size) {
  const c = [...candidates], k = Math.min(size, c.length);
  if (!k) return { squad: [], rating: 0 };
  const imp = c.map(id => model.impact[id] || 0);
  const ch = c.map(p => c.map(q => (p === q ? 0 : model.chem(p, q))));
  const np = k * (k - 1) / 2;
  let best = -Infinity, bestSet = null;
  const pick = [];
  const rec = (start, impSum, chSum) => {
    if (pick.length === k) {
      const r = impSum + (np ? chSum / np : 0);
      if (r > best) { best = r; bestSet = [...pick]; }
      return;
    }
    for (let i = start; i <= c.length - (k - pick.length); i++) {
      let add = 0;
      for (const j of pick) add += ch[i][j];
      pick.push(i); rec(i + 1, impSum + imp[i], chSum + add); pick.pop();
    }
  };
  rec(0, 0, 0);
  return { squad: bestSet.map(i => c[i]), rating: best };
}

// Everyone gets a squad: the dream team first, then the best squad from
// those left, and so on. Each squad is the exact best from the players still
// available. A last group of under 3 joins the squad before it.
export function chemistrySquads(model, candidates, size = 7) {
  let left = [...candidates];
  const out = [];
  while (left.length) {
    if (left.length < 3 && out.length) {
      const last = out[out.length - 1];
      last.squad.push(...left); last.rating = squadRating(model, last.squad); break;
    }
    const s = bestSquad(model, left, Math.min(size, left.length));
    out.push(s);
    left = left.filter(id => !s.squad.includes(id));
  }
  return out;
}

// Links worth drawing: every regular's single strongest positive partnership
// (so nobody's left floating), plus the strongest overall.
export function chemistryLinks(model, candidates, { top = 30, minTogether = CHEM_MIN_TOGETHER } = {}) {
  const set = new Set(candidates);
  const all = Object.values(model.pairs).filter(p => set.has(p.a) && set.has(p.b) && p.games >= minTogether && p.chem > 0);
  all.sort((x, y) => y.chem - x.chem);
  const keep = new Set(all.slice(0, top));
  for (const id of candidates) {
    const best = all.find(p => p.a === id || p.b === id);
    if (best) keep.add(best);
  }
  return [...keep].sort((x, y) => y.chem - x.chem);
}

// Each regular's best teammates (positive chemistry, enough games together).
export function bestPartners(model, id, candidates, { n = 3, minTogether = CHEM_MIN_TOGETHER } = {}) {
  return candidates.filter(o => o !== id)
    .map(o => ({ id: o, ...(model.pair(id, o) || { games: 0, chem: 0 }) }))
    .filter(p => p.games >= minTogether && p.chem > 0)
    .sort((x, y) => y.chem - x.chem).slice(0, n);
}

// --- fair teams: results + the organiser's ability ratings + goals ------------
// A player's strength, in goals a game, blends:
//   • results — their impact from chemistryModel (what actually happened);
//   • ability — the organiser's private ratings (attrOverall), put on the same
//     scale (how many spreads above or below the roster's average, times the
//     spread of impacts); and
//   • scoring — their goals per game, over the games where goals were logged
//     (so an unrecorded night doesn't count against anyone), on the same scale.
// Scoring shares the "before the results are in" side with the ratings, and
// counts for more the more logged games there are, up to half of it:
//   weight on scoring (within that side) = ½ × logged ÷ (logged + FAIR_GOALS_TRUST).
// Then the results take over as games pile up:
//   weight on results = games ÷ (games + FAIR_TRUST_GAMES).
// So new players lean on ratings (and goals, once a few are logged), regulars
// on their results. Used for fair teams only — never on the Dream team page.
export const FAIR_TRUST_GAMES = 10;
export const FAIR_GOALS_TRUST = 5;

// Goals per game for each player, counting only games where somebody's goals
// were logged (official or self-entered).
export function goalRates(games = []) {
  const out = {};
  for (const g of games || []) {
    if (!g || g.status !== 'completed' || !g.teams) continue;
    const scorers = gameScorers(g);
    if (!scorers.length) continue;
    const goals = Object.fromEntries(scorers);
    for (const id of new Set([...(g.teams.bibs || []), ...(g.teams.nonbibs || [])])) {
      const r = (out[id] ||= { goals: 0, logged: 0 });
      r.goals += goals[id] || 0; r.logged++;
    }
  }
  for (const r of Object.values(out)) r.perGame = r.logged ? r.goals / r.logged : 0;
  return out;
}

export function playerStrengths(model, playersById = {}, ids = [], { trust = FAIR_TRUST_GAMES, goals = null, goalsTrust = FAIR_GOALS_TRUST } = {}) {
  const sd = xs => { const m = xs.reduce((s, x) => s + x, 0) / (xs.length || 1); return { m, s: Math.sqrt(xs.reduce((s, x) => s + (x - m) ** 2, 0) / (xs.length || 1)) || 1 }; };
  const rated = Object.values(playersById).filter(p => p && !p.guest);
  const ab = sd(rated.map(p => attrOverall(p)));
  const regulars = (model?.ids || []).filter(id => (model.played[id] || 0) >= CHEM_MIN_GAMES);
  const im = sd(regulars.map(id => model.impact[id]));
  const scale = regulars.length >= 3 ? im.s : 1;
  // Goals per game, on the same scale — among players with a few logged games.
  const gr = goals || {};
  const gs = sd(Object.values(gr).filter(r => r.logged >= 3).map(r => r.perGame));
  const out = {};
  for (const id of ids) {
    const p = playersById[id];
    const ability = ((attrOverall(p) - ab.m) / ab.s) * scale;
    const logged = gr[id]?.logged || 0;
    const scoring = logged ? ((gr[id].perGame - gs.m) / gs.s) * scale : 0;
    const gw = 0.5 * logged / (logged + goalsTrust);
    const prior = (1 - gw) * ability + gw * scoring;
    const games = model?.played?.[id] || 0;
    const w = games / (games + trust);
    const results = model?.impact?.[id] || 0;
    out[id] = { strength: w * results + (1 - w) * prior, results, ability, scoring, goalsPerGame: gr[id]?.perGame ?? null, logged, games, weight: w };
  }
  return out;
}

// A side's predicted strength: its players' strengths plus its pairs' average
// chemistry — goals a game better than an average side.
export function teamStrength(ids = [], strengths = {}, model = null) {
  let t = 0, c = 0, np = 0;
  for (let i = 0; i < ids.length; i++) {
    t += strengths[ids[i]]?.strength || 0;
    for (let j = i + 1; j < ids.length; j++) { c += model ? model.chem(ids[i], ids[j]) : 0; np++; }
  }
  return t + (np ? c / np : 0);
}

// The fairest split of `ids` into two sides of equal size (or one apart), by
// checking every split. A side's rating is its strengths added up plus its
// pairs' average chemistry, as on the Dream team page. Returns the fairest
// splits (all within `tolerance` goals of the best, up to `max`), so asking
// again can offer a different, equally fair pair of teams.
export function fairTeams(ids = [], strengths = {}, model = null, { tolerance = 0.15, max = 12 } = {}) {
  const list = [...new Set(ids)];
  const n = list.length;
  if (n < 2) return [{ bibs: list, nonbibs: [], bibsRating: 0, nonbibsRating: 0, gap: 0 }];
  const s = list.map(id => strengths[id]?.strength || 0);
  const ch = list.map(p => list.map(q => (p === q || !model ? 0 : model.chem(p, q))));
  const rate = idx => {
    let t = 0, c = 0, np = 0;
    for (let i = 0; i < idx.length; i++) { t += s[idx[i]]; for (let j = i + 1; j < idx.length; j++) { c += ch[idx[i]][idx[j]]; np++; } }
    return t + (np ? c / np : 0);
  };
  const half = Math.floor(n / 2), sizes = n % 2 ? [half, half + 1] : [half];
  const found = [];
  // Player 0 always on bibs: each split is counted once (sides can be swapped).
  const pick = [0];
  const rec = (start, size) => {
    if (pick.length === size) {
      const inA = new Set(pick), B = [...Array(n).keys()].filter(i => !inA.has(i));
      const ra = rate(pick), rb = rate(B);
      found.push({ A: [...pick], B, ra, rb, gap: Math.abs(ra - rb) });
      return;
    }
    for (let i = start; i <= n - (size - pick.length); i++) { pick.push(i); rec(i + 1, size); pick.pop(); }
  };
  for (const size of sizes) rec(1, size);
  found.sort((x, y) => x.gap - y.gap);
  const best = found[0].gap;
  return found.filter((f, i) => i === 0 || f.gap <= best + tolerance).slice(0, max).map(f => {
    const bibs = f.A.map(i => list[i]), nonbibs = f.B.map(i => list[i]);
    return { bibs, nonbibs, bibsRating: f.ra, nonbibsRating: f.rb, gap: f.gap };
  });
}

// --- TNTF Wrapped: a player's year in numbers ---------------------------------
// Which year's Wrapped is current: December shows this year's; until the next
// December it's last year's. It pops up by itself in December and January.
export function wrappedYear(now = new Date()) {
  return now.getMonth() === 11 ? now.getFullYear() : now.getFullYear() - 1;
}
export function wrappedSeason(now = new Date()) {
  return now.getMonth() === 11 || now.getMonth() === 0;
}
const gameWhen = g => new Date(g.kickoffAt || (g.date ? `${g.date}T12:00:00Z` : g.completedAt || 0));

// Everything a player's Wrapped needs, from the club's played games. Only
// positive or playful facts: no rankings of who's worst. Returns null if they
// didn't play that year.
export function wrappedStats(playerId, games = [], playersById = {}, year = wrappedYear(), { dreamTeam = [] } = {}) {
  const inYear = (games || []).filter(g => g && g.status === 'completed' && gameWhen(g).getFullYear() === year)
    .sort((a, b) => gameWhen(a) - gameWhen(b));
  const scored = g => g.teams && g.scores && Number.isFinite(Number(g.scores.bibs)) && Number.isFinite(Number(g.scores.nonbibs));
  const sideOf = (g, id) => (g.teams?.bibs || []).includes(id) ? 'bibs' : (g.teams?.nonbibs || []).includes(id) ? 'nonbibs' : null;
  const mine = inYear.filter(g => sideOf(g, playerId));
  if (!mine.length) return null;
  const club = inYear.length;
  const res = { w: 0, d: 0, l: 0 }, side = { bibs: { w: 0, d: 0, l: 0, n: 0 }, nonbibs: { w: 0, d: 0, l: 0, n: 0 } };
  let goals = 0, assists = 0, logged = 0, motm = 0, bestGoals = null, biggestWin = null;
  let winRun = 0, bestWinRun = 0, attRun = 0, bestAttRun = 0;
  const together = {}, against = {}, months = {};
  for (const g of inYear) {
    const s = sideOf(g, playerId);
    if (!s) { attRun = 0; continue; }
    attRun++; bestAttRun = Math.max(bestAttRun, attRun);
    const m = gameWhen(g).getMonth(); months[m] = (months[m] || 0) + 1;
    const line = playerLine(g, playerId);
    if (line.source) { logged++; goals += line.g; assists += line.a; if (line.g > 0 && (!bestGoals || line.g > bestGoals.goals)) bestGoals = { goals: line.g, game: g }; }
    if (isMotm(g, playerId)) motm++;
    if (!scored(g)) continue;
    const other = s === 'bibs' ? 'nonbibs' : 'bibs';
    const gf = Number(g.scores[s]), ga = Number(g.scores[other]);
    const o = gf > ga ? 'w' : gf < ga ? 'l' : 'd';
    res[o]++; side[s][o]++; side[s].n++;
    winRun = o === 'w' ? winRun + 1 : 0; bestWinRun = Math.max(bestWinRun, winRun);
    if (o === 'w' && (!biggestWin || gf - ga > biggestWin.margin)) biggestWin = { margin: gf - ga, gf, ga, game: g };
    for (const t of g.teams[s]) if (t !== playerId) { const r = (together[t] ||= { id: t, n: 0, w: 0 }); r.n++; if (o === 'w') r.w++; }
    for (const t of g.teams[other]) { const r = (against[t] ||= { id: t, n: 0, l: 0, w: 0 }); r.n++; if (o === 'l') r.l++; if (o === 'w') r.w++; }
  }
  const named = id => playersById[id] && !playersById[id].guest;
  const byName = (a, b) => String(playersById[a.id]?.name).localeCompare(String(playersById[b.id]?.name));
  const sidekick = Object.values(together).filter(r => named(r.id)).sort((a, b) => b.n - a.n || byName(a, b))[0] || null;
  const winningPartner = Object.values(together).filter(r => named(r.id) && r.n >= 3 && r.w > 0)
    .sort((a, b) => b.w / b.n - a.w / a.n || b.n - a.n || byName(a, b))[0] || null;
  const nemesis = Object.values(against).filter(r => named(r.id) && r.n >= 3 && r.l > 0)
    .sort((a, b) => b.l - a.l || b.l / b.n - a.l / a.n || byName(a, b))[0] || null;
  const favourite = Object.values(against).filter(r => named(r.id) && r.n >= 3 && r.w > 0)
    .sort((a, b) => b.w - a.w || byName(a, b))[0] || null;
  const busiest = Object.entries(months).sort((a, b) => b[1] - a[1] || a[0] - b[0])[0];
  // Appearances league: only ever shown when it's good news (top 5).
  const apps = {};
  for (const g of inYear) for (const id of new Set([...(g.teams?.bibs || []), ...(g.teams?.nonbibs || [])])) apps[id] = (apps[id] || 0) + 1;
  const appsRank = 1 + Object.entries(apps).filter(([id, n]) => id !== playerId && n > apps[playerId] && named(id)).length;
  const decided = res.w + res.d + res.l;
  const sides = ['bibs', 'nonbibs'].filter(k => side[k].n >= 3);
  const luckySide = sides.length === 2
    ? (side.bibs.w / side.bibs.n === side.nonbibs.w / side.nonbibs.n ? null : (side.bibs.w / side.bibs.n > side.nonbibs.w / side.nonbibs.n ? 'bibs' : 'nonbibs'))
    : null;
  return {
    year, name: playersById[playerId]?.name || '', played: mine.length, clubGames: club,
    attendancePct: club ? Math.round(mine.length / club * 100) : 0,
    firstGame: mine[0], lastGame: mine[mine.length - 1],
    record: res, decided, winPct: decided ? Math.round(res.w / decided * 100) : 0,
    side, luckySide,
    goals, assists, logged, motm, bestGoals, biggestWin,
    bestWinRun, bestAttRun,
    sidekick, winningPartner, nemesis, favourite,
    busiestMonth: busiest ? { month: Number(busiest[0]), games: busiest[1] } : null,
    appsRank, inDreamTeam: dreamTeam.includes(playerId)
  };
}

// --- short names that never clash ---------------------------------------------
// Two players can share a first name (two Toms), or even a whole name. Every
// short form of a name on the site comes from here, worked out across the
// whole roster so the same person always gets the same label:
//   first   — "Tom" → "Tom E." if another Tom → "Tom Exon" if the initial
//             clashes too → the full name;
//   initial — "T. Exon" (or just "Suki") → the full name if that clashes.
// Players with exactly the same full name are numbered: "Tom Exon (2)".
export function shortNames(playersById = {}) {
  const people = Object.values(playersById || {}).filter(p => p && p.id && String(p.name || '').trim());
  const parts = Object.fromEntries(people.map(p => {
    const t = String(p.name).trim().split(/\s+/);
    return [p.id, { first: t[0], rest: t.slice(1).join(' '), full: t.join(' ') }];
  }));
  const ladders = {
    first: ({ first, rest, full }) => [first, rest ? `${first} ${rest[0]}.` : first, rest ? `${first} ${rest}` : first, full],
    initial: ({ first, rest, full }) => [rest ? `${first[0]}. ${rest}` : first, full]
  };
  const out = {};
  for (const [style, ladder] of Object.entries(ladders)) {
    const steps = Object.fromEntries(people.map(p => [p.id, ladder(parts[p.id])]));
    const level = Object.fromEntries(people.map(p => [p.id, 0]));
    // Anyone whose label is shared moves one rung up, until nobody clashes or
    // nobody can move.
    for (let moved = true; moved;) {
      moved = false;
      const by = {};
      for (const p of people) (by[steps[p.id][level[p.id]].toLowerCase()] ||= []).push(p.id);
      for (const ids of Object.values(by)) {
        if (ids.length < 2) continue;
        for (const id of ids) if (level[id] < steps[id].length - 1) { level[id]++; moved = true; }
      }
    }
    const label = Object.fromEntries(people.map(p => [p.id, steps[p.id][level[p.id]]]));
    // Still the same (identical full names): number them in a stable order.
    const groups = {};
    for (const p of people) (groups[label[p.id].toLowerCase()] ||= []).push(p);
    for (const g of Object.values(groups)) {
      if (g.length < 2) continue;
      g.sort((a, b) => String(a.createdAt || '').localeCompare(String(b.createdAt || '')) || String(a.id).localeCompare(String(b.id)));
      g.forEach((p, i) => { if (i) label[p.id] = `${label[p.id]} (${i + 1})`; });
    }
    out[style] = label;
  }
  return out;
}

// --- add to calendar ------------------------------------------------------------
// A one-event iCalendar file for a game. The UID is the game's, so downloading
// it again after the game moves updates the same calendar entry.
export const GAME_LENGTH_MINUTES = 60;
export function gameCalendar(game = {}, config = {}, url = '', now = new Date()) {
  const start = new Date(game && game.kickoffAt);
  if (!game || !game.id || Number.isNaN(start.getTime())) return '';
  const end = new Date(start.getTime() + GAME_LENGTH_MINUTES * 60000);
  const stamp = d => d.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
  const text = v => String(v || '').replace(/\\/g, '\\\\').replace(/\r?\n/g, '\\n').replace(/([,;])/g, '\\$1');
  const club = withDefaults(config).clubName || 'TNTF';
  const lines = [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//TNTF//Weekly game//EN', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH',
    'BEGIN:VEVENT',
    `UID:${text(game.id)}@tntf`,
    `DTSTAMP:${stamp(now)}`,
    `DTSTART:${stamp(start)}`,
    `DTEND:${stamp(end)}`,
    `SUMMARY:${text(club)}`,
    ...(game.venue ? [`LOCATION:${text(game.venue)}`] : []),
    `DESCRIPTION:${text(`${game.dateLabel || 'This week'}'s game.${url ? ` Check the app for the line-up and any changes: ${url}` : ''}`)}`,
    ...(url ? [`URL:${url}`] : []),
    'BEGIN:VALARM', 'TRIGGER:-PT2H', 'ACTION:DISPLAY', `DESCRIPTION:${text(club)} in 2 hours`, 'END:VALARM',
    'END:VEVENT', 'END:VCALENDAR'
  ];
  return lines.join('\r\n') + '\r\n';
}

// --- payment reminders --------------------------------------------------------
// The day after a game (kick-off + PAY_REMINDER_HOURS, so ~midday Wednesday for
// a Tuesday 8pm game), anyone who played and hasn't paid gets one nudge.
// Once per game, and not after a week.
export const PAY_REMINDER_HOURS = 16;
export function payReminderDue(game, now = new Date(), sentGameId = null) {
  if (!game || !game.id || game.status === 'cancelled' || game.id === sentGameId) return false;
  const k = new Date(game.kickoffAt).getTime();
  if (!Number.isFinite(k)) return false;
  const t = asTime(now);
  return t >= k + PAY_REMINDER_HOURS * 3600000 && t < k + 7 * 86400000;
}
// Who played (the team sheet, or the confirmed squad if no teams were
// published) and hasn't been marked paid. Guests aren't on the roster: skipped.
export function payReminderTargets(game, signups = [], playersById = {}, config = {}) {
  const by = Object.fromEntries((signups || []).map(s => [s.playerId, s]));
  const sheet = game && game.teams ? [...new Set([...(game.teams.bibs || []), ...(game.teams.nonbibs || [])])] : [];
  let ids = sheet;
  if (!ids.length) {
    const cap = effectiveCapacity(game, signups, playersById, config);
    ids = rankSignups(signups, playersById, cap, { pollOpenAt: game && game.createdAt, config }).filter(r => r.status === 'confirmed').map(r => r.playerId);
  }
  return ids.filter(id => playersById[id] && !playersById[id].guest && !(by[id] && by[id].paid));
}
export function payReminderMessage(game = {}, config = {}, playing = 0) {
  const label = game.dateLabel || 'last night';
  const cost = gamePitchCost(game, config);
  const each = playing > 0 && cost > 0 ? cost / playing : 0;
  const share = each ? `Your share of the pitch is £${each.toFixed(2)}. ` : '';
  return {
    title: `💷 Pitch money — ${label}`,
    heading: 'Quick reminder to pay',
    body: `Thanks for playing ${label}. ${share}Pay and upload your receipt in the app — or tap "Paid another way" if you've sorted it already.`
  };
}

// --- 5-a-side vs 7/8-a-side ------------------------------------------------------
// Five-a-side scores run far higher (a 23–18 isn't unusual), so stats can be
// shown for one format at a time. A game is '5' if the bigger team had 5 or
// fewer players, otherwise '7-8'. Uses the team sheet, or the squad size when
// no teams were recorded; null if neither is known.
export const GAME_FORMATS = [['all', 'All games'], ['7-8', '7 & 8-a-side'], ['5', '5-a-side']];
export function gameFormat(g) {
  if (!g) return null;
  const side = g.teams && ((g.teams.bibs || []).length || (g.teams.nonbibs || []).length)
    ? Math.max((g.teams.bibs || []).length, (g.teams.nonbibs || []).length)
    : (Number(g.capacity) ? Math.ceil(Number(g.capacity) / 2) : 0);
  if (!side) return null;
  return side <= 5 ? '5' : '7-8';
}
export function gamesOfFormat(games = [], format = 'all') {
  if (!format || format === 'all') return games || [];
  return (games || []).filter(g => gameFormat(g) === format);
}

// --- seasons (calendar years) for the Performances page ------------------------
// A game's season is the calendar year it kicked off in (or its recorded date).
export function gameYear(g) {
  if (!g) return null;
  if (/^\d{4}-\d{2}-\d{2}/.test(g.date || '')) return Number(g.date.slice(0, 4));
  const d = new Date(g.kickoffAt || g.completedAt || NaN);
  return Number.isNaN(d.getTime()) ? null : d.getUTCFullYear();
}
export function gamesOfYear(games = [], year = 'all') {
  if (!year || year === 'all') return games || [];
  return (games || []).filter(g => gameYear(g) === Number(year));
}
// Years that have played games, newest first — always including this year so
// it can be the default even before its first game.
export function seasonYears(games = [], now = new Date()) {
  const ys = new Set([now.getFullYear()]);
  for (const g of games || []) if (g && g.status === 'completed') { const y = gameYear(g); if (y) ys.add(y); }
  return [...ys].sort((a, b) => b - a);
}

// --- after the game: rate yourself, log your goals --------------------------------
// The game a player should be asked about: their most recent played game
// (kicked off in the last POST_GAME_DAYS), on the team sheet, that they haven't
// rated or logged goals for, and haven't chosen to skip.
export const POST_GAME_DAYS = 7;
export function postGamePrompt(games = [], playerId, skipped = {}, now = new Date()) {
  if (!playerId) return null;
  const from = asTime(now) - POST_GAME_DAYS * 86400000;
  const mine = selfStatGames(games, playerId).filter(g => {
    const t = new Date(g.kickoffAt || (g.date ? `${g.date}T20:00:00Z` : g.completedAt || 0)).getTime();
    return Number.isFinite(t) && t >= from && t <= asTime(now);
  });
  const g = mine[0];
  if (!g || (skipped && skipped[g.id])) return null;
  const rated = g.selfRatings && Number(g.selfRatings[playerId]) > 0;
  const logged = g.selfStats && g.selfStats[playerId];
  return rated || logged ? null : g;
}
// When to nudge people to rate: once the result is in, once per game, within
// two days of kick-off, and not at night (08:00–22:00 club time).
export function rateNudgeDue(game, now = new Date(), sentGameId = null, config = {}) {
  if (!game || !game.id || game.status !== 'completed' || game.id === sentGameId) return false;
  const k = new Date(game.kickoffAt).getTime();
  if (!Number.isFinite(k) || asTime(now) < k || asTime(now) > k + 2 * 86400000) return false;
  const hour = Number(new Intl.DateTimeFormat('en-GB', { timeZone: clubTimeZone(withDefaults(config)), hour: 'numeric', hourCycle: 'h23' }).format(now));
  return hour >= 8 && hour < 22;
}
export function rateNudgeTargets(game, playersById = {}) {
  const sheet = game && game.teams ? [...new Set([...(game.teams.bibs || []), ...(game.teams.nonbibs || [])])] : [];
  return sheet.filter(id => playersById[id] && !playersById[id].guest
    && !(game.selfRatings && Number(game.selfRatings[id]) > 0) && !(game.selfStats && game.selfStats[id]));
}
export function rateNudgeMessage(game = {}) {
  const label = game.dateLabel || 'this week';
  return {
    title: `⭐ Rate your game — ${label}`,
    heading: 'How did you play?',
    body: `The result's in for ${label}. Open the app to give yourself a star rating and log your goals and assists — it takes ten seconds and keeps the stats and the score right.`
  };
}
