// Minimal assertions for the selection/penalty logic. Run: npm test
import assert from 'node:assert';
import * as logic from '../public/logic.js';
import * as sheet from '../public/import.js';
import { __testGameRefs } from '../public/db.js';

let pass = 0;
const ok = (name, cond) => { assert.ok(cond, name); console.log('  ✓', name); pass++; };

// --- loyalty beats sign-up order -------------------------------------------
{
  const players = {
    a: { id: 'a', name: 'Casual Early', loyalty: 0 },
    b: { id: 'b', name: 'Regular Late', loyalty: 10 },
    c: { id: 'c', name: 'Mid', loyalty: 5 }
  };
  const signups = [
    { playerId: 'a', status: 'in', joinedAt: '2026-01-01T10:00:00Z' }, // earliest
    { playerId: 'c', status: 'in', joinedAt: '2026-01-01T10:01:00Z' },
    { playerId: 'b', status: 'in', joinedAt: '2026-01-01T10:05:00Z' }  // latest, highest loyalty
  ];
  const ranked = logic.rankSignups(signups, players, 2);
  ok('highest loyalty ranks #1 despite signing up last', ranked[0].playerId === 'b');
  ok('capacity 2 → third player is waitlisted', ranked[2].status === 'waitlist');
  ok('confirmed count respects capacity', ranked.filter(r => r.status === 'confirmed').length === 2);
}

// --- tie-break by sign-up time ---------------------------------------------
{
  const players = { a: { id: 'a', name: 'A', loyalty: 3 }, b: { id: 'b', name: 'B', loyalty: 3 } };
  const signups = [
    { playerId: 'b', status: 'in', joinedAt: '2026-01-01T10:05:00Z' },
    { playerId: 'a', status: 'in', joinedAt: '2026-01-01T10:00:00Z' }
  ];
  const ranked = logic.rankSignups(signups, players, 2);
  ok('equal loyalty → earlier sign-up ranks first', ranked[0].playerId === 'a');
}

// --- withdrawn sign-ups are excluded ---------------------------------------
{
  const players = { a: { id: 'a', name: 'A', loyalty: 1 }, b: { id: 'b', name: 'B', loyalty: 1 } };
  const signups = [
    { playerId: 'a', status: 'withdrawn', joinedAt: '2026-01-01T10:00:00Z' },
    { playerId: 'b', status: 'in', joinedAt: '2026-01-01T10:01:00Z' }
  ];
  const ranked = logic.rankSignups(signups, players, 14);
  ok('withdrawn players are not ranked', ranked.length === 1 && ranked[0].playerId === 'b');
}

// --- unavailable ("out") sign-ups are excluded -----------------------------
{
  const players = { a: { id: 'a', name: 'A', loyalty: 9 }, b: { id: 'b', name: 'B', loyalty: 1 } };
  const signups = [
    { playerId: 'a', status: 'out', outAt: '2026-01-01T09:00:00Z' },
    { playerId: 'b', status: 'in', joinedAt: '2026-01-01T10:01:00Z' }
  ];
  const ranked = logic.rankSignups(signups, players, 14);
  ok('unavailable players are not ranked (even with high loyalty)', ranked.length === 1 && ranked[0].playerId === 'b');
}

// --- time-weighted penalty tiers -------------------------------------------
{
  ok('drop 30h out (before 5pm Mon) → no penalty', logic.penaltyForHours(30).penalty === 0);
  ok('exactly 27h out (5pm Mon) → still free', logic.penaltyForHours(27).penalty === 0);
  ok('drop 20h out (after 5pm Mon) → -3', logic.penaltyForHours(20).penalty === 3);
  ok('drop 10h out (within 12h) → -5', logic.penaltyForHours(10).penalty === 5);
  ok('drop 5h out (within 6h) → -8', logic.penaltyForHours(5).penalty === 8);
  ok('drop 2h out (within 3h) → -10', logic.penaltyForHours(2).penalty === 10);
  ok('no-show (already kicked off) → -10', logic.penaltyForHours(-2).penalty === 10);
}

// --- next kickoff uses the club's wall clock, through BST/GMT --------------
{
  const cfg = logic.withDefaults({ gameDay: 'Tuesday', kickoff: '20:00', timeZone: 'Europe/London' });
  const summerFrom = new Date('2026-07-15T09:00:00Z'); // Wednesday 10am BST
  const summerKickoff = logic.nextKickoffISO(cfg, summerFrom);
  ok('summer kickoff is Tuesday 8pm London (7pm UTC)', summerKickoff === '2026-07-21T19:00:00.000Z');
  ok('summer kickoff is in the future', new Date(summerKickoff) > summerFrom);
  const winterFrom = new Date('2026-12-02T10:00:00Z'); // Wednesday 10am GMT
  ok('winter kickoff is Tuesday 8pm London (8pm UTC)', logic.nextKickoffISO(cfg, winterFrom) === '2026-12-08T20:00:00.000Z');
  ok('summer organiser entry converts from London wall clock', logic.clubDateTimeToISO('2026-07-21T20:00', cfg) === '2026-07-21T19:00:00.000Z');
  ok('winter organiser entry converts from London wall clock', logic.clubDateTimeToISO('2026-12-08T20:00', cfg) === '2026-12-08T20:00:00.000Z');
  ok('club date-time input round-trips a summer kickoff', logic.clubDateTimeInput('2026-07-21T19:00:00.000Z', cfg) === '2026-07-21T20:00');
  ok('summer squad is set 10am London on the day before', logic.squadLockCutoffISO('2026-07-21T19:00:00.000Z', cfg) === '2026-07-20T09:00:00.000Z');
  ok('winter squad is set 10am London on the day before', logic.squadLockCutoffISO('2026-12-08T20:00:00.000Z', cfg) === '2026-12-07T10:00:00.000Z');
  ok('squad-set time is configurable', logic.squadLockCutoffISO('2026-12-08T20:00:00.000Z', { ...cfg, squadLockTime: '17:30' }) === '2026-12-07T17:30:00.000Z');
  ok('a garbled squad-set time falls back to 10am', logic.squadLockCutoffISO('2026-12-08T20:00:00.000Z', { ...cfg, squadLockTime: '10am' }) === '2026-12-07T10:00:00.000Z');
  ok('a config without squadLockTime (today\'s live one) gets 10am', logic.squadLockCutoffISO('2026-12-08T20:00:00.000Z', { timeZone: 'Europe/London' }) === '2026-12-07T10:00:00.000Z');
  ok('invalid organiser entry is rejected', logic.clubDateTimeToISO('not-a-date', cfg) === null);
}

// --- prompt window: late sign-ups' loyalty counts half ---------------------
{
  const cfg = logic.withDefaults({ promptHours: 24, lateLoyaltyFactor: 0.5 });
  const open = '2026-07-17T10:00:00Z'; // poll opened Friday 10am
  const prompt = '2026-07-17T20:00:00Z';        // same day — within 24h
  const late = '2026-07-19T09:00:00Z';          // Sunday — past 24h
  ok('within 24h is prompt', logic.isPromptSignup(cfg, prompt, open));
  ok('past 24h is not prompt', !logic.isPromptSignup(cfg, late, open));
  ok('exactly 24h still counts', logic.isPromptSignup(cfg, '2026-07-18T10:00:00Z', open));
  ok('prompt sign-up keeps full loyalty', logic.effectiveLoyalty(20, prompt, open, cfg) === 20);
  ok('late sign-up loyalty is halved', logic.effectiveLoyalty(20, late, open, cfg) === 10);
  ok('no release time → full loyalty', logic.effectiveLoyalty(20, late, null, cfg) === 20);

  // ranking: a keen early bird (low loyalty, prompt) leapfrogs a slow regular
  const players = { reg: { name: 'Reg', loyalty: 20 }, keen: { name: 'Keen', loyalty: 12 } };
  const signups = [
    { playerId: 'reg', status: 'in', joinedAt: late },   // regular, slow → 10 effective
    { playerId: 'keen', status: 'in', joinedAt: prompt }  // keen, prompt → 12 effective
  ];
  const ranked = logic.rankSignups(signups, players, 1, { pollOpenAt: open, config: cfg });
  ok('keen prompt sign-up ranks first', ranked[0].playerId === 'keen' && ranked[0].status === 'confirmed');
  ok('slow regular drops to reserve', ranked[1].playerId === 'reg' && ranked[1].status === 'waitlist');
  ok('raw loyalty still reported', ranked[1].loyalty === 20 && ranked[1].effLoyalty === 10);
  // without the prompt window it's raw loyalty (regular wins)
  const rawRanked = logic.rankSignups(signups, players, 1);
  ok('fallback ranks by raw loyalty', rawRanked[0].playerId === 'reg');
}

// --- prompt bonus: keen reserves accumulate --------------------------------
{
  const cfg = logic.withDefaults({ promptHours: 24, scoring: { promptBonus: 1 } });
  const open = '2026-07-17T10:00:00Z';
  const players = { a: { loyalty: 30 }, b: { loyalty: 5 }, c: { loyalty: 4 } };
  const signups = [
    { playerId: 'a', status: 'in', joinedAt: '2026-07-17T11:00:00Z' }, // plays
    { playerId: 'b', status: 'in', joinedAt: '2026-07-17T12:00:00Z' }, // prompt reserve
    { playerId: 'c', status: 'in', joinedAt: '2026-07-19T12:00:00Z' }  // late reserve
  ];
  const awards = logic.promptSignupAwards(signups, players, cfg, open, 1);
  // prompt reserve gets playedReward (2) + promptBonus (1) = 3 — one more than a player
  ok('prompt reserve gets played reward + bonus (one more than players)', awards.b === 3);
  ok('player who made the squad gets no prompt bonus', !('a' in awards));
  ok('late reserve gets no prompt bonus', !('c' in awards));

  // team-sheet override: whoever actually played (organiser add/remove) decides
  // who "missed out", not the ranking. capacity 3, but the played sheet is b + c.
  const played = ['b', 'c'];
  const teamAwards = logic.promptSignupAwards(signups, players, cfg, open, 3, played);
  ok('benched prompt sign-up (off the team sheet) banks the reserve award', teamAwards.a === 3);
  ok('players on the team sheet get no reserve bonus', !('b' in teamAwards) && !('c' in teamAwards));
}

// --- auto-open: most-recent weekly moment ----------------------------------
{
  // Saturday 18 Jul 2026, 14:00 UTC — Friday 10am London was 09:00 UTC.
  const now = new Date('2026-07-18T14:00:00Z');
  const m = logic.mostRecentWeekly('Friday', '10:00', now, 'Europe/London');
  ok('mostRecentWeekly lands on Friday 10am London', m.toISOString() === '2026-07-17T09:00:00.000Z');
  ok('mostRecentWeekly is in the past', m <= now);
  // Friday 09:00 London has not arrived at 08:00 UTC, so go back one week.
  const early = new Date('2026-07-17T08:00:00Z');
  const m2 = logic.mostRecentWeekly('Friday', '10:00', early, 'Europe/London');
  ok('before the London slot on the day itself → previous week', m2.toISOString() === '2026-07-10T09:00:00.000Z');
  // Friday 10:00 London exactly counts as now.
  const onTime = new Date('2026-07-17T09:00:00Z');
  const m3 = logic.mostRecentWeekly('Friday', '10:00', onTime, 'Europe/London');
  ok('exactly on the London slot counts as today', m3.getTime() === onTime.getTime());
}

// --- auto-open: whether to open a new poll ---------------------------------
{
  const cfg = logic.withDefaults({ gameDay: 'Tuesday', kickoff: '20:00', pollOpenDay: 'Friday', pollOpenTime: '10:00' });
  const now = new Date('2026-07-18T14:00:00Z'); // Saturday, after Fri 10am London open
  const plan = logic.autoOpenPlan(cfg, { status: 'completed' }, now, null);
  ok('opens once last game completed', plan && plan.kickoffAt === '2026-07-21T19:00:00.000Z');
  ok('open plan carries a date label', plan && typeof plan.dateLabel === 'string' && plan.dateLabel.length > 0);
  ok('blocks while last game still open', logic.autoOpenPlan(cfg, { status: 'open' }, now, null) === null);
  ok('blocks while last game locked', logic.autoOpenPlan(cfg, { status: 'locked' }, now, null) === null);
  ok('opens after cancelled game (older kickoff)', logic.autoOpenPlan(cfg, { status: 'cancelled', kickoffAt: '2026-07-14T19:00:00Z' }, now, null) !== null);
  // A game cancelled for THIS week has the same kickoff the poll would target — don't re-open it.
  ok('does NOT re-open the same week a game was cancelled', logic.autoOpenPlan(cfg, { status: 'cancelled', kickoffAt: plan.kickoffAt }, now, null) === null);
  ok('opens with no previous game', logic.autoOpenPlan(cfg, null, now, null) !== null);
  ok('does not re-open the same week twice', logic.autoOpenPlan(cfg, { status: 'completed' }, now, plan.kickoffAt) === null);
  // Before the Friday 10:00 slot the most-recent open moment is a week ago,
  // whose kickoff has already passed — so nothing new opens until the slot lands.
  const beforeOpen = new Date('2026-07-17T08:00:00Z'); // Fri 09:00 London, slot not reached
  ok('does not open before the London poll-open slot arrives', logic.autoOpenPlan(cfg, { status: 'completed' }, beforeOpen, null) === null);
}

