class RateLimiter {
  constructor(config = {}) {
    this.config = {
      windowMs: config.windowMs || 60000,
      maxRequests: config.maxRequests || 100,
      keyGenerator: config.keyGenerator || ((ctx) => ctx.ip),
      skipSuccessfulRequests: config.skipSuccessfulRequests || false,
      skipFailedRequests: config.skipFailedRequests || false,
      ...config
    };

    this.store = new Map();
    this.cleanupInterval = setInterval(() => this._cleanup(), this.config.windowMs);
  }

  middleware() {
    return async (ctx) => {
      const key = this.config.keyGenerator(ctx);
      const now = Date.now();

      let record = this.store.get(key);
      if (!record) {
        record = {
          count: 0,
          resetAt: now + this.config.windowMs,
          requests: []
        };
        this.store.set(key, record);
      }

      if (now > record.resetAt) {
        record.count = 0;
        record.resetAt = now + this.config.windowMs;
        record.requests = [];
      }

      record.requests = record.requests.filter(t => t > now - this.config.windowMs);

      if (record.count >= this.config.maxRequests) {
        ctx.status = 429;
        ctx.responseHeaders['Retry-After'] = Math.ceil((record.resetAt - now) / 1000);
        ctx.responseHeaders['X-RateLimit-Limit'] = this.config.maxRequests;
        ctx.responseHeaders['X-RateLimit-Remaining'] = 0;
        ctx.responseHeaders['X-RateLimit-Reset'] = record.resetAt;
        ctx.responseBody = { error: 'Too Many Requests' };
        ctx.handled = true;
        return;
      }

      record.count++;
      record.requests.push(now);

      ctx.responseHeaders['X-RateLimit-Limit'] = this.config.maxRequests;
      ctx.responseHeaders['X-RateLimit-Remaining'] = this.config.maxRequests - record.count;
      ctx.responseHeaders['X-RateLimit-Reset'] = record.resetAt;
    };
  }

  _cleanup() {
    const now = Date.now();
    for (const [key, record] of this.store.entries()) {
      if (now > record.resetAt + this.config.windowMs) {
        this.store.delete(key);
      }
    }
  }

  reset(key) {
    this.store.delete(key);
  }

  resetAll() {
    this.store.clear();
  }

  getStats(key) {
    const record = this.store.get(key);
    if (!record) {
      return null;
    }

    return {
      count: record.count,
      remaining: this.config.maxRequests - record.count,
      resetAt: record.resetAt
    };
  }

  destroy() {
    clearInterval(this.cleanupInterval);
    this.store.clear();
  }
}

class TokenBucket {
  constructor(config = {}) {
    this.config = {
      capacity: config.capacity || 100,
      refillRate: config.refillRate || 10,
      refillInterval: config.refillInterval || 1000,
      keyGenerator: config.keyGenerator || ((ctx) => ctx.ip),
      ...config
    };

    this.buckets = new Map();
    this.refillTimer = setInterval(() => this._refill(), this.config.refillInterval);
  }

  middleware() {
    return async (ctx) => {
      const key = this.config.keyGenerator(ctx);
      const now = Date.now();

      let bucket = this.buckets.get(key);
      if (!bucket) {
        bucket = {
          tokens: this.config.capacity,
          lastRefill: now
        };
        this.buckets.set(key, bucket);
      }

      if (bucket.tokens < 1) {
        ctx.status = 429;
        ctx.responseBody = { error: 'Rate limit exceeded' };
        ctx.handled = true;
        return;
      }

      bucket.tokens--;
    };
  }

  _refill() {
    const now = Date.now();
    for (const bucket of this.buckets.values()) {
      const elapsed = now - bucket.lastRefill;
      const refills = Math.floor(elapsed / this.config.refillInterval);
      if (refills > 0) {
        bucket.tokens = Math.min(
          this.config.capacity,
          bucket.tokens + refills * this.config.refillRate
        );
        bucket.lastRefill = now;
      }
    }
  }

  destroy() {
    clearInterval(this.refillTimer);
    this.buckets.clear();
  }
}

module.exports = { RateLimiter, TokenBucket };
