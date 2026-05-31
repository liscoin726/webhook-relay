const { EventEmitter } = require('events');

class MetricsCollector extends EventEmitter {
  constructor(config = {}) {
    super();
    this.config = {
      interval: config.interval || 60000,
      retention: config.retention || 3600000,
      ...config
    };

    this.metrics = {
      requests: {
        total: 0,
        success: 0,
        failed: 0,
        byStatus: {},
        byMethod: {},
        byPath: {}
      },
      latency: {
        min: Infinity,
        max: 0,
        avg: 0,
        p50: 0,
        p95: 0,
        p99: 0,
        samples: []
      },
      throughput: {
        current: 0,
        peak: 0,
        history: []
      },
      errors: {
        total: 0,
        byType: {},
        recent: []
      }
    };

    this.startTime = Date.now();
    this.intervalTimer = setInterval(() => this._aggregate(), this.config.interval);
  }

  recordRequest(ctx) {
    this.metrics.requests.total++;

    const status = ctx.res.statusCode;
    if (status >= 200 && status < 300) {
      this.metrics.requests.success++;
    } else {
      this.metrics.requests.failed++;
    }

    this.metrics.requests.byStatus[status] = (this.metrics.requests.byStatus[status] || 0) + 1;
    this.metrics.requests.byMethod[ctx.method] = (this.metrics.requests.byMethod[ctx.method] || 0) + 1;
    this.metrics.requests.byPath[ctx.pathname] = (this.metrics.requests.byPath[ctx.pathname] || 0) + 1;

    const latency = Date.now() - ctx.startTime;
    this._recordLatency(latency);

    this.emit('request', {
      method: ctx.method,
      path: ctx.pathname,
      status,
      latency
    });
  }

  recordError(error, ctx) {
    this.metrics.errors.total++;

    const errorType = error.constructor.name;
    this.metrics.errors.byType[errorType] = (this.metrics.errors.byType[errorType] || 0) + 1;

    this.metrics.errors.recent.push({
      type: errorType,
      message: error.message,
      path: ctx?.pathname,
      timestamp: Date.now()
    });

    if (this.metrics.errors.recent.length > 100) {
      this.metrics.errors.recent.shift();
    }

    this.emit('error', {
      type: errorType,
      message: error.message,
      path: ctx?.pathname
    });
  }

  _recordLatency(latency) {
    this.metrics.latency.samples.push(latency);

    if (latency < this.metrics.latency.min) {
      this.metrics.latency.min = latency;
    }

    if (latency > this.metrics.latency.max) {
      this.metrics.latency.max = latency;
    }

    if (this.metrics.latency.samples.length > 1000) {
      this.metrics.latency.samples.shift();
    }
  }

  _aggregate() {
    const samples = this.metrics.latency.samples;
    if (samples.length > 0) {
      const sorted = [...samples].sort((a, b) => a - b);
      this.metrics.latency.avg = samples.reduce((a, b) => a + b, 0) / samples.length;
      this.metrics.latency.p50 = sorted[Math.floor(sorted.length * 0.5)];
      this.metrics.latency.p95 = sorted[Math.floor(sorted.length * 0.95)];
      this.metrics.latency.p99 = sorted[Math.floor(sorted.length * 0.99)];
    }

    const throughput = this.metrics.requests.total / ((Date.now() - this.startTime) / 1000);
    this.metrics.throughput.current = throughput;

    if (throughput > this.metrics.throughput.peak) {
      this.metrics.throughput.peak = throughput;
    }

    this.metrics.throughput.history.push({
      timestamp: Date.now(),
      value: throughput
    });

    const cutoff = Date.now() - this.config.retention;
    this.metrics.throughput.history = this.metrics.throughput.history.filter(
      h => h.timestamp > cutoff
    );

    this.emit('aggregate', this.getMetrics());
  }

  middleware() {
    return async (ctx) => {
      ctx.res.on('finish', () => {
        this.recordRequest(ctx);
      });
    };
  }

  getMetrics() {
    return {
      requests: { ...this.metrics.requests },
      latency: {
        min: this.metrics.latency.min === Infinity ? 0 : this.metrics.latency.min,
        max: this.metrics.latency.max,
        avg: Math.round(this.metrics.latency.avg),
        p50: this.metrics.latency.p50,
        p95: this.metrics.latency.p95,
        p99: this.metrics.latency.p99
      },
      throughput: {
        current: Math.round(this.metrics.throughput.current * 100) / 100,
        peak: Math.round(this.metrics.throughput.peak * 100) / 100
      },
      errors: {
        total: this.metrics.errors.total,
        byType: { ...this.metrics.errors.byType }
      },
      uptime: Date.now() - this.startTime
    };
  }

  reset() {
    this.metrics.requests = {
      total: 0,
      success: 0,
      failed: 0,
      byStatus: {},
      byMethod: {},
      byPath: {}
    };

    this.metrics.latency = {
      min: Infinity,
      max: 0,
      avg: 0,
      p50: 0,
      p95: 0,
      p99: 0,
      samples: []
    };

    this.metrics.throughput = {
      current: 0,
      peak: 0,
      history: []
    };

    this.metrics.errors = {
      total: 0,
      byType: {},
      recent: []
    };

    this.startTime = Date.now();
    this.emit('reset');
  }

  destroy() {
    clearInterval(this.intervalTimer);
  }
}

class HealthChecker extends EventEmitter {
  constructor(config = {}) {
    super();
    this.config = {
      interval: config.interval || 30000,
      checks: config.checks || [],
      ...config
    };

    this.status = {
      healthy: true,
      checks: {},
      lastCheck: null
    };

    this.intervalTimer = setInterval(() => this.check(), this.config.interval);
  }

  addCheck(name, fn) {
    this.config.checks.push({ name, fn });
  }

  async check() {
    const results = {};
    let healthy = true;

    for (const check of this.config.checks) {
      try {
        const result = await check.fn();
        results[check.name] = {
          healthy: true,
          ...result
        };
      } catch (error) {
        results[check.name] = {
          healthy: false,
          error: error.message
        };
        healthy = false;
      }
    }

    this.status = {
      healthy,
      checks: results,
      lastCheck: Date.now()
    };

    this.emit('check', this.status);
    return this.status;
  }

  middleware() {
    return async (ctx) => {
      if (ctx.pathname === '/health') {
        const status = await this.check();
        ctx.status = status.healthy ? 200 : 503;
        ctx.responseBody = status;
        ctx.handled = true;
      }
    };
  }

  getStatus() {
    return this.status;
  }

  destroy() {
    clearInterval(this.intervalTimer);
  }
}

module.exports = { MetricsCollector, HealthChecker };