// --- announcement: staged, reviewable, auto-sends after grace --------------
{
  const cfg = logic.withDefaults({ announceGraceMinutes: 60 });
  const now = new Date('2026-07-17T10:00:00');
  const game = { id: 'g9', dateLabel: 'Tuesday 21 Jul', kickoffAt: '2026-07-21T19:00:00Z', venue: 'Pitch 10' };
  const roster = [{ id: 'a', name: 'Al', email: 'al@x.com' }, { id: 'b', name: 'Bo', email: null }, { id: 'c', name: 'Cy', email: 'cy@x.com' }];
  const ann = logic.buildAnnouncement('poll-open', { game, recipients: roster, config: cfg }, now);
  ok('announcement targets the game', ann.gameId === 'g9' && ann.dateLabel === 'Tuesday 21 Jul');
  ok('announcement carries its kind', ann.kind === 'poll-open');
  ok('announcement snapshots recipients', ann.recipients.length === 3 && ann.recipients[1].email === null);
  ok('announcement starts pending', ann.status === 'pending' && ann.excludedIds.length === 0);
  ok('sendAfter is now + grace', new Date(ann.sendAfter).getTime() === now.getTime() + 60 * 60000);
  ok('not ready during the grace window', !logic.announcementReady(ann, now));
  ok('ready once the window elapses', logic.announcementReady(ann, new Date(now.getTime() + 61 * 60000)));
  ok('cancelled announcements never send', !logic.announcementReady({ ...ann, status: 'cancelled' }, new Date(now.getTime() + 999 * 60000)));
  ok('audience is everyone by default', logic.announcementAudience(ann).length === 3);
  ok('deselected recipients are dropped', logic.announcementAudience({ ...ann, excludedIds: ['b'] }).map(r => r.id).join() === 'a,c');
  // zero grace = send on the next check
  const now0 = logic.buildAnnouncement('poll-open', { game, recipients: roster, config: logic.withDefaults({ announceGraceMinutes: 0 }) }, now);
  ok('zero grace is immediately ready', logic.announcementReady(now0, now));

  // --- content per kind + staleness ---
  const openGame = { id: 'g9', status: 'open' };
  const cancelGame = { id: 'g9', status: 'cancelled' };
  ok('poll-open valid vs open game', logic.announcementValid(ann, openGame, 'g9'));
  ok('poll-open invalid vs cancelled game', !logic.announcementValid(ann, cancelGame, 'g9'));
  ok('poll-open invalid vs a different game', !logic.announcementValid(ann, openGame, 'other'));

  const resc = logic.buildAnnouncement('reschedule', { game, recipients: roster, config: cfg }, now);
  const rc = logic.announcementContent(resc, 'TNTF');
  ok('reschedule content reads as moved', rc.heading === 'The game has moved' && /moved to/.test(rc.paragraphs[0]));

  const canc = logic.buildAnnouncement('cancellation', { game: cancelGame, recipients: roster, config: cfg }, now);
  ok('cancellation valid vs cancelled game', logic.announcementValid(canc, cancelGame, 'g9'));
  ok('cancellation invalid vs open game', !logic.announcementValid(canc, openGame, 'g9'));
  const cc = logic.announcementContent(canc, 'TNTF');
  ok('cancellation content reads as no game', cc.heading === 'No game this week' && /called off/.test(cc.paragraphs[0]));

  const line = logic.buildAnnouncement('lineup', { game, recipients: roster, config: cfg, teams: { bibs: ['Al', 'Bo'], nonbibs: ['Cy'] } }, now);
  const lc = logic.announcementContent(line, 'TNTF');
  ok('lineup content lists both sides', /Bibs: Al, Bo/.test(lc.paragraphs[1]) && /Non-bibs: Cy/.test(lc.paragraphs[2]));
  ok('lineup subject names the date', /line-up for Tuesday 21 Jul/.test(lc.subject));
  ok('lineup says "as it stands right now"', /as it stands right now/i.test(lc.paragraphs[0]));
  ok('lineup forewarns of late changes', lc.paragraphs.some(p => /last-minute changes/i.test(p) && /check the app/i.test(p)));
  // line-up auto-sends 2h (default) before kickoff, not after a grace window
  ok('lineup sends 2h before kickoff', new Date(line.sendAfter).getTime() === new Date(game.kickoffAt).getTime() - 2 * 3600000);
  const line1 = logic.buildAnnouncement('lineup', { game, recipients: roster, config: logic.withDefaults({ lineupHoursBefore: 1 }) }, now);
  ok('lineup lead time is configurable', new Date(line1.sendAfter).getTime() === new Date(game.kickoffAt).getTime() - 1 * 3600000);
  ok('lineup heading is just "Line-up"', lc.heading === 'Line-up');

  // --- a throttled notifier must not strand the line-up past kick-off -------
  // GitHub deprioritises scheduled workflows on quiet repos, so the every-5-min
  // cron can really be every few hours. The line-up's window is only 2h wide by
  // default, so waiting for sendAfter can mean never sending at all.
  {
    const kickoff = new Date(game.kickoffAt).getTime();
    const at = ms => new Date(kickoff + ms);
    const healthy = { nextRunMinutes: 5 };
    const throttled = { nextRunMinutes: 240 };  // 4h between runs

    ok('estimate falls back to the nominal interval with no history',
      logic.nextRunEstimateMinutes([], 5) === 5);
    ok('estimate takes the worst recent gap while samples are few',
      logic.nextRunEstimateMinutes([6, 190, 42], 5) === 190);
    ok('estimate never dips below the nominal interval',
      logic.nextRunEstimateMinutes([1, 2], 5) === 5);
    ok('estimate ignores junk values',
      logic.nextRunEstimateMinutes([null, -3, 'x', 30], 5) === 30);
    ok('estimate is capped so a wild sample cannot dominate',
      logic.nextRunEstimateMinutes([60 * 24 * 14], 5) === logic.MAX_RUN_ESTIMATE_MINUTES);
    // With enough samples the single worst is discarded, so one outage doesn't
    // leave us sending line-ups half a day early for the next dozen runs.
    ok('estimate discards the worst of several samples',
      logic.nextRunEstimateMinutes([100, 200, 300, 60 * 24 * 14], 5) === 300);
    ok('estimate trims only once, keeping the rest conservative',
      logic.nextRunEstimateMinutes([100, 200, 300, 9999, 9999], 5) === 9999
        ? false : logic.nextRunEstimateMinutes([100, 200, 300, 9999, 9999], 5) === logic.MAX_RUN_ESTIMATE_MINUTES);
    ok('estimate on the real measured cadence clears a 2h line-up window',
      logic.nextRunEstimateMinutes([197, 412, 100, 241, 322, 206, 137, 348, 294], 5) === 348);

    // 6h before kickoff: nothing is due yet either way.
    ok('healthy notifier holds the line-up 6h out',
      !logic.announcementReady(line, at(-6 * 3600000), healthy));
    ok('throttled notifier still holds the line-up 6h out',
      !logic.announcementReady(line, at(-6 * 3600000), throttled));

    // 3h before kickoff: sendAfter is 2h before, so the plain rule says "hold".
    // A 4h-gap notifier won't be back in time, so it must send now.
    ok('healthy notifier holds until its send time',
      !logic.announcementReady(line, at(-3 * 3600000), healthy));
    ok('throttled notifier sends early rather than miss kick-off',
      logic.announcementReady(line, at(-3 * 3600000), throttled));
    ok('the early-send branch is what fired',
      logic.announcementDeadlineDue(line, at(-3 * 3600000), throttled));

    // Past its send time, both send — the normal path is unchanged.
    ok('healthy notifier sends once its send time arrives',
      logic.announcementReady(line, at(-1 * 3600000), healthy));

    // No estimate supplied → exactly the old behaviour, so the browser (which
    // can't read meta/notify) sees no change.
    ok('no estimate means the plain grace-window rule',
      !logic.announcementReady(line, at(-3 * 3600000)));

    // The early send is for the line-up only: the others have no hard deadline.
    ok('poll-open is never sent early', !logic.announcementDeadlineDue(ann, now, throttled));
    ok('reschedule is never sent early', !logic.announcementDeadlineDue(resc, now, throttled));
    ok('a held announcement is never sent early',
      !logic.announcementReady({ ...line, status: 'held' }, at(-3 * 3600000), throttled));

    // --- what the organiser's card says about a late notifier ---------------
    ok('progress: held before its send time',
      logic.announcementProgress(line, at(-3 * 3600000)).state === 'held');
    ok('progress: due right on its send time',
      logic.announcementProgress(line, at(-2 * 3600000)).state === 'due');
    ok('progress: still due a few minutes later',
      logic.announcementProgress(line, at(-2 * 3600000 + 5 * 60000)).state === 'due');
    const lateP = logic.announcementProgress(line, at(-30 * 60000));
    ok('progress: late once well past its send time', lateP.state === 'late');
    ok('progress: reports how overdue it is', lateP.overdueMinutes === 90);
    ok('progress: counts down to kick-off', lateP.minutesToKickoff === 30);
    ok('progress: missed once kick-off has gone',
      logic.announcementProgress(line, at(10 * 60000)).state === 'missed');
    ok('progress: nothing to report once sent',
      logic.announcementProgress({ ...line, status: 'sent' }, at(-30 * 60000)) === null);
  }

  // reserves + per-player pitch cost
  const gameCap = { id: 'g9', dateLabel: 'Tue 21', kickoffAt: '2026-07-21T19:00:00Z', venue: 'Pitch 10', capacity: 14 };
  const withCost = logic.buildAnnouncement('lineup', {
    game: gameCap, recipients: roster, config: logic.withDefaults({ pitchCost: 113 }),
    teams: {
      bibs: ['B1', 'B2', 'B3', 'B4', 'B5', 'B6', 'B7', 'B8'],
      nonbibs: ['N1', 'N2', 'N3', 'N4', 'N5', 'N6', 'N7', 'N8']
    },
    reserves: ['Cy', 'Di']
  }, now);
  ok('per-player cost follows the published 16-player line-up, not stored capacity 14', Math.abs(logic.perPlayerCost(withCost) - 113 / 16) < 1e-9);
  const wc = logic.announcementContent(withCost, 'TNTF');
  ok('lineup lists reserves in order', wc.paragraphs.some(p => /Reserves: Cy, Di/.test(p)));
  ok('lineup states the per-player cost from the published line-up size', wc.paragraphs.some(p => /£7\.06 each/.test(p) && /£113\.00 split 16 ways/.test(p)));
  ok('no cost line when pitch cost is zero', !logic.announcementContent(logic.buildAnnouncement('lineup', { game: gameCap, config: logic.withDefaults({ pitchCost: 0 }) }, now), 'TNTF').paragraphs.some(p => /each this week/.test(p)));
}

// --- past kickoff: registration closes after the game starts ---------------
{
  const now = new Date('2026-07-21T21:00:00'); // an hour into a Tue 20:00 kickoff
  ok('open game past kickoff → close', logic.pastKickoff({ status: 'open', kickoffAt: '2026-07-21T19:00:00Z' }, now));
  ok('locked game past kickoff → close', logic.pastKickoff({ status: 'locked', kickoffAt: '2026-07-21T19:00:00Z' }, now));
  ok('future kickoff → leave open', !logic.pastKickoff({ status: 'open', kickoffAt: '2026-07-28T19:00:00Z' }, now));
  ok('completed game → not reclosed', !logic.pastKickoff({ status: 'completed', kickoffAt: '2026-07-21T19:00:00Z' }, now));
  ok('game with no kickoff → ignored', !logic.pastKickoff({ status: 'open' }, now));
}

// --- notification diff: who changed status because of others ---------------
{
  const prev = { a: 'confirmed', b: 'confirmed', c: 'waitlist', d: 'waitlist' };
  const curr = { a: 'confirmed', c: 'confirmed', d: 'waitlist', e: 'waitlist' };
  // b withdrew (gone), c promoted, e is brand new (self sign-up)
  const changes = logic.diffStatuses(prev, curr);
  const byId = Object.fromEntries(changes.map(c => [c.playerId, c.kind]));
  ok('promotion off the reserves is flagged', byId.c === 'promoted');
  ok('brand-new sign-up is NOT notified (self-initiated)', !('e' in byId));
  ok('players who withdrew are not flagged', !('b' in byId));
  ok('unchanged players are not flagged', !('a' in byId) && !('d' in byId));
}
{
  const changes = logic.diffStatuses({ a: 'confirmed' }, { a: 'waitlist' });
  ok('being bumped from squad to reserve is flagged', changes[0] && changes[0].kind === 'bumped');
}

// --- player stats from frozen game results ---------------------------------
{
  const games = [
    { id: 'g1', status: 'completed', dateLabel: 'Wk1', completedAt: '2026-01-06T21:00:00Z',
      result: { confirmed: ['a', 'b'], reserves: ['c'] },
      signups: [{ playerId: 'a', status: 'in' }, { playerId: 'b', status: 'in' }, { playerId: 'c', status: 'in' }] },
    { id: 'g2', status: 'completed', dateLabel: 'Wk2', completedAt: '2026-01-13T21:00:00Z',
      result: { confirmed: ['b', 'c'], reserves: [] },
      signups: [{ playerId: 'a', status: 'withdrawn' }, { playerId: 'b', status: 'in' }, { playerId: 'c', status: 'in' }] },
    { id: 'g3', status: 'open', signups: [] } // ignored
  ];
  const a = logic.playerStats('a', games);
  ok('player A played 1 of 2 invited', a.played === 1 && a.invited === 2);
  ok('player A has 1 dropout', a.dropouts === 1);
  ok('total counts all completed games', a.total === 2);
  ok('player A attendance = 50% (of all games)', a.attendancePct === 50);
  ok('history is newest-first', a.history[0].dateLabel === 'Wk2');
  const c = logic.playerStats('c', games);
  ok('player C was reserve in wk1, played wk2', c.played === 1 && c.history.some(h => h.reserve));
  // A regular involved in only some games isn't 100% — it's out of ALL games.
  const many = [
    { id: 'x1', status: 'completed', result: { confirmed: ['p'], reserves: [] }, signups: [{ playerId: 'p', status: 'in' }] },
    { id: 'x2', status: 'completed', result: { confirmed: ['q'], reserves: [] }, signups: [] },
    { id: 'x3', status: 'completed', result: { confirmed: ['q'], reserves: [] }, signups: [] }
  ];
  const p = logic.playerStats('p', many);
  ok('attendance is played/total, not played/involved (1 of 3 = 33%)', p.played === 1 && p.invited === 1 && p.total === 3 && p.attendancePct === 33);
}

// --- win/loss analytics ----------------------------------------------------
{
  const games = [
    { id: '1', status: 'completed', date: '2026-01-01', teams: { bibs: ['x', 'y'], nonbibs: ['z'] }, scores: { bibs: 3, nonbibs: 1 } }, // X win
    { id: '2', status: 'completed', date: '2026-01-08', teams: { bibs: ['z'], nonbibs: ['x'] }, scores: { bibs: 2, nonbibs: 0 } },       // X loss
    { id: '3', status: 'completed', date: '2026-01-15', teams: { bibs: ['x'], nonbibs: ['z'] }, scores: { bibs: 4, nonbibs: 4 } },       // X draw
    { id: '4', status: 'completed', date: '2026-01-22', teams: { bibs: ['x'], nonbibs: ['z'] }, scores: { bibs: 6, nonbibs: 2 } },       // X win
    { id: '5', status: 'open', teams: { bibs: ['x'], nonbibs: [] }, scores: { bibs: 0, nonbibs: 0 } } // ignored
  ];
  const a = logic.playerAnalytics('x', games);
  ok('analytics played=4', a.played === 4);
  ok('analytics W/D/L = 2/1/1', a.wins === 2 && a.draws === 1 && a.losses === 1);
  ok('analytics win% = 50', a.winPct === 50);
  ok('goals for/against aggregated', a.gf === 13 && a.ga === 9);
  ok('current streak = W1', a.currentStreak.type === 'W' && a.currentStreak.count === 1);
  ok('longest unbeaten = 2', a.longestUnbeaten === 2);
  ok('form newest-first starts W, length 4', a.form[0] === 'W' && a.form.length === 4);
  const z = logic.playerAnalytics('z', games);
  ok('opponent mirror: Z 1W/2L/1D', z.wins === 1 && z.losses === 2 && z.draws === 1);
}

