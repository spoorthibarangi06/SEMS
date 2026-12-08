/**
 * In-memory rate limiting, brute-force lockout protection, and CORS allowlist helpers.
 */

export function getClientIp(req) {
  return String(req.ip || req.socket?.remoteAddress || 'unknown');
}

export function createRateLimiter({
  windowMs = 15 * 60 * 1000,
  maxRequests = 30,
  keyFn = (req) => getClientIp(req),
  message = 'Too many requests. Please wait and try again.'
} = {}) {
  const buckets = new Map();

  function pruneExpired(now) {
    if (buckets.size < 2000) return;
    for (const [k, entry] of buckets.entries()) {
      if (entry.resetAt <= now) buckets.delete(k);
    }
  }

  return function rateLimitMiddleware(req, res, next) {
    const now = Date.now();
    pruneExpired(now);

    const key = String(keyFn(req) || getClientIp(req));
    let entry = buckets.get(key);
    if (!entry || entry.resetAt <= now) {
      entry = { count: 0, resetAt: now + windowMs };
      buckets.set(key, entry);
    }

    entry.count += 1;
    const remaining = Math.max(0, maxRequests - entry.count);
    res.setHeader('X-RateLimit-Limit', String(maxRequests));
    res.setHeader('X-RateLimit-Remaining', String(remaining));

    if (entry.count > maxRequests) {
      const retryAfterSeconds = Math.max(1, Math.ceil((entry.resetAt - now) / 1000));
      res.setHeader('Retry-After', String(retryAfterSeconds));
      return res.status(429).json({
        error: message,
        retry_after_seconds: retryAfterSeconds
      });
    }

    return next();
  };
}

export function createBruteForceGuard({
  maxAttempts = 5,
  windowMs = 15 * 60 * 1000,
  lockMs = 15 * 60 * 1000
} = {}) {
  const attempts = new Map();

  return {
    checkLocked(key) {
      const now = Date.now();
      const rec = attempts.get(key);
      if (!rec) return { locked: false, retryAfterSeconds: 0 };
      if (rec.lockedUntil && rec.lockedUntil > now) {
        return {
          locked: true,
          retryAfterSeconds: Math.max(1, Math.ceil((rec.lockedUntil - now) / 1000))
        };
      }
      if (rec.windowEnds <= now || (rec.lockedUntil && rec.lockedUntil <= now)) {
        attempts.delete(key);
        return { locked: false, retryAfterSeconds: 0 };
      }
      return { locked: false, retryAfterSeconds: 0 };
    },

    recordFailure(key) {
      const now = Date.now();
      let rec = attempts.get(key);
      if (!rec || rec.windowEnds <= now) {
        rec = { count: 0, windowEnds: now + windowMs, lockedUntil: 0 };
      }
      rec.count += 1;
      if (rec.count >= maxAttempts) {
        rec.lockedUntil = now + lockMs;
      }
      attempts.set(key, rec);
      return rec;
    },

    clearFailures(key) {
      attempts.delete(key);
    }
  };
}

export function buildCorsOptions() {
  const raw = (process.env.APP_ORIGIN || '').trim();
  if (!raw) {
    return { origin: true };
  }
  const allowed = new Set(
    raw
      .split(',')
      .map((s) => s.trim().replace(/\/+$/, ''))
      .filter(Boolean)
  );
  return {
    origin(origin, callback) {
      if (!origin) return callback(null, true);
      const clean = origin.replace(/\/+$/, '');
      if (allowed.has(clean) || /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(clean)) {
        return callback(null, true);
      }
      return callback(new Error('Origin not allowed by CORS policy'), false);
    }
  };
}
