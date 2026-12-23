// Put a backup back. Writes every document in the file (overwriting what's
// there; anything not in the backup is left alone). Run locally:
//   openssl enc -d -aes-256-cbc -pbkdf2 -iter 200000 -in tntf-backup.json.gz.enc -out b.json.gz -pass pass:YOUR_PASSPHRASE
//   gunzip b.json.gz
//   FIREBASE_SERVICE_ACCOUNT="$(cat key.json)" CONFIRM=yes node restore.js b.json
import { readFileSync } from 'node:fs';
import { adminApp, batcher } from './admin-app.js';

const file = process.argv[2];
if (!file) { console.error('Usage: CONFIRM=yes node restore.js backup.json'); process.exit(1); }
const data = JSON.parse(readFileSync(file, 'utf8'));
const paths = Object.keys(data.docs || {});
console.log(`${paths.length} documents from ${data.project}, exported ${data.exportedAt}.`);
if (process.env.CONFIRM !== 'yes') { console.log('Dry run. Set CONFIRM=yes to write them.'); process.exit(0); }
const { db } = adminApp();
const b = batcher(db);
for (const p of paths) await b.add(x => x.set(db.doc(p), data.docs[p]));
console.log(`Restored ${await b.done()} documents.`);
