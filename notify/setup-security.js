// One-off (and safe to re-run): lock the database down.
//   1. meta/admins lists the first organiser(s) and Statto by Google email
//      (more are added later on the site, by account; re-running keeps those).
//   2. The security rules in firestore.rules are published.
//   3. Emails, ability ratings and push tokens move from the public player
//      records into playerPrivate/{id}; uids/{uid} links each signed-in
//      account to its player; the organiser's alert email moves to meta/private.
//   4. The old PINs are deleted and config.secured is set, which switches the
//      app to Google-account organiser access.
// Run from GitHub: Actions → Set up security → Run workflow.
import { adminApp, batcher } from './admin-app.js';
import { publishRules } from './publish-rules.js';

const emails = s => [...new Set(String(s || '').split(/[\s,;]+/).map(x => x.trim().toLowerCase()).filter(x => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(x)))];
const organisers = emails(process.env.ORGANISERS);
const stattos = emails(process.env.STATTOS).filter(e => !organisers.includes(e));
const dryRun = /^(1|true|yes)$/i.test(process.env.DRY_RUN || '');

if (!organisers.length) {
  console.error('::error::Give at least one organiser email (the Google account you sign in with).');
  process.exit(1);
}
const { admin, db, projectId } = adminApp();
const FV = admin.firestore.FieldValue;
console.log(`${dryRun ? 'DRY RUN — nothing will change. ' : ''}Project ${projectId}`);
console.log(`Organisers: ${organisers.join(', ')}`);
console.log(`Statto: ${stattos.join(', ') || '(none — organisers can do the Statto\'s job)'}`);

// 1. The organiser list (Admin SDK only; the rules read it).
// Merge, so anyone already made an organiser on the site stays one.
if (!dryRun) {
  const cur = (await db.doc('meta/admins').get()).data() || {};
  await db.doc('meta/admins').set({
    emails: [...new Set([...(cur.emails || []), ...organisers])],
    stattos: [...new Set([...(cur.stattos || []), ...stattos])],
    uids: cur.uids || [], stattoUids: cur.stattoUids || [],
    updatedAt: new Date().toISOString()
  });
}
console.log('1. ✓ Organiser list saved.');

// 2. Rules first, so nothing private is exposed or locked out mid-way.
if (process.env.FIRESTORE_EMULATOR_HOST) console.log('2. (local emulator: rules come from firestore.rules)');
else if (!dryRun) {
  try { await publishRules(admin); console.log('2. ✓ Security rules published.'); }
  catch (e) {
    console.error(`::error::Couldn't publish the rules automatically (${e.message}). Nothing else was changed. Paste firestore.rules into Firebase console → Firestore Database → Rules → Publish, then run this again.`);
    process.exit(1);
  }
} else console.log('2. (would publish the security rules)');

// 3. Move private details out of public view.
const [players, privSnap] = await Promise.all([db.collection('players').get(), db.collection('playerPrivate').get()]);
const existingPriv = Object.fromEntries(privSnap.docs.map(d => [d.id, d.data()]));
const b = batcher(db);
let moved = 0, links = 0;
for (const d of players.docs) {
  const p = d.data();
  const priv = {};
  if (p.email) priv.email = String(p.email).toLowerCase();
  if (p.attrs && Object.keys(p.attrs).length) priv.attrs = { ...(existingPriv[d.id]?.attrs || {}), ...p.attrs };
  if (p.pushTokens && Object.keys(p.pushTokens).length) priv.pushTokens = { ...(existingPriv[d.id]?.pushTokens || {}), ...p.pushTokens };
  const strip = {};
  for (const k of ['email', 'attrs', 'pushTokens']) if (k in p) strip[k] = FV.delete();
  if (Object.keys(priv).length || Object.keys(strip).length) moved++;
  if (!dryRun) {
    if (Object.keys(priv).length) await b.add(x => x.set(db.doc(`playerPrivate/${d.id}`), priv, { merge: true }));
    if (Object.keys(strip).length) await b.add(x => x.update(d.ref, strip));
    if (p.uid) await b.add(x => x.set(db.doc(`uids/${p.uid}`), { playerId: d.id }));
  }
  if (p.uid) links++;
}
// The organiser's alert email was public in the club settings.
const cfgRef = db.doc('meta/config');
const cfg = (await cfgRef.get()).data() || {};
if (!dryRun) {
  if (cfg.organiserEmail) await b.add(x => x.set(db.doc('meta/private'), { organiserEmail: String(cfg.organiserEmail).toLowerCase() }, { merge: true }));
  await b.done();
}
console.log(`3. ✓ Private details moved for ${moved} player(s); ${links} sign-in link(s) set.`);

// 4. No more PINs; the app switches to Google-account organiser access.
if (!dryRun) await cfgRef.set({ adminPin: FV.delete(), stattoPin: FV.delete(), organiserEmail: FV.delete(), secured: true, securedAt: new Date().toISOString() }, { merge: true });
console.log('4. ✓ PINs removed; organiser access is now by Google account.');
console.log(`\nDone. Sign in on the site with ${organisers[0]} and open Organiser.`);