// --- form/streak order when games have no `date` (completed in-app) ---------
{
  // No `date` field — only completedAt/kickoffAt — and given out of order.
  const games = [
    { id: 'b', status: 'completed', completedAt: '2026-02-08T21:00:00Z', teams: { bibs: ['x'], nonbibs: ['z'] }, scores: { bibs: 0, nonbibs: 2 } }, // X loss (2nd)
    { id: 'c', status: 'completed', completedAt: '2026-02-15T21:00:00Z', teams: { bibs: ['x'], nonbibs: ['z'] }, scores: { bibs: 3, nonbibs: 0 } }, // X win (3rd, newest)
    { id: 'a', status: 'completed', completedAt: '2026-02-01T21:00:00Z', teams: { bibs: ['x'], nonbibs: ['z'] }, scores: { bibs: 1, nonbibs: 0 } }  // X win (1st, oldest)
  ];
  const a = logic.playerAnalytics('x', games);
  ok('undated games order by completedAt (form newest-first W,L,W)', a.form.join('') === 'WLW');
  ok('current streak reads the true most-recent game (W1, not L)', a.currentStreak.type === 'W' && a.currentStreak.count === 1);
  // kickoffAt works as a fallback too
  const byKick = [
    { id: 'k2', status: 'completed', kickoffAt: '2026-03-08T19:00:00Z', teams: { bibs: ['x'], nonbibs: ['z'] }, scores: { bibs: 0, nonbibs: 1 } }, // loss, newest
    { id: 'k1', status: 'completed', kickoffAt: '2026-03-01T19:00:00Z', teams: { bibs: ['x'], nonbibs: ['z'] }, scores: { bibs: 2, nonbibs: 1 } }  // win, oldest
  ];
  ok('kickoffAt fallback orders correctly (current streak L1)', logic.playerAnalytics('x', byKick).currentStreak.type === 'L');
}

// --- team balancer ----------------------------------------------------------
{
  const P = {
    a: { id: 'a', attrs: { fitness: 20, skill: 20, strength: 20, speed: 20 } }, // 80
    b: { id: 'b', attrs: { fitness: 15, skill: 15, strength: 15, speed: 15 } }, // 60
    c: { id: 'c', attrs: { fitness: 10, skill: 10, strength: 10, speed: 10 } }, // 40
    d: { id: 'd', attrs: { fitness: 5, skill: 5, strength: 5, speed: 5 } }      // 20
  };
  const { bibs, nonbibs, bibsTotal, nonbibsTotal } = logic.balanceTeams(['a', 'b', 'c', 'd'], P);
  ok('balancer splits into equal sizes', bibs.length === 2 && nonbibs.length === 2);
  ok('balancer keeps totals equal here (80+20 vs 60+40)', bibsTotal === nonbibsTotal);
  ok('everyone placed exactly once', new Set([...bibs, ...nonbibs]).size === 4);
  ok('attrOverall defaults missing attrs to 10 (=40)', logic.attrOverall({}) === 40);
  ok('attrOverall sums provided attrs', logic.attrOverall(P.a) === 80);
}

// --- cold season + adverse-weather loyalty bonus ---------------------------
{
  const cfg = logic.withDefaults({}); // defaults: weatherBonus 1, coldSeasonBonus 1, coldMonths Nov–Mar
  ok('January counts as cold season', logic.isColdSeason('2026-01-13T20:00:00', cfg));
  ok('July is not cold season', !logic.isColdSeason('2026-07-14T20:00:00', cfg));
  const both = logic.completionBonus(cfg, { adverseWeather: true, coldSeason: true });
  ok('adverse + cold stacks to +2', both.bonus === 2 && both.reasons.length === 2);
  const wxOnly = logic.completionBonus(cfg, { adverseWeather: true, coldSeason: false });
  ok('adverse weather alone is +1', wxOnly.bonus === 1);
  const none = logic.completionBonus(cfg, { adverseWeather: false, coldSeason: false });
  ok('fine summer game gets no bonus', none.bonus === 0 && none.reasons.length === 0);
  const custom = logic.completionBonus(logic.withDefaults({ scoring: { weatherBonus: 3, coldSeasonBonus: 0 } }), { adverseWeather: true, coldSeason: true });
  ok('bonuses honour custom config (weather 3, cold 0)', custom.bonus === 3);
}

// --- last-minute "stepping in" detection -----------------------------------
{
  const cfg = logic.withDefaults({}); // lateSignupHours 24
  const kick = '2026-01-13T20:00:00Z';
  ok('sign up 11h before is late', logic.isLateSignup(cfg, '2026-01-13T09:00:00Z', kick));
  ok('sign up 3 days before is not late', !logic.isLateSignup(cfg, '2026-01-10T09:00:00Z', kick));
  ok('exactly 24h before counts as late', logic.isLateSignup(cfg, '2026-01-12T20:00:00Z', kick));
  const custom = logic.withDefaults({ scoring: { lateSignupHours: 12 } });
  ok('honours custom window (11h ≤ 12h)', logic.isLateSignup(custom, '2026-01-13T09:00:00Z', kick));
  ok('outside custom 12h window', !logic.isLateSignup(custom, '2026-01-13T05:00:00Z', kick));
}

// --- gap-aware late-signup bonus -------------------------------------------
{
  const kick = '2026-01-13T20:00:00Z';
  const early = '2026-01-10T10:00:00Z';   // in good time
  const late = '2026-01-13T12:00:00Z';    // 8h before → last minute
  const players = {};
  for (let i = 1; i <= 6; i++) players['p' + i] = { id: 'p' + i, name: 'P' + i, loyalty: 10 - i };
  const cfg = logic.withDefaults({}); // playedReward 2, lateSignupBonusGames 4 → +8

  // Under-subscribed: capacity 4, only 3 in good time + 1 late → the late one fills a gap.
  const short = [
    { playerId: 'p1', status: 'in', joinedAt: early },
    { playerId: 'p2', status: 'in', joinedAt: early },
    { playerId: 'p3', status: 'in', joinedAt: early },
    { playerId: 'p4', status: 'in', joinedAt: late }
  ];
  const a1 = logic.lateSignupAwards(short, players, cfg, kick, 4);
  ok('late sign-up that fills a gap is rewarded +8', a1.p4 === 8 && Object.keys(a1).length === 1);

  // Over-subscribed: capacity 3, 4 in good time + 1 late → nobody needed the late one.
  const full = [
    { playerId: 'p1', status: 'in', joinedAt: early },
    { playerId: 'p2', status: 'in', joinedAt: early },
    { playerId: 'p3', status: 'in', joinedAt: early },
    { playerId: 'p4', status: 'in', joinedAt: early },
    { playerId: 'p5', status: 'in', joinedAt: late }
  ];
  ok('late sign-up gets nothing when squad was already full', Object.keys(logic.lateSignupAwards(full, players, cfg, kick, 3)).length === 0);

  // Two gaps, three late sign-ups → only two bonuses (capped at gaps), highest loyalty first.
  const twoGaps = [
    { playerId: 'p1', status: 'in', joinedAt: early },
    { playerId: 'p2', status: 'in', joinedAt: early },
    { playerId: 'p3', status: 'in', joinedAt: late }, // loyalty 7
    { playerId: 'p4', status: 'in', joinedAt: late }, // loyalty 6
    { playerId: 'p5', status: 'in', joinedAt: late }  // loyalty 5
  ];
  const a3 = logic.lateSignupAwards(twoGaps, players, cfg, kick, 4);
  ok('bonuses capped at the number of gaps (2)', Object.keys(a3).length === 2);
  ok('gap bonuses go to the highest-ranked late sign-ups', a3.p3 === 8 && a3.p4 === 8 && !a3.p5);
}

// --- config self-heal patch ------------------------------------------------
{
  const old = logic.configMigrationPatch({ venue: 'Pitch 10', lat: null, lon: null });
  ok('old placeholder venue is migrated', old.venue === 'Pitch 10 - Nou Camp');
  ok('null coords are filled from defaults', typeof old.lat === 'number' && typeof old.lon === 'number');
  const done = logic.configMigrationPatch({ venue: 'Pitch 10 - Nou Camp', lat: 53.81928, lon: -1.74367, configVersion: 4, timeZone: 'Europe/London' });
  ok('already-current config needs no patch', Object.keys(done).length === 0);
  const custom = logic.configMigrationPatch({ venue: 'Powerleague', lat: 51.5, lon: -0.1, configVersion: 3 });
  ok('a custom venue is left untouched', !('venue' in custom) && !('lat' in custom));
  const absent = logic.configMigrationPatch({ venue: 'Pitch 10 - Nou Camp', configVersion: 3 }); // no lat/lon keys → defaults apply
  ok('version-three config receives only the timezone upgrade', absent.timeZone === 'Europe/London' && absent.configVersion === 4);
  // v2 one-time PIN reset + v3 tier reset for a pre-versioned config
  const pins = logic.configMigrationPatch({ venue: 'Pitch 10 - Nou Camp', lat: 1, lon: 1, adminPin: '1234', stattoPin: '2468' });
  ok('pre-v2 config adopts the new organiser PIN', pins.adminPin === '07525418924');
  ok('pre-v2 config adopts the new Statto PIN', pins.stattoPin === '7869');
  ok('migration stamps configVersion 4', pins.configVersion === 4);
  ok('pre-v3 config adopts the new penalty tiers', pins.scoring.dropoutTiers.some(t => t.penalty === 10));
  ok('older configs gain the London timezone', pins.timeZone === 'Europe/London');
  const kept = logic.configMigrationPatch({ venue: 'Pitch 10 - Nou Camp', lat: 1, lon: 1, adminPin: '9999', configVersion: 4, timeZone: 'Europe/London' });
  ok('a current config keeps its organiser PIN (no re-reset)', !('adminPin' in kept));
  // a v2 config (PINs done) still gets the v3 tier bump, but not the PINs again
  const v2 = logic.configMigrationPatch({ venue: 'Pitch 10 - Nou Camp', lat: 1, lon: 1, adminPin: '9999', configVersion: 2 });
  ok('v2 config gets tiers but not PINs', !('adminPin' in v2) && !!v2.scoring && v2.configVersion === 4 && v2.timeZone === 'Europe/London');
}

// --- duplicate account detection (same uid) --------------------------------
{
  const players = {
    hist: { id: 'hist', name: 'Faisal', uid: 'g1', gamesPlayed: 16, loyalty: 32 },
    a: { id: 'a', name: 'Faisal Mushtaq', uid: 'g1', account: true, gamesPlayed: 0, loyalty: 0, createdAt: '2026-07-01' },
    b: { id: 'b', name: 'Faisal Mushtaq', uid: 'g1', account: true, gamesPlayed: 0, loyalty: 0, createdAt: '2026-07-02' },
    other: { id: 'other', name: 'Suki', uid: 'g2', gamesPlayed: 5 },
    nouid: { id: 'nouid', name: 'History Only' }
  };
  const merges = logic.duplicateMerges(players);
  ok('two dup accounts → two merges, kept on the historic record', merges.length === 2 && merges.every(m => m.keep === 'hist'));
  ok('a lone uid is not merged', !merges.some(m => m.drop === 'other' || m.keep === 'other'));
  ok('records without a uid are ignored', !merges.some(m => m.drop === 'nouid' || m.keep === 'nouid'));
  ok('clean roster needs no merges', logic.duplicateMerges({ x: { id: 'x', uid: 'z' }, y: { id: 'y', uid: 'w' } }).length === 0);
}

// --- recompute loyalty from history (incl. weather) ------------------------
{
  const games = [
    { id: 'g1', status: 'completed', date: '2026-01-13', teams: { bibs: ['a', 'b'], nonbibs: ['c'] } }, // cold season (Jan)
    { id: 'g2', status: 'completed', date: '2026-07-14', teams: { bibs: ['a'], nonbibs: ['c'] } },       // summer
    { id: 'g3', status: 'open', teams: { bibs: ['a'], nonbibs: [] } }                                    // ignored
  ];
  const cfg = logic.withDefaults({}); // played 2, weather 1, cold 1
  ok('gamePlayers reads both teams', logic.gamePlayers(games[0]).sort().join() === 'a,b,c');
  // no weather data → only base + cold-season bonuses
  const base = logic.recomputeLoyalty(games, cfg, {});
  ok('cold-season game gives +3, summer +2 → a = 5', base.a.loyalty === 5 && base.a.gamesPlayed === 2);
  ok('player only in the Jan game gets +3', base.b.loyalty === 3 && base.b.gamesPlayed === 1);
  // mark the summer game adverse → that game becomes +3 for its players
  const wx = logic.recomputeLoyalty(games, cfg, { g2: true });
  ok('adverse flag adds the weather bonus (a = 3 + 3 = 6)', wx.a.loyalty === 6);
  ok('open games never count', !('open' in base) && base.a.gamesPlayed === 2);
}

// --- personal goals (from goalscorers) -------------------------------------
{
  const games = [
    { id: '1', status: 'completed', date: '2026-01-01', teams: { bibs: ['x'], nonbibs: ['z'] }, scores: { bibs: 3, nonbibs: 1 }, goals: { x: 2, z: 1 } },
    { id: '2', status: 'completed', date: '2026-01-08', teams: { bibs: ['x'], nonbibs: ['z'] }, scores: { bibs: 1, nonbibs: 0 }, goals: { x: 1 } },
    { id: '3', status: 'completed', date: '2026-01-15', teams: { bibs: ['x'], nonbibs: ['z'] }, scores: { bibs: 0, nonbibs: 0 } } // no goals logged
  ];
  const x = logic.playerAnalytics('x', games);
  ok('personal goals sum across games (2+1=3)', x.pg === 3);
  ok('team goals still separate from personal', x.gf === 4);
  const z = logic.playerAnalytics('z', games);
  ok('opponent personal goals counted (1)', z.pg === 1);
  ok('no personal goals when none logged', logic.playerAnalytics('nobody', games).pg === 0);
}

