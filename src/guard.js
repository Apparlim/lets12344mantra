// Decides who may talk to the server.
//
// Normally SpaceMed listens on 127.0.0.1 only. Other machines can't reach it, but a web page
// open in the same browser still could, so requests from other sites are refused.
//
// For the glasses it has to listen on the network. Then everyone on the Wi-Fi can reach it,
// so it also asks for a code. The link printed at the start carries the code, and the browser
// keeps it in a cookie after that.
const crypto = require('node:crypto');

const COOKIE = 'spacemed';
const isLocal = (host) => ['127.0.0.1', 'localhost', '::1', '[::1]'].includes(host);

function same(a, b) {
  const [x, y] = [a, b].map((s) => crypto.createHash('sha256').update(String(s)).digest());
  return crypto.timingSafeEqual(x, y);
}

function cookie(req) {
  const found = (req.headers.cookie || '').split('; ').find((c) => c.startsWith(`${COOKIE}=`));
  return found ? found.slice(COOKIE.length + 1) : '';
}

function guard({ host, code }) {
  return (req, res, next) => {
    res.set({
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      'Referrer-Policy': 'no-referrer',
    });

    // A page on another site can point its own name at 127.0.0.1. That name shows up here.
    if (isLocal(host) && !isLocal(req.hostname)) return res.status(403).json({ error: 'Unknown host' });

    // Browsers say which site a request came from, and a page can't change it.
    const from = req.get('origin');
    if (from && from !== `${req.protocol}://${req.get('host')}`) return res.status(403).json({ error: 'Wrong site' });

    if (code) {
      if (typeof req.query.code === 'string' && same(req.query.code, code)) {
        res.cookie(COOKIE, code, { httpOnly: true, sameSite: 'strict' });
        return res.redirect(303, '/');
      }
      if (!same(cookie(req), code)) return res.status(401).send('Open the link that SpaceMed printed when it started.');
    }
    next();
  };
}

// At most `max` requests a minute, all visitors together. It protects the API bill.
function limit(max) {
  let times = [];
  return (req, res, next) => {
    const now = Date.now();
    times = times.filter((t) => now - t < 60_000);
    if (times.length >= max) return res.status(429).json({ error: 'Too many questions. Wait a minute.' });
    times.push(now);
    next();
  };
}

module.exports = { guard, limit, isLocal };
