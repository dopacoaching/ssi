// Syncs the Tab Tracker indexes (Tablet, TabLog, Notification). Production runs with autoIndex off.
// Usage (from server/), with DATABASE_URL set explicitly in the shell:
//   DATABASE_URL=mongodb://... node scripts/tab-indexes.js
// Refuses to run unless DATABASE_URL is already set in the environment BEFORE dotenv loads, so the
// production URL in server/.env can never be picked up by accident.
if (!process.env.DATABASE_URL) {
  console.error('Refusing to run: set DATABASE_URL explicitly in the shell (server/.env is not used by this script).');
  process.exit(1);
}
const { connectDB, mongoose } = require('../utils/db');
const { Tablet, TabLog, Notification } = require('../models/schemas');

async function main() {
  await connectDB();
  console.log(`Syncing Tab Tracker indexes on ${mongoose.connection.host}/${mongoose.connection.name}`);
  for (const [name, M] of [['Tablet', Tablet], ['TabLog', TabLog], ['Notification', Notification]]) {
    const dropped = await M.syncIndexes();
    const idx = (await M.collection.indexes()).map((i) => i.name).join(', ');
    console.log(`  ${name}: ${idx}${dropped.length ? `  (dropped: ${dropped.join(', ')})` : ''}`);
  }
}

main()
  .catch((err) => { console.error(err); process.exitCode = 1; })
  .finally(() => mongoose.disconnect());