// --- player performance (stats) --------------------------------------------
{
  const games = [
    { id: '1', status: 'completed', date: '2026-01-01', teams: { bibs: ['x'], nonbibs: ['z'] },
      stats: { x: { g: 2, a: 1, sv: 3, sh: 5, sot: 3 }, z: { g: 1 } } },
    { id: '2', status: 'completed', date: '2026-01-08', teams: { bibs: ['x'], nonbibs: ['z'] },
      stats: { x: { g: 1, sh: 3, sot: 1 } } },
    { id: '3', status: 'open', teams: { bibs: ['x'], nonbibs: ['z'] }, stats: { x: { g: 9 } } } // open → ignored
  ];
  const x = logic.playerPerformance('x', games);
  ok('performance sums goals across completed games (2+1=3)', x.g === 3);
  ok('performance sums assists (1)', x.a === 1);
  ok('performance counts only games with stats recorded', x.games === 2);
  ok('open games are not counted in performance', x.g === 3); // the g:9 open game excluded
  ok('shots-on-target % derived (4/8=50)', x.sotPct === 50);
  ok('missing stat keys default to 0', x.tkl === 0 && x.blk === 0);
  const none = logic.playerPerformance('nobody', games);
  ok('a player with no recorded stats has 0 games', none.games === 0 && none.g === 0);
  ok('STATS lists goals first (priority order)', logic.STATS[0].key === 'g' && logic.STATS[1].key === 'a');
}

// --- goals via the quick scorer entry count toward GP and G ----------------
{
  const games = [
    { id: 'g1', status: 'completed', date: '2026-04-01', teams: { bibs: ['x'], nonbibs: ['z'] },
      scores: { bibs: 3, nonbibs: 1 }, goals: { x: 2, z: 1 } },        // goals only, no stat line
    { id: 'g2', status: 'completed', date: '2026-04-08', teams: { bibs: ['x'], nonbibs: ['z'] },
      stats: { x: { g: 1, a: 1 } } },                                  // full stat line only
    { id: 'g3', status: 'completed', date: '2026-04-15', teams: { bibs: ['x'], nonbibs: ['z'] },
      stats: { x: { g: 2 } }, goals: { x: 2 } }                        // both, as the full-stats flow saves
  ];
  const x = logic.playerPerformance('x', games);
  ok('a goals-only game counts toward stats-games', x.games === 3);
  ok('goals-only goals add to the total with no double count (2+1+2=5)', x.g === 5);
  ok('assists still come only from full stat lines', x.a === 1);
  const z = logic.playerPerformance('z', games);
  ok('a scorer with only a quick goal shows a stats-game and G 1', z.games === 1 && z.g === 1);
}

// --- GP = games played (appearances), scored or not ------------------------
{
  const games = [
    { id: 'a1', status: 'completed', date: '2026-05-01', teams: { bibs: ['p', 'q'], nonbibs: ['r'] },
      scores: { bibs: 1, nonbibs: 0 }, goals: { p: 1 } },            // p scored, q played (no goal)
    { id: 'a2', status: 'completed', date: '2026-05-08', teams: { bibs: ['q'], nonbibs: ['r'] },
      scores: { bibs: 0, nonbibs: 2 } },                             // q & r played, nobody logged a goal
    { id: 'a3', status: 'open', teams: { bibs: ['q'], nonbibs: ['r'] } } // open → never counts
  ];
  ok('player who played but never scored still has GP (appearances)', logic.playerPerformance('q', games).appearances === 2);
  ok('…and shows 0 goals', logic.playerPerformance('q', games).g === 0);
  ok('a scorer’s appearances count too', logic.playerPerformance('p', games).appearances === 1 && logic.playerPerformance('p', games).g === 1);
  ok('appearances ignore open games', logic.playerPerformance('r', games).appearances === 2);
  ok('someone who never played has 0 appearances', logic.playerPerformance('nobody', games).appearances === 0);
  // Falls back to result.confirmed when a completed game has no teams.
  const legacy = [{ id: 'L', status: 'completed', date: '2026-06-01', result: { confirmed: ['q'], reserves: [] } }];
  ok('appearances fall back to the result when there are no teams', logic.playerPerformance('q', legacy).appearances === 1);
}

// --- personal goals prefer stats over the legacy goals map -----------------
{
  const games = [
    { id: '1', status: 'completed', date: '2026-02-01', teams: { bibs: ['x'], nonbibs: ['z'] },
      scores: { bibs: 2, nonbibs: 0 }, goals: { x: 5 }, stats: { x: { g: 2 } } } // stats win over goals
  ];
  ok('playerAnalytics reads personal goals from stats when present', logic.playerAnalytics('x', games).pg === 2);
}

// --- ratings, MOTM and own goals -------------------------------------------
{
  const games = [
    { id: '1', status: 'completed', date: '2026-03-01', teams: { bibs: ['x'], nonbibs: ['z'] },
      stats: { x: { g: 1 } }, selfRatings: { x: 4 }, stattoRatings: { x: 2 }, motm: ['x'], ownGoals: { z: 1 } },
    { id: '2', status: 'completed', date: '2026-03-08', teams: { bibs: ['x'], nonbibs: ['z'] },
      selfRatings: { x: 5 }, motm: ['x', 'z'] } // no stats entry, self-rating only
  ];
  ok('effectiveRating averages self+statto (4,2 → 3)', logic.effectiveRating(games[0], 'x') === 3);
  ok('effectiveRating uses the lone value when only one side rated', logic.effectiveRating(games[1], 'x') === 5);
  ok('effectiveRating is null when unrated', logic.effectiveRating(games[0], 'z') === null);
  ok('isMotm reads the motm array', logic.isMotm(games[0], 'x') && !logic.isMotm(games[0], 'z'));
  ok('multiple MOTM per game allowed', logic.isMotm(games[1], 'x') && logic.isMotm(games[1], 'z'));
  const x = logic.playerPerformance('x', games);
  ok('performance avg rating over rated games ((3+5)/2 = 4)', x.rating === 4 && x.ratingGames === 2);
  ok('MOTM count across games', x.motm === 2);
  ok('rating games counted even without a stats entry', x.games === 1 && x.ratingGames === 2);
  const z = logic.playerPerformance('z', games);
  ok('own goals summed per player', z.og === 1);
  ok('own goals are not personal goals', z.g === 0);
  ok('one MOTM award for z', z.motm === 1);
  ok('unrated player has 0 rating and 0 rating games', z.rating === 0 && z.ratingGames === 0);
}

// --- spreadsheet import (import.js) ----------------------------------------
{
  const sheet = await import('../public/import.js');
  const players = {
    p1: { id: 'p1', name: 'Faisal' },
    p2: { id: 'p2', name: 'Haris Farooq' },
    p3: { id: 'p3', name: 'Tom Exon' }
  };
  const games = [
    { id: 'g_2026-07-14', date: '2026-07-14', dateLabel: 'Tue 14 Jul', status: 'completed', stats: { p3: { g: 1, sv: 2 } } },
    { id: 'g_2026-07-07', date: '2026-07-07', dateLabel: 'Tue 7 Jul', status: 'completed' }
  ];

  // CSV, single game via target, name matching (full + first name)
  const csv = 'Player,Goals,Assists,Rating,MOTM,Own goals\nFaisal,2,1,4,yes,\nHaris,0,1,,,1\nGhost,3,0,,,';
  const parsed = sheet.parseStatsSheet(csv);
  ok('parses header into columns', parsed.columns.g === 1 && parsed.columns.name === 0 && parsed.columns.motm === 4);
  const r1 = sheet.resolveImport(parsed, { players, games, targetGameId: 'g_2026-07-14' });
  ok('matches full and first names', r1.summary.matched === 2);
  ok('unmatched names are reported', r1.summary.unmatchedNames.length === 1 && r1.summary.unmatchedNames[0] === 'Ghost');
  ok('goals mapped to the target game', r1.byGame['g_2026-07-14'].stats.p1.g === 2);
  ok('rating captured', r1.byGame['g_2026-07-14'].stattoRatings.p1 === 4);
  ok('MOTM captured from truthy cell', r1.byGame['g_2026-07-14'].motm.includes('p1'));
  ok('own goal captured', r1.byGame['g_2026-07-14'].ownGoals.p2 === 1);
  ok('blank stat cells are omitted (not zeroed)', !('sv' in r1.byGame['g_2026-07-14'].stats.p1));

  // TSV, multi-game via Date column, header-alias flexibility
  const tsv = 'Date\tName\tG\tSv\n2026-07-14\tFaisal\t1\t3\n2026-07-07\tTom Exon\t2\t0';
  const p2 = sheet.parseStatsSheet(tsv);
  const r2 = sheet.resolveImport(p2, { players, games });
  ok('date column routes rows to different games', !!r2.byGame['g_2026-07-14'] && !!r2.byGame['g_2026-07-07']);
  ok('alias "Sv" maps to saves', r2.byGame['g_2026-07-14'].stats.p1.sv === 3);
  ok('date label match works alongside ISO', r2.summary.games.length === 2);

  // needTarget when no date column and no target
  const r3 = sheet.resolveImport(sheet.parseStatsSheet('Player,Goals\nFaisal,1'), { players, games });
  ok('flags needTarget when no date + no target game', r3.summary.needTarget && r3.summary.matched === 0);

  // date + url helpers
  ok('normDate handles UK dd/mm/yyyy', sheet.normDate('14/07/2026') === '2026-07-14');
  ok('normDate handles ISO', sheet.normDate('2026-7-7') === '2026-07-07');
  ok('toCsvUrl builds gviz csv from an edit link',
    sheet.toCsvUrl('https://docs.google.com/spreadsheets/d/ABC123/edit#gid=42') === 'https://docs.google.com/spreadsheets/d/ABC123/gviz/tq?tqx=out:csv&gid=42');
  ok('toCsvUrl passes through a published csv link',
    sheet.toCsvUrl('https://docs.google.com/spreadsheets/d/e/XYZ/pub?output=csv').includes('output=csv'));
  ok('toCsvUrl rejects non-sheets urls', sheet.toCsvUrl('https://example.com') === null);

  // player attribute ratings import
  const rp = sheet.parseRatingsSheet('Player,Fitness,Skill,Strength,Speed\nFaisal,14,15,12,13\nHaris,,18,,\nGhost,10,10,10,10');
  ok('ratings header parsed', rp.columns.fitness === 1 && rp.columns.speed === 4);
  const rr = sheet.resolveRatings(rp, { players });
  ok('ratings matched to players', rr.summary.players === 2);
  ok('full attrs captured', rr.byPlayer.p1.fitness === 14 && rr.byPlayer.p1.speed === 13);
  ok('blank rating cells omitted', rr.byPlayer.p2 && !('fitness' in rr.byPlayer.p2) && rr.byPlayer.p2.skill === 18);
  ok('unknown rated player reported', rr.summary.unmatchedNames.includes('Ghost'));
  ok('ratings clamp to 0–20', sheet.parseRatingsSheet('Player,Skill\nFaisal,99').rows[0].attrs.skill === 20);
  ok('alias Fit/Str/Spd/Skl map', (() => { const c = sheet.parseRatingsSheet('Player,Fit,Skl,Str,Spd\nX,1,2,3,4').columns; return c.fitness === 1 && c.skill === 2 && c.strength === 3 && c.speed === 4; })());
}

// --- buildStatsIndex: teammates / opponents / series + reuse -----------------
{
  const players = { a: { loyalty: 0 }, b: { loyalty: 0 }, c: { loyalty: 0 }, d: { loyalty: 0 } };
  const games = [
    { id: 'g1', status: 'completed', date: '2026-01-06', dateLabel: 'Wk1', completedAt: '2026-01-06T21:00:00Z',
      teams: { bibs: ['a', 'b'], nonbibs: ['c', 'd'] }, scores: { bibs: 3, nonbibs: 1 },
      result: { confirmed: ['a', 'b', 'c', 'd'], reserves: [] } },
    { id: 'g2', status: 'completed', date: '2026-01-13', dateLabel: 'Wk2', completedAt: '2026-01-13T21:00:00Z',
      teams: { bibs: ['a', 'c'], nonbibs: ['b', 'd'] }, scores: { bibs: 0, nonbibs: 2 },
      result: { confirmed: ['a', 'b', 'c', 'd'], reserves: [] } }
  ];
  const idx = logic.buildStatsIndex(games, players);
  const A = idx.players.a;

  // reuse: index output must equal computing the functions ad hoc
  assert.deepStrictEqual(A.analytics, logic.playerAnalytics('a', games)); ok('index analytics == playerAnalytics', true);
  assert.deepStrictEqual(A.performance, logic.playerPerformance('a', games)); ok('index performance == playerPerformance', true);
  assert.deepStrictEqual(A.attendance, logic.playerStats('a', games)); ok('index attendance == playerStats', true);

  // teammates: a played with b (won) once, with c (lost) once
  const tm = Object.fromEntries(A.teammates.map(t => [t.id, t]));
  ok('teammate count with b', tm.b.games === 1 && tm.b.wins === 1 && tm.b.winPct === 100);
  ok('teammate count with c', tm.c.games === 1 && tm.c.losses === 1 && tm.c.winPct === 0);
  ok('a and d never teammates', !tm.d);

  // opponents: a faced d twice (W then L), c once (W), b once (L)
  const op = Object.fromEntries(A.opponents.map(o => [o.id, o]));
  ok('faced d twice, 1 win', op.d.games === 2 && op.d.wins === 1 && op.d.winPct === 50);
  ok('faced c once (win)', op.c.games === 1 && op.c.winPct === 100);
  ok('opponents sorted by games desc', A.opponents[0].id === 'd');

  // series: chronological with running cumulative points / goal diff / rolling win%
  ok('series is chronological', A.series.length === 2 && A.series[0].dateLabel === 'Wk1');
  ok('cumulative points run', A.series[0].cumPts === 3 && A.series[1].cumPts === 3);
  ok('cumulative goal diff runs', A.series[0].cumGD === 2 && A.series[1].cumGD === 0);
  ok('rolling win% updates', A.series[0].rollWin === 100 && A.series[1].rollWin === 50);

  // a player with no games still gets an (empty) entry
  const withGhost = logic.buildStatsIndex(games, { ...players, z: { loyalty: 0 } });
  ok('rostered no-show has empty stats', withGhost.players.z.teammates.length === 0 && withGhost.players.z.series.length === 0);
}

// --- playerStats: withdrawnIds denormalization + legacy fallback -------------
{
  const denorm = { id: 'gx', status: 'completed', dateLabel: 'X', completedAt: '2026-01-01T00:00:00Z',
    result: { confirmed: ['a'], reserves: [] }, withdrawnIds: ['b'] }; // no signups
  const legacy = { id: 'gy', status: 'completed', dateLabel: 'Y', completedAt: '2026-01-02T00:00:00Z',
    result: { confirmed: ['a'], reserves: [] }, signups: [{ playerId: 'b', status: 'withdrawn' }] }; // no withdrawnIds
  ok('withdrawnIds → dropout counted (no signups)', logic.playerStats('b', [denorm]).dropouts === 1);
  ok('legacy signups → dropout still counted', logic.playerStats('b', [legacy]).dropouts === 1);
  ok('confirmed player has no dropout', logic.playerStats('a', [denorm, legacy]).dropouts === 0 && logic.playerStats('a', [denorm, legacy]).played === 2);
}

