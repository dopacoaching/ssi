// "Production" = NODE_ENV=production OR running on Vercel. Vercel always serves over HTTPS,
// and a NODE_ENV copied from a local .env (e.g. "development") must not turn off secure
// cookies, error-message masking or the autoIndex guard on a live deployment.
const isProduction = process.env.NODE_ENV === 'production' || !!process.env.VERCEL;

module.exports = { isProduction };
