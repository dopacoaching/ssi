// Which routes used the most CPU (from utils/requestTiming.js). Read-only.
// Usage (from server/), with DATABASE_URL set explicitly in the shell:
//   DATABASE_URL=mongodb://... node scripts/timing-report.js [days, default 7]
// Refuses to run unless DATABASE_URL is already set in the environment, like the other scripts.
if (!process.env.DATABASE_URL) {
  console.error('Refusing to run: set DATABASE_URL explicitly in the shell (server/.env is not used by this script).');
  process.exit(1);
}
const { connectDB, mongoose } = require('../utils/db');
const { COLLECTION } = require('../utils/requestTiming');

async function main() {
  const days = Math.max(1, Number(process.argv[2]) || 7);
  const from = new Date(Date.now() + 5.5 * 3600e3 - (days - 1) * 864e5).toISOString().slice(0, 10);
  await connectDB();
  const rows = await mongoose.connection.collection(COLLECTION).aggregate([
    { $match: { day: { $gte: from } } },
    { $group: { _id: '$route', count: { $sum: '$count' }, cpuMs: { $sum: '$cpuMs' }, wallMs: { $sum: '$wallMs' }, maxCpuMs: { $max: '$maxCpuMs' } } },
    { $sort: { cpuMs: -1 } },
  ]).toArray();
  const total = rows.reduce((a, r) => a + r.cpuMs, 0) || 1;
  console.log(`CPU per route since ${from} (India dates), total ${(total / 60000).toFixed(1)} min\n`);
  console.log(['share', 'cpu min', 'requests', 'avg cpu ms', 'max cpu ms', 'avg wall ms', 'route'].join('\t'));
  for (const r of rows) {
    console.log([
      `${(100 * r.cpuMs / total).toFixed(1)}%`, (r.cpuMs / 60000).toFixed(2), r.count,
      Math.round(r.cpuMs / r.count), r.maxCpuMs, Math.round(r.wallMs / r.count), r._id,
    ].join('\t'));
  }
}

main().catch((err) => { console.error(err); process.exitCode = 1; }).finally(() => mongoose.disconnect());