// --- lineupReserves: team-sheet-aware reserves (no duplicate names) ---------
{
  const players = {
    a: { id: 'a', name: 'Alice', loyalty: 10 },
    b: { id: 'b', name: 'Bob',   loyalty: 8  },
    c: { id: 'c', name: 'Cara',  loyalty: 6  },
    d: { id: 'd', name: 'Dan',   loyalty: 4  },
    e: { id: 'e', name: 'Eve',   loyalty: 2  },
    z: { id: 'z', name: 'Zoe',   loyalty: 99 } // never signed up — a late add-in
  };
  const signups = ['a','b','c','d','e'].map((id, i) => ({ playerId: id, status: 'in', joinedAt: `2026-01-01T10:0${i}:00Z` }));
  // Organiser finalises a 2-a-side: puts Eve (a low-loyalty waitlister) in, and
  // a squad add-in Zoe who never signed up; leaves Bob and Dan out.
  const teams = { bibs: ['a', 'e'], nonbibs: ['c', 'z'] };
  const reserves = logic.lineupReserves(signups, players, teams, 4);
  ok('reserves exclude everyone on the team sheet', !reserves.includes('Alice') && !reserves.includes('Eve') && !reserves.includes('Cara'));
  ok('promoted waitlister is off the reserves', !reserves.includes('Eve'));
  ok('benched sign-ups are the reserves, in loyalty order', reserves.join(',') === 'Bob,Dan');
  ok('late add-in (never signed up) never appears in reserves', !reserves.includes('Zoe'));
  // A player taken OUT of the squad rejoins the reserves.
  const teams2 = { bibs: ['a', 'b'], nonbibs: ['c', 'd'] }; // Eve left out entirely
  ok('player left off the sheet is a reserve', logic.lineupReserves(signups, players, teams2, 4).includes('Eve'));
  // Empty team sheet → everyone available is a reserve (in rank order).
  ok('no teams → all available are reserves', logic.lineupReserves(signups, players, {}, 4).join(',') === 'Alice,Bob,Cara,Dan,Eve');
}

// --- recommendedFormat: 5 / 7 / 8-a-side algorithm --------------------------
{
  // helper to build signups + players with a given format preference & loyalty
  const build = (specs) => {
    const su = []; const pb = {};
    let k = 0;
    for (const { n, pref, loyalty } of specs) {
      for (let i = 0; i < n; i++) {
        const id = `p${k++}`;
        su.push({ playerId: id, status: 'in' });
        pb[id] = { id, name: id, loyalty, formatPref: pref };
      }
    }
    return { su, pb };
  };

  // 16 in, evenly split preference, but 8-camp loyalty doesn't clear 1.25× → stay 7
  {
    const { su, pb } = build([{ n: 8, pref: 7, loyalty: 10 }, { n: 8, pref: 8, loyalty: 11 }]);
    const r = logic.recommendedFormat(su, pb);
    // pts7 = 80, pts8 = 88; 88 > 80*1.25=100? no → 7-a-side
    ok('16 in, weak 8 pref → 7-a-side', r.format === 7 && r.capacity === 14 && r.wantsEight === false);
    ok('16 in reports counts', r.count === 16 && r.pts7 === 80 && r.pts8 === 88);
  }

  // 16 in, overwhelming 8-camp loyalty → flip to 8
  {
    const { su, pb } = build([{ n: 6, pref: 7, loyalty: 5 }, { n: 10, pref: 8, loyalty: 10 }]);
    const r = logic.recommendedFormat(su, pb);
    // pts7 = 30, pts8 = 100; 100 > 30*1.25=37.5 → 8-a-side
    ok('16 in, strong 8 pref → 8-a-side', r.format === 8 && r.capacity === 16 && r.wantsEight === true);
  }

  // strong 8 preference but only 15 in → not enough for 8, stay 7
  {
    const { su, pb } = build([{ n: 3, pref: 7, loyalty: 5 }, { n: 12, pref: 8, loyalty: 10 }]);
    const r = logic.recommendedFormat(su, pb);
    ok('15 in, strong 8 pref → still 7 (too few for 8)', r.format === 7 && r.wantsEight === true && r.count === 15);
  }

  // default: 14 in, nobody expresses a preference → 7-a-side
  {
    const { su, pb } = build([{ n: 14, pref: 0, loyalty: 8 }]);
    const r = logic.recommendedFormat(su, pb);
    ok('14 in, no prefs → 7-a-side default', r.format === 7 && r.capacity === 14 && r.needsPitch === false);
  }

  // Short of players: 7-a-side until the squad deadline (Mon 10:00 for a Tue
  // 8pm game); only past it with fewer than 13 in does it drop to 5-a-side.
  {
    const kickoffAt = '2026-10-20T19:00:00.000Z';            // Tue 20 Oct, 8pm BST
    const before = { kickoffAt, now: new Date('2026-10-19T08:59:00Z') }; // Mon 09:59
    const after = { kickoffAt, now: new Date('2026-10-19T09:00:00Z') };  // Mon 10:00
    const twelve = build([{ n: 12, pref: 0, loyalty: 8 }]);
    const b12 = logic.recommendedFormat(twelve.su, twelve.pb, {}, before);
    ok('12 in before the deadline → still 7-a-side (14)', b12.format === 7 && b12.capacity === 14 && !b12.needsPitch);
    ok('…flagged at risk, needing 13', b12.atRisk === true && b12.minFor7 === 13);
    const a12 = logic.recommendedFormat(twelve.su, twelve.pb, {}, after);
    ok('12 in once the deadline passes → 5-a-side (top 10), needs a pitch', a12.format === 5 && a12.capacity === 10 && a12.needsPitch && !a12.atRisk);
    const thirteen = build([{ n: 13, pref: 0, loyalty: 8 }]);
    const a13 = logic.recommendedFormat(thirteen.su, thirteen.pb, {}, after);
    ok('13 in past the deadline → stays 7-a-side', a13.format === 7 && a13.capacity === 14 && !a13.atRisk);
    ok('13 in before the deadline → not at risk', !logic.recommendedFormat(thirteen.su, thirteen.pb, {}, before).atRisk);
    const eight = build([{ n: 8, pref: 0, loyalty: 8 }]);
    ok('8 in before the deadline → 7-a-side for now', logic.recommendedFormat(eight.su, eight.pb, {}, before).capacity === 14);
    ok('8 in after → 5-a-side', logic.recommendedFormat(eight.su, eight.pb, {}, after).capacity === 10);
    ok('no kickoff known → treated as before the deadline', logic.recommendedFormat(twelve.su, twelve.pb).capacity === 14);
    ok('the threshold is configurable', logic.recommendedFormat(twelve.su, twelve.pb, { fiveASideBelow: 12 }, after).capacity === 14);
    ok('the deadline follows the squad-set time', logic.recommendedFormat(twelve.su, twelve.pb, { squadLockTime: '17:00' }, after).capacity === 14);
  }

  // withdrawn / out sign-ups don't count toward turnout or preference
  {
    const { su, pb } = build([{ n: 14, pref: 0, loyalty: 8 }]);
    su.push({ playerId: 'gone', status: 'withdrawn' }, { playerId: 'nope', status: 'out' });
    pb.gone = { id: 'gone', loyalty: 99, formatPref: 8 };
    pb.nope = { id: 'nope', loyalty: 99, formatPref: 8 };
    const r = logic.recommendedFormat(su, pb);
    ok('withdrawn/out excluded from turnout', r.count === 14 && r.pts8 === 0);
  }

  // per-signup formatPref overrides the player's standing preference
  {
    const su = [{ playerId: 'x', status: 'in', formatPref: 8 }];
    const pb = { x: { id: 'x', loyalty: 20, formatPref: 7 } };
    const r = logic.recommendedFormat(su, pb);
    ok('signup formatPref overrides player pref', r.pts8 === 20 && r.pts7 === 0);
  }

  // bias is configurable
  {
    const { su, pb } = build([{ n: 8, pref: 7, loyalty: 10 }, { n: 8, pref: 8, loyalty: 11 }]);
    const r = logic.recommendedFormat(su, pb, { eightASideBias: 1.0 });
    // now 88 > 80*1.0=80 → flips to 8
    ok('lower bias flips to 8 sooner', r.format === 8 && r.eightBias === 1);
  }
}

// --- effectiveCapacity: follows the vote until locked -----------------------
{
  const mk = (n) => Array.from({ length: n }, (_, i) => ({ playerId: `p${i}`, status: 'in' }));
  const pb = {}; for (let i = 0; i < 20; i++) pb[`p${i}`] = { id: `p${i}`, loyalty: 5 };
  const cfg = { capacity: 14 };
  // Auto (not locked): capacity tracks turnout via recommendedFormat.
  ok('auto: 16 in → 14 (default 7-a-side, no strong 8 vote)', logic.effectiveCapacity({ capacity: 99 }, mk(16), pb, cfg) === 14);
  ok('auto: 16 with an 8-a-side vote → 16', logic.effectiveCapacity(
    { capacity: 14 },
    mk(16).map(s => ({ ...s, formatPref: 8 })),
    pb,
    cfg
  ) === 16);
  const tue = { capacity: 99, kickoffAt: '2026-10-20T19:00:00.000Z' };
  ok('auto: 12 in before the deadline → 14', logic.effectiveCapacity(tue, mk(12), pb, cfg, new Date('2026-10-18T12:00:00Z')) === 14);
  ok('auto: 12 in after the deadline → 10 (top-10 five-a-side)', logic.effectiveCapacity(tue, mk(12), pb, cfg, new Date('2026-10-19T10:00:00Z')) === 10);
  ok('auto: 14 in → 14', logic.effectiveCapacity({ capacity: 99 }, mk(14), pb, cfg) === 14);
  // Locked: the stored capacity wins regardless of turnout.
  ok('locked: stored capacity wins', logic.effectiveCapacity({ capacity: 16, capacityLocked: true }, mk(12), pb, cfg) === 16);
  // No game → config default.
  ok('no game → config default', logic.effectiveCapacity(null, [], {}, cfg) === 14);
}

// --- player merge / deletion preserve full historic record ------------------
{
  const original = {
    teams: { bibs: ['keep', 'drop'], nonbibs: ['drop', 'other'] },
    result: { confirmed: ['drop'], reserves: ['keep', 'drop'] },
    stats: { keep: { g: 1, a: 1 }, drop: { g: 2, sv: 1 } },
    goals: { keep: 1, drop: 2 },
    selfRatings: { keep: 3, drop: 4 },
    stattoRatings: { keep: 4, drop: 2 },
    ownGoals: { keep: 1, drop: 2 },
    motm: ['drop', 'other'],
    withdrawnIds: ['drop'],
    withdrawnPenalties: { drop: 3 },
    signups: [
      { playerId: 'keep', status: 'out', joinedAt: '2026-01-01T09:00:00Z' },
      { playerId: 'drop', status: 'in', joinedAt: '2026-01-01T10:00:00Z', paid: true, paidAt: '2026-01-01T11:00:00Z' }
    ]
  };
  const merged = structuredClone(original);
  __testGameRefs.repointPlayer(merged, 'drop', 'keep');
  ok('merge de-duplicates team and result references across sides',
    merged.teams.bibs.join(',') === 'keep' && merged.teams.nonbibs.join(',') === 'other'
    && merged.result.confirmed.join(',') === 'keep' && merged.result.reserves.length === 0);
  ok('merge combines stats, goals, own goals and withdrawal penalties',
    merged.stats.keep.g === 3 && merged.stats.keep.a === 1 && merged.stats.keep.sv === 1
    && merged.goals.keep === 3 && merged.ownGoals.keep === 3 && merged.withdrawnPenalties.keep === 3);
  ok('merge retains existing ratings and migrates awards and withdrawals',
    merged.selfRatings.keep === 3 && merged.stattoRatings.keep === 4
    && merged.motm.join(',') === 'keep,other' && merged.withdrawnIds.join(',') === 'keep');
  ok('merge retains one paid active sign-up with the earliest response time',
    merged.signups.length === 1 && merged.signups[0].playerId === 'keep' && merged.signups[0].status === 'in'
    && merged.signups[0].joinedAt === '2026-01-01T09:00:00Z' && merged.signups[0].paid === true);

  const removed = structuredClone(original);
  __testGameRefs.stripPlayer(removed, 'drop');
  ok('delete removes all player-keyed historical data',
    !removed.teams.bibs.includes('drop') && !removed.teams.nonbibs.includes('drop')
    && !removed.result.confirmed.includes('drop') && !removed.result.reserves.includes('drop')
    && !removed.stats.drop && !removed.goals.drop && !removed.selfRatings.drop && !removed.stattoRatings.drop
    && !removed.ownGoals.drop && !removed.motm.includes('drop') && !removed.withdrawnIds.includes('drop')
    && !removed.withdrawnPenalties.drop && !removed.signups.some(s => s.playerId === 'drop'));
}

// --- transient guest players stay on the match record, not the roster --------
{
  const guests = __testGameRefs.guestPlayersForGame({ guests: { guest_abc: 'Sam Guest' } });
  ok('guest match records hydrate a display-only player',
    guests.guest_abc && guests.guest_abc.name === 'Sam Guest' && guests.guest_abc.guest === true);
  ok('guest match records have no loyalty or account history',
    guests.guest_abc.loyalty === 0 && guests.guest_abc.gamesPlayed === 0 && guests.guest_abc.dropouts === 0);
}

