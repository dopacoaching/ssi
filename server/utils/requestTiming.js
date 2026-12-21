// TEMPORARY (Dec 2026): which routes use the Vercel Active CPU (Hobby plan, no per-route usage view).
// Every API request logs one line and adds to a per-day, per-route total in the `request_timings`
// collection (Vercel Hobby keeps logs only 1 hour). Totals expire by themselves after 35 days.
// Read them with `node scripts/timing-report.js` (from server/). Remove this file and its two
// lines in index.js when done.
//
// CPU is process.cpuUsage() around the request: while two requests overlap on one instance
// (Fluid compute), each counts the other's CPU too, so totals run a little high. "(cold start)"
// is the CPU an instance used starting up (loading the app) before its first request.
const mongoose = require('mongoose');

let waitUntil = null;
try { ({ waitUntil } = require('@vercel/functions')); } catch (_) { /* local dev */ }

const COLLECTION = 'request_timings';
const KEEP_DAYS = 35;
const FLUSH_EVERY_MS = 30_000;

let pending = new Map(); // "GET /api/x/:id" -> { count, cpuMs, wallMs, maxCpuMs }
let lastFlush = Date.now();
let flushing = null;
let indexed = false;
let started = false;

/** /api/students/6650.../ce?x=1 -> /api/students/:id/ce, so one route is one row. */
const routeOf = (url) => (url.split('?')[0]
  .replace(/\/[0-9a-f]{24}(?=\/|$)/gi, '/:id')
  .replace(/\/\d+(?=\/|$)/g, '/:n')) || '/';

const ms = (usage) => Math.round((usage.user + usage.system) / 1000);

function add(route, cpuMs, wallMs) {
  const s = pending.get(route) || { count: 0, cpuMs: 0, wallMs: 0, maxCpuMs: 0 };
  s.count += 1; s.cpuMs += cpuMs; s.wallMs += wallMs; s.maxCpuMs = Math.max(s.maxCpuMs, cpuMs);
  pending.set(route, s);
}

/** Write the totals collected so far (at most every 30 s, from inside a request so the instance is awake). */
function flush() {
  if (!pending.size || flushing || Date.now() - lastFlush < FLUSH_EVERY_MS) return;
  if (mongoose.connection.readyState !== 1) return;
  const day = new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10); // India date
  const expiresAt = new Date(Date.now() + KEEP_DAYS * 864e5);
  const ops = [...pending].map(([route, s]) => ({
    updateOne: {
      filter: { _id: `${day} ${route}` },
      update: {
        $setOnInsert: { day, route, expiresAt },
        $inc: { count: s.count, cpuMs: s.cpuMs, wallMs: s.wallMs },
        $max: { maxCpuMs: s.maxCpuMs },
      },
      upsert: true,
    },
  }));
  pending = new Map();
  lastFlush = Date.now();
  flushing = (async () => {
    const coll = mongoose.connection.collection(COLLECTION);
    // Its own new collection, so creating the index here can't clash with the app's indexes
    if (!indexed) { await coll.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 }); indexed = true; }
    await coll.bulkWrite(ops, { ordered: false });
  })().catch((err) => console.warn(`[timing] could not save totals: ${err.message}`))
    .finally(() => { flushing = null; });
  if (waitUntil) { try { waitUntil(flushing); } catch (_) { /* no request context */ } }
}

/** Express middleware: time each request. Mount before the routes, after the DB connection. */
function requestTiming(req, res, next) {
  if (!started) {
    started = true;
    const cold = ms(process.cpuUsage());
    console.log(`[timing] (cold start) cpu=${cold}ms`);
    add('(cold start)', cold, 0);
  }
  const cpu0 = process.cpuUsage();
  const t0 = process.hrtime.bigint();
  res.on('finish', () => {
    const route = `${req.method} ${routeOf(req.originalUrl)}`;
    const cpuMs = ms(process.cpuUsage(cpu0));
    const wallMs = Math.round(Number(process.hrtime.bigint() - t0) / 1e6);
    console.log(`[timing] ${route} ${res.statusCode} cpu=${cpuMs}ms wall=${wallMs}ms`);
    add(route, cpuMs, wallMs);
  });
  flush();
  next();
}

module.exports = { requestTiming, routeOf, COLLECTION };
