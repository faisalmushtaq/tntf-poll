// Nightly backup: everything except payment receipts (bank screenshots, kept
// only 30 days anyway) as one JSON file. The workflow compresses and encrypts
// it before keeping it as a GitHub artifact.
import { writeFileSync } from 'node:fs';
import { adminApp } from './admin-app.js';

const { db, projectId } = adminApp();
const out = { project: projectId, exportedAt: new Date().toISOString(), version: 1, docs: {} };
let count = 0;
const put = (path, data) => { out.docs[path] = data; count++; };
for (const col of ['meta', 'players', 'playerPrivate', 'uids']) {
  const snap = await db.collection(col).get();
  snap.forEach(d => put(`${col}/${d.id}`, d.data()));
}
const games = await db.collection('games').get();
for (const g of games.docs) {
  put(`games/${g.id}`, g.data());
  const su = await g.ref.collection('signups').get();
  su.forEach(d => put(`games/${g.id}/signups/${d.id}`, d.data()));
}
writeFileSync(process.argv[2] || 'backup.json', JSON.stringify(out));
console.log(`Backed up ${count} documents (${games.size} games) from ${projectId}.`);