// --- proof of payment --------------------------------------------------------
{
  const jpeg = 'data:image/jpeg;base64,' + 'A'.repeat(1000) + '==';
  const now = new Date('2026-09-29T17:30:00Z');

  // Sizing: shrink the long edge, keep the ratio, never enlarge.
  const phone = logic.proofDimensions(1179, 2556); // iPhone screenshot
  ok('tall screenshot shrinks to the max long edge', phone.height === logic.PROOF_MAX_EDGE);
  ok('aspect ratio is kept', Math.abs(phone.width / phone.height - 1179 / 2556) < 0.01);
  const wide = logic.proofDimensions(4032, 3024, 1000); // camera photo, landscape
  ok('wide photo shrinks by its width', wide.width === 1000 && wide.height === 750);
  const small = logic.proofDimensions(600, 400);
  ok('small image is never enlarged', small.width === 600 && small.height === 400);
  ok('broken dimensions still give a drawable size', logic.proofDimensions(0, NaN).width === 1);

  // Only sane raster data URLs are accepted or shown.
  ok('jpeg data URL accepted', logic.isProofDataUrl(jpeg));
  ok('png data URL accepted', logic.isProofDataUrl('data:image/png;base64,iVBORw0KGgo='));
  ok('svg refused (can carry script)', !logic.isProofDataUrl('data:image/svg+xml;base64,PHN2Zz4='));
  ok('remote URL refused', !logic.isProofDataUrl('https://example.com/x.jpg'));
  ok('attribute breakout refused', !logic.isProofDataUrl('data:image/jpeg;base64,AAA" onerror="alert(1)'));
  ok('empty canvas output refused', !logic.isProofDataUrl('data:,'));
  ok('oversized image refused',
    !logic.isProofDataUrl('data:image/jpeg;base64,' + 'A'.repeat(logic.PROOF_MAX_CHARS)));
  ok('non-strings refused', !logic.isProofDataUrl(null) && !logic.isProofDataUrl({}));

  // The stored record: exactly the fields the Firestore rule allows.
  const rec = logic.buildProofRecord({ image: jpeg, uid: 'uid-1', width: 740.4, height: 1600 }, now);
  ok('record keeps the image', rec.image === jpeg);
  ok('record notes the type', rec.type === 'image/jpeg');
  ok('record stamps the upload time', rec.uploadedAt === now.toISOString());
  ok('record carries the uploader uid (checked by the rules)', rec.uid === 'uid-1');
  ok('record rounds dimensions', rec.width === 740 && rec.height === 1600);
  ok('record has only the fields the rules allow',
    Object.keys(rec).sort().join() === ['height', 'image', 'type', 'uid', 'uploadedAt', 'width'].join());
  let threw = false;
  try { logic.buildProofRecord({ image: 'https://example.com/x.jpg' }); } catch { threw = true; }
  ok('building a record from a bad image throws', threw);

  // Uploading ticks the player off.
  const patch = logic.proofSignupPatch(now);
  ok('upload marks the player paid', patch.paid === true);
  ok('upload records when', patch.paidAt === now.toISOString() && patch.proofAt === now.toISOString());

  // Receipts are kept for a month, then deleted by the notifier.
  const day = 86400000;
  const up = { uploadedAt: now.toISOString() };
  ok('retention is a month', logic.PROOF_RETENTION_DAYS === 30);
  ok('fresh receipt is kept', !logic.proofExpired(up, now));
  ok('receipt kept at 29 days', !logic.proofExpired(up, new Date(now.getTime() + 29 * day)));
  ok('receipt kept a minute before 30 days', !logic.proofExpired(up, new Date(now.getTime() + 30 * day - 60000)));
  ok('receipt deleted at 30 days', logic.proofExpired(up, new Date(now.getTime() + 30 * day)));
  ok('receipt deleted at 90 days', logic.proofExpired(up, new Date(now.getTime() + 90 * day)));
  ok('retention period is adjustable', logic.proofExpired(up, new Date(now.getTime() + 8 * day), 7));
  ok('undated receipt is deleted', logic.proofExpired({}, now) && logic.proofExpired({ uploadedAt: 'garbage' }, now));
  ok('missing record counts as expired', logic.proofExpired(null, now));
}

