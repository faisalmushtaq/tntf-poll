// Shared start-up for the one-off admin scripts (security setup, backups,
// restore, publishing rules): a Firebase Admin SDK app from the
// FIREBASE_SERVICE_ACCOUNT secret. The Admin SDK bypasses the security rules.
import admin from 'firebase-admin';

export function adminApp() {
  let sa = {};
  try { sa = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT || '{}'); }
  catch { throw new Error('FIREBASE_SERVICE_ACCOUNT is not valid JSON — paste the whole downloaded key file.'); }
  if (!sa.project_id) throw new Error('No FIREBASE_SERVICE_ACCOUNT secret.');
  if (!admin.apps.length) admin.initializeApp({ credential: admin.credential.cert(sa), projectId: sa.project_id });
  return { admin, db: admin.firestore(), projectId: sa.project_id };
}

// Firestore batches take at most 500 writes; this flushes as it goes.
export function batcher(db) {
  let batch = db.batch(), n = 0, total = 0;
  return {
    async add(fn) { fn(batch); n++; total++; if (n >= 450) { await batch.commit(); batch = db.batch(); n = 0; } },
    async done() { if (n) await batch.commit(); return total; }
  };
}
