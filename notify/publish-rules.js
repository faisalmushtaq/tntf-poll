// Publish firestore.rules from this repo as the live Firestore security rules.
import { readFileSync } from 'node:fs';
import { adminApp } from './admin-app.js';

export async function publishRules(admin) {
  const source = readFileSync(new URL('../firestore.rules', import.meta.url), 'utf8');
  await admin.securityRules().releaseFirestoreRulesetFromSource(source);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const { admin, projectId } = adminApp();
  try { await publishRules(admin); console.log(`✓ Published firestore.rules to ${projectId}.`); }
  catch (e) {
    console.error(`::error::Couldn't publish the rules (${e.message}). Paste firestore.rules into Firebase console → Firestore Database → Rules → Publish instead.`);
    process.exit(1);
  }
}