// --- the weekly timeline: squad set Monday 10am, poll notice on time ---------
{
  const cfg = logic.withDefaults({ timeZone: 'Europe/London' });
  // Tue 13 Oct 2026, 8pm BST kickoff → squad set Mon 12 Oct 10:00 BST (09:00Z).
  const game = { id: 'g1', status: 'open', dateLabel: 'Tuesday 13 Oct', venue: 'Pitch 10', kickoffAt: '2026-10-13T19:00:00.000Z', createdAt: '2026-10-09T09:00:00.000Z' };
  const at = s => new Date(s);
  ok('squad-set notices not due on Sunday', !logic.squadSetDue(game, at('2026-10-11T12:00:00Z'), cfg));
  ok('…nor at 9:59 on Monday', !logic.squadSetDue(game, at('2026-10-12T08:59:00Z'), cfg));
  ok('…due from 10:00 on Monday', logic.squadSetDue(game, at('2026-10-12T09:00:00Z'), cfg));
  ok('…still due later that morning (a slow notifier)', logic.squadSetDue(game, at('2026-10-12T11:30:00Z'), cfg));
  ok('…dropped if the notifier was down over 12h (stale news)', !logic.squadSetDue(game, at('2026-10-12T21:30:00Z'), cfg));
  ok('…never after kickoff', !logic.squadSetDue({ ...game, kickoffAt: '2026-10-12T10:00:00.000Z' }, at('2026-10-12T10:30:00Z'), cfg));
  ok('…still sent when the organiser has locked it early', logic.squadSetDue({ ...game, status: 'locked' }, at('2026-10-12T09:05:00Z'), cfg));
  ok('…not for a cancelled game', !logic.squadSetDue({ ...game, status: 'cancelled' }, at('2026-10-12T09:05:00Z'), cfg));
  ok('…not for a poll opened after the deadline', !logic.squadSetDue({ ...game, createdAt: '2026-10-12T10:00:00.000Z' }, at('2026-10-12T10:05:00Z'), cfg));
  ok('…follows a changed squad-set time', !logic.squadSetDue(game, at('2026-10-12T09:05:00Z'), { ...cfg, squadLockTime: '17:00' }) && logic.squadSetDue(game, at('2026-10-12T16:00:00Z'), { ...cfg, squadLockTime: '17:00' }));

  const ranked = [
    { playerId: 'a', status: 'confirmed' }, { playerId: 'b', status: 'confirmed' },
    { playerId: 'c', status: 'waitlist' }, { playerId: 'd', status: 'waitlist' }
  ];
  const msgs = logic.squadSetMessages(ranked, game, cfg);
  ok('everyone in the squad and on the bench gets one', msgs.map(m => m.playerId).join() === 'a,b,c,d');
  ok('squad players hear they\'re in', /You're in/.test(msgs[0].title) && /Tuesday 13 Oct/.test(msgs[0].title));
  ok('the message gives the kickoff in club time', /Tuesday.*20:00/.test(msgs[0].body) && /Pitch 10/.test(msgs[0].body));
  ok('reserves hear their place in the queue', msgs[2].title.startsWith("You're reserve #1") && msgs[3].title.startsWith("You're reserve #2"));
  ok('reserves are told they move up automatically', /move up automatically/.test(msgs[3].body));
  ok('withdrawn or out players get nothing', logic.squadSetMessages([{ playerId: 'x', status: 'withdrawn' }], game, cfg).length === 0);

  // The "poll's open" message for a scheduled opening goes out on time.
  const now = new Date('2026-10-09T09:00:00Z');
  const routine = logic.buildAnnouncement('poll-open', { game, recipients: [], config: cfg, sendNow: true }, now);
  ok('scheduled poll opening: notice due immediately', routine.sendAfter === now.toISOString() && logic.announcementReady(routine, now));
  const manual = logic.buildAnnouncement('poll-open', { game, recipients: [], config: cfg }, now);
  ok('hand-opened poll: still held for the review window', !logic.announcementReady(manual, now) && new Date(manual.sendAfter) - now === 60 * 60000);
}

// --- player-entered goals & assists -------------------------------------------
{
  const base = { id: 'g1', status: 'completed', teams: { bibs: ['a', 'b', 'c'], nonbibs: ['x', 'y', 'z'] } };
  const self = (id, g, a = 0) => ({ [id]: { g, a, at: 'now' } });

  // Whose numbers count
  ok('nothing logged → no line', logic.playerLine(base, 'a').source === null);
  ok('player\'s own entry counts', logic.playerLine({ ...base, selfStats: self('a', 2, 1) }, 'a').g === 2);
  ok('…and its assists', logic.playerLine({ ...base, selfStats: self('a', 2, 1) }, 'a').a === 1);
  ok('the Statto\'s line beats the player\'s', logic.playerLine({ ...base, selfStats: self('a', 5), stats: { a: { g: 1, a: 0 } } }, 'a').g === 1);
  ok('…and so does the quick scorer entry', logic.playerLine({ ...base, selfStats: self('a', 5), goals: { a: 2 } }, 'a').g === 2);
  ok('entries are clamped to 0–20 whole numbers', logic.cleanSelfStat(-3) === 0 && logic.cleanSelfStat(99) === 20 && logic.cleanSelfStat(2.7) === 2 && logic.cleanSelfStat('x') === 0);

  // The score follows the players' goals
  const g2 = { ...base, selfStats: { ...self('a', 2), ...self('b', 1), ...self('x', 1) } };
  ok('players\' goals add up per side', JSON.stringify(logic.playersScore(g2)) === JSON.stringify({ bibs: 3, nonbibs: 1, goals: 4 }));
  ok('own goals count for the other side', logic.playersScore({ ...g2, ownGoals: { y: 1 } }).bibs === 4);
  const p2 = logic.autoScorePatch(g2);
  ok('no score yet → filled in from the players', p2.scores.bibs === 3 && p2.scores.nonbibs === 1 && p2.scoresAuto === true);
  ok('already right → nothing to write', logic.autoScorePatch({ ...g2, ...p2 }) === null);
  ok('nobody has logged anything → no score (not 0–0)', logic.autoScorePatch(base) === null);
  ok('all goals taken back → auto score cleared', JSON.stringify(logic.autoScorePatch({ ...base, scores: { bibs: 1, nonbibs: 0 }, scoresAuto: true })) === JSON.stringify({ scores: null, scoresAuto: false }));

  // The organiser's score wins
  const manual = { ...g2, scores: { bibs: 5, nonbibs: 1 } };
  ok('a score without the auto flag is the organiser\'s (incl. every existing one)', logic.scoreIsManual(manual));
  ok('player entries never change the organiser\'s score', logic.autoScorePatch(manual) === null);
  const diff = logic.scoreDiscrepancy(manual);
  ok('a mismatch is flagged for the organiser', diff && diff.players.bibs === 3 && diff.recorded.bibs === 5);
  ok('no flag when they agree', logic.scoreDiscrepancy({ ...g2, scores: { bibs: 3, nonbibs: 1 } }) === null);
  ok('no flag when nobody\'s logged goals', logic.scoreDiscrepancy({ ...base, scores: { bibs: 5, nonbibs: 1 } }) === null);
  const use = logic.useAutoScorePatch(manual);
  ok('"use players\' total" switches to it', use.scores.bibs === 3 && use.scoresAuto === true);
  ok('"use players\' total" never wipes a score when nothing\'s logged', JSON.stringify(logic.useAutoScorePatch({ ...base, scores: { bibs: 5, nonbibs: 1 } })) === '{}');

  // Statto/organiser saves
  const auto = { ...g2, ...p2 };
  ok('re-saving the auto score as shown keeps it automatic', !logic.isScoreOverride(auto, { bibs: 3, nonbibs: 1 }));
  ok('typing a different score overrides it', logic.isScoreOverride(auto, { bibs: 4, nonbibs: 1 }));
  const ov = logic.statsEditPatch(auto, { scores: { bibs: 4, nonbibs: 1 } });
  ok('…and is saved as the organiser\'s', ov.scores.bibs === 4 && ov.scoresAuto === false);
  const st = logic.statsEditPatch(auto, { scores: { bibs: 3, nonbibs: 1 }, stats: { c: { g: 2 } }, goals: { c: 2 } });
  ok('Statto adds goals to an auto game → score recalculated', st.scores.bibs === 5 && st.scoresAuto === true && st.stats.c.g === 2);
  ok('a save without a score leaves an organiser score alone', !('scores' in logic.statsEditPatch(manual, { stats: { c: { g: 2 } } })));

  // Which games a player can log, and their stats
  const older = { ...base, id: 'g0', date: '2026-09-01', teams: { bibs: ['a'], nonbibs: ['x'] } };
  const newer = { ...base, id: 'g2', date: '2026-09-22' };
  const open = { ...base, id: 'g3', status: 'open' };
  const notIn = { ...base, id: 'g4', teams: { bibs: ['q'], nonbibs: ['r'] } };
  ok('only completed games they played, newest first', logic.selfStatGames([older, open, notIn, newer], 'a').map(g => g.id).join() === 'g2,g0');
  const perf = logic.playerPerformance('a', [{ ...g2, ...p2 }, { ...base, id: 'g9', stats: { a: { g: 1, a: 2 } }, selfStats: self('a', 9, 9) }]);
  ok('own entries count toward a player\'s totals', perf.g === 3 && perf.a === 2);

  // Scorer lines (This week's last result, the match record, the Statto's list)
  const sc = logic.gameScorers({ ...base, selfStats: { ...self('a', 1), ...self('x', 3), ...self('b', 0) }, goals: { c: 2 } });
  ok('scorer list includes players\' own entries', sc.some(([id, n]) => id === 'x' && n === 3) && sc.some(([id, n]) => id === 'a' && n === 1));
  ok('…and official goals', sc.some(([id, n]) => id === 'c' && n === 2));
  ok('…most goals first, no zero-goal entries', sc.map(([id]) => id).join() === 'x,c,a');
  ok('…official numbers win over an own entry', logic.gameScorers({ ...base, selfStats: self('a', 4), stats: { a: { g: 1 } } })[0][1] === 1);
  ok('…empty for a game with no goals', logic.gameScorers(base).length === 0 && logic.gameScorers(null).length === 0);
}

console.log('\nWhich notifications go out, and how');
{
  const both = logic.notifyChannelsFor({}, 'poll-open');
  ok('nothing set → email and push both on', both.email && both.push);
  ok('no config at all → both on', logic.notifyChannelsFor(null, 'lineup').email && logic.notifyChannelsFor(undefined, 'lineup').push);
  const cfg = { notifyChannels: { lineup: { email: false, push: true }, bumped: { email: false, push: false }, promoted: { push: false } } };
  ok('email switched off for one kind', !logic.notifyChannelsFor(cfg, 'lineup').email && logic.notifyChannelsFor(cfg, 'lineup').push);
  ok('both switched off', !logic.notifyChannelsFor(cfg, 'bumped').email && !logic.notifyChannelsFor(cfg, 'bumped').push);
  ok('only push set → email still on', logic.notifyChannelsFor(cfg, 'promoted').email && !logic.notifyChannelsFor(cfg, 'promoted').push);
  ok('other kinds unaffected', logic.notifyChannelsFor(cfg, 'squad-set').email && logic.notifyChannelsFor(cfg, 'squad-set').push);
  ok('an untagged send goes both ways', logic.notifyChannelsFor(cfg, undefined).email && logic.notifyChannelsFor(cfg, undefined).push);
  ok('the default config switches nothing off', logic.NOTIFY_KINDS.every(k => { const c = logic.notifyChannelsFor(logic.withDefaults({}), k.key); return c.email && c.push; }));
  const kinds = logic.NOTIFY_KINDS.map(k => k.key);
  ok('every announcement kind has a setting', ['poll-open', 'reschedule', 'cancellation', 'lineup'].every(k => kinds.includes(k)));
  ok('…as do the notifier\'s own messages', ['squad-set', 'promoted', 'bumped', 'squad-locked'].every(k => kinds.includes(k)));
}

console.log('\nGame dates (History / match records)');
{
  const cfg = { timeZone: 'Europe/London' };
  ok('from kick-off, with the year', logic.gameDateLabel({ dateLabel: 'Tuesday game', kickoffAt: '2026-10-06T18:00:00.000Z' }, cfg) === 'Tue 6 Oct 2026');
  ok('September is always "Sep"', logic.gameDateLabel({ kickoffAt: '2026-09-15T18:00:00.000Z' }, cfg) === 'Tue 15 Sep 2026');
  ok('club time zone decides the day (late kick-off)', logic.gameDateLabel({ kickoffAt: '2026-06-30T23:30:00.000Z' }, cfg) === 'Wed 1 Jul 2026');
  ok('imported games use their calendar date', logic.gameDateLabel({ date: '2026-02-02', dateLabel: 'Mon 2 Feb' }, cfg) === 'Mon 2 Feb 2026');
  ok('no date → the stored label', logic.gameDateLabel({ dateLabel: 'Cup final' }, cfg) === 'Cup final');
  ok('nothing → empty', logic.gameDateLabel(null, cfg) === '' && logic.gameDateLabel({}, cfg) === '');
  ok('bad kick-off falls through to the label', logic.gameDateLabel({ kickoffAt: 'nope', dateLabel: 'x' }, cfg) === 'x');
  ok('next game label has no year', /^Tue \d{1,2} [A-Z][a-z]{2}$/.test(logic.nextGameLabel({ ...cfg, gameDay: 'Tuesday', kickoff: '20:00' })));
}

console.log('\nPast weeks\' payments');
{
  const now = new Date('2026-10-20T12:00:00Z');
  const ago = d => new Date(now.getTime() - d * 86400000).toISOString();
  const games = [
    { id: 'a', status: 'completed', kickoffAt: ago(1) },
    { id: 'b', status: 'completed', kickoffAt: ago(8) },
    { id: 'c', status: 'completed', kickoffAt: ago(27) },
    { id: 'd', status: 'completed', kickoffAt: ago(29) },
    { id: 'e', status: 'cancelled', kickoffAt: ago(15) },
    { id: 'f', status: 'completed', date: ago(20).slice(0, 10) },
    { id: 'g', status: 'open', kickoffAt: ago(-1) }
  ];
  ok('last 4 weeks of played games, newest first', logic.pastPaymentGames(games, now).map(g => g.id).join() === 'a,b,f,c');
  ok('current game left out', !logic.pastPaymentGames(games, now, { excludeId: 'a' }).some(g => g.id === 'a'));
  ok('nothing → empty', logic.pastPaymentGames(null, now).length === 0);
  const players = { p1: { name: 'Al' }, p2: { name: 'Bo' }, p3: { name: 'Cy' }, p4: { name: 'Di' } };
  const signups = [
    { playerId: 'p1', status: 'in', paid: true, proofAt: ago(1) },
    { playerId: 'p2', status: 'in' },
    { playerId: 'p3', status: 'in' },               // reserve, not on the sheet
    { playerId: 'p4', status: 'withdrawn', paid: true }
  ];
  const r = logic.pastPaymentRoster({ teams: { bibs: ['p1'], nonbibs: ['p2', 'x9'] }, guests: { x9: 'Guest Gus' } }, signups, players);
  ok('team sheet (with guests), unpaid first', r.map(x => x.name).join() === 'Bo,Guest Gus,Al');
  ok('paid tick and receipt carried', r.find(x => x.playerId === 'p1').paid && r.find(x => x.playerId === 'p1').proofAt);
  ok('withdrawn players not listed', !r.some(x => x.playerId === 'p4'));
  const noSheet = logic.pastPaymentRoster({}, signups, players);
  ok('no team sheet → everyone signed up', noSheet.map(x => x.playerId).sort().join() === 'p1,p2,p3');
  ok('someone off the sheet who paid is still listed', logic.pastPaymentRoster({ teams: { bibs: ['p2'], nonbibs: [] } }, signups, players).some(x => x.playerId === 'p1'));
}

console.log('\n"We\'re short" call-out');
{
  const now = new Date('2026-10-26T12:00:00Z');
  const players = Object.fromEntries(['a', 'b', 'c', 'd', 'e', 'f'].map(id => [id, { id, name: id.toUpperCase(), email: `${id}@x`, loyalty: 1 }]));
  players.g = { id: 'g', name: 'Guest', guest: true };
  const signups = [{ playerId: 'a', status: 'in' }, { playerId: 'b', status: 'in' }, { playerId: 'c', status: 'out' }, { playerId: 'd', status: 'withdrawn' }];
  const game = { id: 'gm', status: 'open', dateLabel: 'Tue 27 Oct', kickoffAt: '2026-10-27T20:00:00Z', capacity: 14, capacityLocked: true };
  const ann = logic.shortCallout({ game, signups, players, config: {}, note: '  Need 2 more!  ' }, now);
  ok('goes only to those who haven\'t answered', ann.recipients.map(r => r.id).sort().join() === 'e,f');
  ok('kind short, sends on the next run', ann.kind === 'short' && ann.sendAfter === now.toISOString() && ann.status === 'pending');
  ok('counts who\'s in and how many more are needed', ann.count === 2 && ann.needed === 12);
  ok('note trimmed', ann.note === 'Need 2 more!');
  const c = logic.announcementContent(ann, 'TNTF');
  ok('subject says we\'re short', /we're short for Tue 27 Oct/.test(c.subject));
  ok('body: count, need, note, call to action', /only 2 in so far, and we need 12 more/.test(c.paragraphs[0]) && c.paragraphs[1] === 'Need 2 more!' && /Get your name in/.test(c.paragraphs[2]));
  ok('heading names the number', c.heading === 'We need 12 more');
  ok('valid while open', logic.announcementValid(ann, game, 'gm'));
  ok('dropped once registration closes', !logic.announcementValid(ann, { ...game, status: 'locked' }, 'gm'));
  ok('has its own notification setting', logic.NOTIFY_KINDS.some(k => k.key === 'short') && logic.notifyChannelsFor({}, 'short').email);
}

console.log('\nDream team & chemistry');
{
  // 12 players over 40 made-up games. 'a' is a star (her side scores 3 more);
  // 'b' and 'c' click (+2 when together); everyone else is average.
  const ids = 'abcdefghijkl'.split('');
  let seed = 7; const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const games = [];
  for (let g = 0; g < 40; g++) {
    const sh = [...ids].sort(() => rnd() - 0.5), A = sh.slice(0, 6), B = sh.slice(6);
    const val = T => (T.includes('a') ? 3 : 0) + (T.includes('b') && T.includes('c') ? 2 : 0);
    const gd = val(A) - val(B);
    games.push({ status: 'completed', teams: { bibs: A, nonbibs: B }, scores: { bibs: 3 + Math.max(0, gd), nonbibs: 3 + Math.max(0, -gd) } });
  }
  games.push({ status: 'open', teams: { bibs: ['a'], nonbibs: ['b'] }, scores: { bibs: 9, nonbibs: 0 } }); // not played: ignored
  const m = logic.chemistryModel(games);
  ok('uses played games only', m.games === 40);
  ok('the star has the biggest impact', ids.every(id => id === 'a' || m.impact.a > m.impact[id]));
  ok('a pair whose side did better than expected has positive chemistry', m.chem('b', 'c') > 0);
  // Two average players who lose every game they're paired: negative chemistry.
  const flop = [...games, ...Array.from({ length: 6 }, () => ({ status: 'completed', teams: { bibs: ['k', 'l', 'd'], nonbibs: ['e', 'f', 'g'] }, scores: { bibs: 0, nonbibs: 4 } }))];
  ok('…and a pair that keeps losing together, negative', logic.chemistryModel(flop).chem('k', 'l') < 0);
  const best = logic.bestSquad(m, ids, 4);
  ok('dream four includes the star and the pair', ['a', 'b', 'c'].every(id => best.squad.includes(id)));
  // exhaustive check: no other four rates higher
  let brute = -Infinity;
  const combos = (arr, k, start = 0, cur = []) => { if (cur.length === k) { brute = Math.max(brute, logic.squadRating(m, cur)); return; } for (let i = start; i < arr.length; i++) combos(arr, k, i + 1, [...cur, arr[i]]); };
  combos(ids, 4);
  ok('best squad is the true optimum', Math.abs(brute - best.rating) < 1e-9);
  const squads = logic.chemistrySquads(m, ids, 5);
  ok('every player gets exactly one squad', squads.flatMap(s => s.squad).sort().join() === [...ids].sort().join());
  ok('…dream team first, of the full size', squads[0].squad.length === 5 && squads[0].rating >= squads[1].rating);
  ok('…a leftover of under 3 joins the last squad', squads.every(s => s.squad.length >= 3));
  const links = logic.chemistryLinks(m, ids, { top: 3 });
  ok('links: everyone with a positive partnership is joined', ids.every(id => links.some(l => l.a === id || l.b === id) || !Object.values(m.pairs).some(p => (p.a === id || p.b === id) && p.chem > 0 && p.games >= logic.CHEM_MIN_TOGETHER)));
  const bp = logic.bestPartners(m, 'b', ids);
  ok('best partners: positive, strongest first, enough games together', bp.length && bp.every((p, i) => p.chem > 0 && p.games >= logic.CHEM_MIN_TOGETHER && (!i || bp[i - 1].chem >= p.chem)));
  ok('no games → empty model', logic.chemistryModel([]).ids.length === 0 && logic.bestSquad(logic.chemistryModel([]), [], 7).squad.length === 0);
}

console.log('\nFair teams');
{
  const ids = 'abcdefghijkl'.split('');
  let seed = 11; const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const games = [];
  for (let g = 0; g < 30; g++) {
    const sh = ids.map(x => [rnd(), x]).sort((p, q) => p[0] - q[0]).map(p => p[1]), A = sh.slice(0, 6), B = sh.slice(6);
    const val = T => (T.includes('a') ? 3 : 0) + (T.includes('b') ? 2 : 0);
    const gd = val(A) - val(B);
    games.push({ status: 'completed', teams: { bibs: A, nonbibs: B }, scores: { bibs: 3 + Math.max(0, gd), nonbibs: 3 + Math.max(0, -gd) } });
  }
  const m = logic.chemistryModel(games);
  const players = Object.fromEntries([...ids, 'new'].map(id => [id, { id, name: id, attrs: id === 'new' ? { fitness: 20, skill: 20, strength: 20, speed: 20 } : {} }]));
  players.k.attrs = { fitness: 4, skill: 4, strength: 4, speed: 4 };
  const st = logic.playerStrengths(m, players, [...ids, 'new']);
  ok('regulars lean on results: the star is strongest of the regulars', ids.every(id => id === 'a' || st.a.strength > st[id].strength));
  ok('a new player leans on their ratings', st.new.games === 0 && st.new.weight === 0 && st.new.strength > 0);
  ok('more games → more weight on results', st.a.weight > 0.7 && st.a.weight < 1);
  const all = logic.fairTeams(ids, st, m);
  const t = all[0];
  ok('fair teams: everyone placed once, 6 a side', t.bibs.length === 6 && t.nonbibs.length === 6 && [...t.bibs, ...t.nonbibs].sort().join() === ids.join());
  ok('…the two strongest are split up', t.bibs.includes('a') !== t.bibs.includes('b'));
  ok('…gap is tiny', t.gap < 0.3);
  ok('…alternatives are all nearly as fair', all.length > 1 && all.every(x => x.gap <= t.gap + 0.15 + 1e-9));
  const odd = logic.fairTeams([...ids, 'new'], st, m)[0];
  ok('odd numbers: sides one apart', Math.abs(odd.bibs.length - odd.nonbibs.length) === 1);
  ok('handles tiny groups', logic.fairTeams(['a'], st, m)[0].bibs.length === 1);
}

console.log('\nFair teams: goals per game');
{
  const g = (bibs, nonbibs, goals) => ({ status: 'completed', teams: { bibs, nonbibs }, scores: { bibs: 2, nonbibs: 2 }, goals });
  const games = [g(['a', 'b'], ['c', 'd'], { a: 2 }), g(['a', 'c'], ['b', 'd'], { a: 1, c: 1 }), g(['a', 'd'], ['b', 'c'], {}), g(['a', 'b'], ['c', 'd'], { a: 3 })];
  const r = logic.goalRates(games);
  ok('only games with goals logged count', r.a.logged === 3 && r.a.goals === 6 && r.a.perGame === 2);
  ok('…and a blank game doesn\'t count against anyone', r.d.logged === 3 && r.d.goals === 0);
  const players = { a: { id: 'a', name: 'A' }, b: { id: 'b', name: 'B' }, c: { id: 'c', name: 'C' }, d: { id: 'd', name: 'D' } };
  const st = logic.playerStrengths(null, players, ['a', 'b', 'c', 'd'], { goals: r });
  ok('with no results yet, the scorer rates higher', st.a.strength > st.b.strength && st.a.strength > st.d.strength);
  const none = logic.playerStrengths(null, players, ['a', 'b'], {});
  ok('without goals data, nothing changes', none.a.strength === none.b.strength);
  // Goals can't outweigh the ratings: at most half the pre-results side.
  const many = { a: { goals: 100, logged: 1000, perGame: 0.1 }, b: { goals: 3000, logged: 1000, perGame: 3 }, c: { goals: 1000, logged: 1000, perGame: 1 } };
  const rated = { a: { id: 'a', attrs: { fitness: 20, skill: 20, strength: 20, speed: 20 } }, b: { id: 'b', attrs: { fitness: 0, skill: 0, strength: 0, speed: 0 } }, c: { id: 'c', attrs: {} } };
  const st2 = logic.playerStrengths(null, rated, ['a', 'b'], { goals: many });
  ok('goals never outweigh the organiser\'s ratings', st2.a.strength >= st2.b.strength - 1e-9);
}

console.log('\nTNTF Wrapped');
{
  ok('December shows this year', logic.wrappedYear(new Date('2026-12-10')) === 2026);
  ok('the rest of the year shows last year', logic.wrappedYear(new Date('2027-01-15')) === 2026 && logic.wrappedYear(new Date('2027-06-01')) === 2026);
  ok('pops up in Dec and Jan only', logic.wrappedSeason(new Date('2026-12-01')) && logic.wrappedSeason(new Date('2027-01-31')) && !logic.wrappedSeason(new Date('2027-02-01')));
  const players = Object.fromEntries('abcdef'.split('').map(id => [id, { id, name: id.toUpperCase() }]));
  const g = (d, bibs, nonbibs, sb, sn, extra = {}) => ({ status: 'completed', kickoffAt: `${d}T19:00:00Z`, teams: { bibs, nonbibs }, scores: { bibs: sb, nonbibs: sn }, ...extra });
  const games = [
    g('2025-12-30', ['a', 'b'], ['c', 'd'], 9, 0),                      // last year: ignored
    g('2026-03-03', ['a', 'b'], ['c', 'd'], 5, 1, { goals: { a: 3 } }),  // win by 4, hat-trick
    g('2026-03-10', ['a', 'b'], ['c', 'e'], 2, 1, { motm: ['a'] }),       // win
    g('2026-03-17', ['c', 'd'], ['e', 'f'], 1, 1),                        // a missed it
    g('2026-04-07', ['a', 'c'], ['b', 'd'], 0, 2),                        // loss to b & d
    g('2026-04-14', ['a', 'e'], ['b', 'd'], 1, 3),                        // loss to b & d
    g('2026-04-21', ['a', 'f'], ['b', 'd'], 2, 4),                        // loss to b & d
    { status: 'open', kickoffAt: '2026-12-15T19:00:00Z', teams: { bibs: ['a'], nonbibs: ['b'] } }
  ];
  const w = logic.wrappedStats('a', games, players, 2026, { dreamTeam: ['a', 'b'] });
  ok('counts only this year\'s played games', w.played === 5 && w.clubGames === 6 && w.attendancePct === 83);
  ok('record', w.record.w === 2 && w.record.l === 3 && w.record.d === 0 && w.winPct === 40);
  ok('goals, best game, man of the match', w.goals === 3 && w.bestGoals.goals === 3 && w.motm === 1);
  ok('biggest win', w.biggestWin.margin === 4 && w.biggestWin.gf === 5);
  ok('streaks', w.bestWinRun === 2 && w.bestAttRun === 3);
  ok('sidekick is who they played with most', w.sidekick.id === 'b' && w.sidekick.n === 2);
  ok('nemesis: most defeats, then the higher share (b beat them 3 of 3)', w.nemesis && w.nemesis.id === 'b' && w.nemesis.l === 3 && w.nemesis.n === 3);
  ok('dream team flag', w.inDreamTeam === true);
  ok('busiest month', w.busiestMonth.month === 3 && w.busiestMonth.games === 3);
  ok('no Wrapped if they didn\'t play that year', logic.wrappedStats('f', games, players, 2025) === null);
}

console.log('\nPitch price');
{
  ok('7-a-side uses the usual price', logic.gamePitchCost({ capacity: 14 }, {}) === 113);
  ok('8-a-side too', logic.gamePitchCost({ capacity: 16 }, { pitchCost: 120 }) === 120);
  ok('5-a-side defaults to £70', logic.gamePitchCost({ capacity: 10 }, {}) === 70);
  ok('5-a-side price comes from settings', logic.gamePitchCost({ capacity: 10 }, { pitchCost5: 65 }) === 65);
  ok('a price set for the game wins', logic.gamePitchCost({ capacity: 14, pitchCost: 90 }, {}) === 90 && logic.gamePitchCost({ capacity: 10, pitchCost: 0 }, {}) === 0);
  ok('a non-number set price is ignored', logic.gamePitchCost({ capacity: 10, pitchCost: '' }, {}) === 70);
  const ann = logic.buildAnnouncement('lineup', { game: { id: 'g', capacity: 10, kickoffAt: '2026-12-29T20:00:00Z' }, teams: { bibs: ['a', 'b', 'c', 'd', 'e'], nonbibs: ['f', 'g', 'h', 'i', 'j'] }, config: {} });
  ok('line-up message: £70 split 10 ways = £7 each', ann.pitchCost === 70 && logic.perPlayerCost(ann) === 7);
  const own = logic.buildAnnouncement('lineup', { game: { id: 'g', capacity: 14, pitchCost: 84 }, teams: { bibs: ['a', 'b', 'c', 'd', 'e', 'f', 'g'], nonbibs: ['h', 'i', 'j', 'k', 'l', 'm', 'n'] }, config: {} });
  ok('…and a set price is what\'s split', own.pitchCost === 84 && logic.perPlayerCost(own) === 6);
}

console.log('\nShort names that never clash');
{
  const P = (id, name, createdAt) => [id, { id, name, createdAt }];
  const ps = Object.fromEntries([P('te', 'Tom Exon'), P('tc', 'Tom Clapham'), P('s', 'Suki'), P('dl', 'Darren Ellis'), P('de', 'Dan Ellis'), P('j1', 'Jo Bloggs', '2026-01-01'), P('j2', 'Jo Bloggs', '2026-05-01'), P('ta', 'Tom Abbott'), P('tb', 'Tom Abel')]);
  const n = logic.shortNames(ps);
  ok('first names when unique', n.first.s === 'Suki' && n.first.dl === 'Darren');
  ok('two Toms → initials', n.first.te === 'Tom E.' && n.first.tc === 'Tom C.');
  ok('same initial too → full surname', n.first.ta === 'Tom Abbott' && n.first.tb === 'Tom Abel');
  ok('initial style: "T. Exon", single names as they are', n.initial.te === 'T. Exon' && n.initial.s === 'Suki');
  ok('initial style clash ("D. Ellis" ×2) → full names', n.initial.dl === 'Darren Ellis' && n.initial.de === 'Dan Ellis');
  ok('identical full names are numbered, oldest first', n.first.j1 === 'Jo Bloggs' && n.first.j2 === 'Jo Bloggs (2)' && n.initial.j2 === 'Jo Bloggs (2)');
  const all = Object.values(n.first).map(x => x.toLowerCase());
  ok('every label is unique', new Set(all).size === all.length && new Set(Object.values(n.initial)).size === Object.values(n.initial).length);
  const solo = logic.shortNames({ t: { id: 't', name: 'Tom' }, te: { id: 'te', name: 'Tom Exon' } });
  ok('a one-word "Tom" and "Tom Exon" stay apart', solo.first.t === 'Tom' && solo.first.te === 'Tom E.');
  ok('empty roster is fine', Object.keys(logic.shortNames({}).first).length === 0);
}

console.log('\nImporting names when two people share one');
{
  const players = { te: { id: 'te', name: 'Tom Exon' }, tc: { id: 'tc', name: 'Tom Clapham' }, s: { id: 's', name: 'Suki' }, h: { id: 'h', name: 'Hamad Sabir' } };
  const rows = 'Player, Fitness, Skill, Strength, Speed\nTom E., 15, 15, 15, 15\nT. Clapham, 12, 12, 12, 12\nTom, 9, 9, 9, 9\nSuki Singh, 14, 14, 14, 14\nHamad, 16, 16, 16, 16';
  const r = sheet.resolveRatings(sheet.parseRatingsSheet(rows), { players });
  const got = r.byPlayer || r.resolved || r;
  const has = id => Object.prototype.hasOwnProperty.call(got, id);
  ok('"Tom E." finds Tom Exon', has('te') && got.te.fitness === 15);
  ok('"T. Clapham" finds Tom Clapham', has('tc') && got.tc.fitness === 12);
  ok('a bare "Tom" is left unmatched, not guessed', JSON.stringify(r).includes('"Tom"') && !(has('te') && got.te.fitness === 9) && !(has('tc') && got.tc.fitness === 9));
  ok('unique first names still match ("Hamad", "Suki Singh" → Suki)', has('h') && has('s'));
}

console.log('\nAdd to calendar');
{
  const ics = logic.gameCalendar({ id: 'g1', kickoffAt: '2026-12-29T20:00:00.000Z', venue: 'Pitch 10, Nou Camp', dateLabel: 'Tue 29 Dec' }, { clubName: 'TNTF' }, 'https://x.test/', new Date('2026-12-23T10:00:00Z'));
  ok('one event, CRLF lines', ics.startsWith('BEGIN:VCALENDAR\r\n') && ics.split('BEGIN:VEVENT').length === 2 && ics.endsWith('END:VCALENDAR\r\n'));
  ok('kick-off and an hour later, in UTC', ics.includes('DTSTART:20261229T200000Z') && ics.includes('DTEND:20261229T210000Z'));
  ok('same UID every time (so a moved game updates the entry)', ics.includes('UID:g1@tntf'));
  ok('venue escaped, reminder 2h before', ics.includes('LOCATION:Pitch 10\\, Nou Camp') && ics.includes('TRIGGER:-PT2H'));
  ok('no kick-off → nothing', logic.gameCalendar({ id: 'g' }, {}) === '' && logic.gameCalendar(null) === '');
}

console.log('\nPayment reminders');
{
  const k = '2026-12-22T20:00:00.000Z', g = { id: 'g1', kickoffAt: k, status: 'completed' };
  ok('not straight after the game', !logic.payReminderDue(g, new Date('2026-12-23T08:00:00Z')));
  ok('due the next day (kick-off + 16h)', logic.payReminderDue(g, new Date('2026-12-23T12:00:00Z')));
  ok('once per game', !logic.payReminderDue(g, new Date('2026-12-23T12:00:00Z'), 'g1'));
  ok('not after a week, nor for a called-off game', !logic.payReminderDue(g, new Date('2026-12-30T21:00:00Z')) && !logic.payReminderDue({ ...g, status: 'cancelled' }, new Date('2026-12-23T12:00:00Z')));
  const players = { a: { id: 'a', name: 'A' }, b: { id: 'b', name: 'B' }, c: { id: 'c', name: 'C' } };
  const t = logic.payReminderTargets({ teams: { bibs: ['a', 'b'], nonbibs: ['c', 'guest1'] } }, [{ playerId: 'a', status: 'in', paid: true }, { playerId: 'b', status: 'in' }], players, {});
  ok('the team sheet minus the paid and guests', t.join() === 'b,c');
  const m = logic.payReminderMessage({ dateLabel: 'Tue 22 Dec', capacity: 14 }, { pitchCost: 70 }, 14);
  ok('message gives the share (£70 ÷ 14 = £5.00)', /£5\.00/.test(m.body) && /Tue 22 Dec/.test(m.title));
  ok('reminders have their own notification setting', logic.NOTIFY_KINDS.some(x => x.key === 'pay-reminder'));
}

console.log('\n5-a-side vs 7/8-a-side');
{
  const t = (b, n) => ({ teams: { bibs: Array(b).fill(0).map((_, i) => 'b' + i), nonbibs: Array(n).fill(0).map((_, i) => 'n' + i) } });
  ok('5 v 5 is 5-a-side', logic.gameFormat(t(5, 5)) === '5');
  ok('7 v 7, 8 v 8 and 6 v 7 are 7 & 8-a-side', logic.gameFormat(t(7, 7)) === '7-8' && logic.gameFormat(t(8, 8)) === '7-8' && logic.gameFormat(t(6, 7)) === '7-8');
  ok('no teams: goes by squad size', logic.gameFormat({ capacity: 10 }) === '5' && logic.gameFormat({ capacity: 14 }) === '7-8');
  ok('unknown → null', logic.gameFormat({}) === null && logic.gameFormat(null) === null);
  const games = [t(5, 5), t(7, 7), { capacity: 16 }, {}];
  ok('filter by format', logic.gamesOfFormat(games, '5').length === 1 && logic.gamesOfFormat(games, '7-8').length === 2 && logic.gamesOfFormat(games, 'all').length === 4);
}

console.log('\nSeasons');
{
  const g = (k, extra = {}) => ({ status: 'completed', kickoffAt: k, ...extra });
  const games = [g('2025-12-30T20:00:00Z'), g('2026-01-06T20:00:00Z'), g('2026-12-22T20:00:00Z'), { status: 'completed', date: '2025-02-02' }, { status: 'open', kickoffAt: '2027-01-05T20:00:00Z' }];
  ok('a game\'s season is its calendar year', logic.gameYear(games[0]) === 2025 && logic.gameYear(games[2]) === 2026 && logic.gameYear(games[3]) === 2025 && logic.gameYear({}) === null);
  ok('filter by year', logic.gamesOfYear(games, 2026).length === 2 && logic.gamesOfYear(games, 2025).length === 2 && logic.gamesOfYear(games, 'all').length === 5);
  ok('years with played games, newest first, always including this year', logic.seasonYears(games, new Date('2027-01-02')).join() === '2027,2026,2025');
}

console.log('\nAfter the game: rate yourself');
{
  const now = new Date('2026-12-30T12:00:00Z');
  const g = (id, k, extra = {}) => ({ id, status: 'completed', kickoffAt: k, teams: { bibs: ['me', 'b'], nonbibs: ['c'] }, ...extra });
  const games = [g('old', '2026-12-15T20:00:00Z'), g('last', '2026-12-29T20:00:00Z'), { id: 'open', status: 'open', kickoffAt: '2027-01-05T20:00:00Z', teams: { bibs: ['me'], nonbibs: [] } }];
  ok('asks about their latest played game', logic.postGamePrompt(games, 'me', {}, now).id === 'last');
  ok('not if they weren\'t on the team sheet', logic.postGamePrompt(games, 'zz', {}, now) === null);
  ok('not once they\'ve rated', logic.postGamePrompt([g('last', '2026-12-29T20:00:00Z', { selfRatings: { me: 4 } })], 'me', {}, now) === null);
  ok('not once they\'ve logged goals', logic.postGamePrompt([g('last', '2026-12-29T20:00:00Z', { selfStats: { me: { g: 0, a: 0 } } })], 'me', {}, now) === null);
  ok('not if they skipped it', logic.postGamePrompt(games, 'me', { last: true }, now) === null);
  ok('only the latest — an older unrated game isn\'t asked about after skipping', logic.postGamePrompt(games, 'me', { last: true }, now) === null);
  ok('not after a week', logic.postGamePrompt(games, 'me', {}, new Date('2027-01-08T12:00:00Z')) === null);
  const done = g('last', '2026-12-29T20:00:00Z', { selfRatings: { b: 3 } });
  ok('nudge: once the result is in, by day', logic.rateNudgeDue(done, new Date('2026-12-29T21:30:00Z'), null, { timeZone: 'Europe/London' }));
  ok('…not at night', !logic.rateNudgeDue(done, new Date('2026-12-29T23:30:00Z'), null, { timeZone: 'Europe/London' }));
  ok('…not twice, not before the result, not days later', !logic.rateNudgeDue(done, new Date('2026-12-30T10:00:00Z'), 'last') && !logic.rateNudgeDue({ ...done, status: 'locked' }, new Date('2026-12-30T10:00:00Z')) && !logic.rateNudgeDue(done, new Date('2027-01-02T10:00:00Z')));
  const players = { me: { id: 'me' }, b: { id: 'b' }, c: { id: 'c', guest: true } };
  ok('nudge goes to those who haven\'t rated (no guests)', logic.rateNudgeTargets(done, players).join() === 'me');
  ok('it has its own notification setting', logic.NOTIFY_KINDS.some(k => k.key === 'rate-nudge'));
}

console.log(`\n${pass} checks passed ✅`);
