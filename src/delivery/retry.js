const { EventEmitter } = require('events');

class RetryStrategy extends EventEmitter {
  constructor(config = {}) {
    super();
    this.config = {
      maxRetries: config.maxRetries || 3,
      initialDelay: config.initialDelay || 1000,
      maxDelay: config.maxDelay || 60000,
      factor: config.factor || 2,
      jitter: config.jitter || true,
      ...config
    };
  }

  calculateDelay(attempt) {
    let delay = this.config.initialDelay * Math.pow(this.config.factor, attempt - 1);
    delay = Math.min(delay, this.config.maxDelay);

    if (this.config.jitter) {
      delay = delay * (0.5 + Math.random() * 0.5);
    }

    return Math.floor(delay);
  }

  shouldRetry(attempt, error) {
    if (attempt >= this.config.maxRetries) {
      return false;
    }

    if (this.config.retryableErrors) {
      return this.config.retryableErrors.includes(error.code);
    }

    if (this.config.nonRetryableErrors) {
      return !this.config.nonRetryableErrors.includes(error.code);
    }

    return true;
  }
}

class ExponentialBackoff extends RetryStrategy {
  constructor(config = {}) {
    super({
      factor: 2,
      ...config
    });
  }
}

class LinearBackoff extends RetryStrategy {
  constructor(config = {}) {
    super({
      factor: 1,
      ...config
    });
  }

  calculateDelay(attempt) {
    let delay = this.config.initialDelay * attempt;
    delay = Math.min(delay, this.config.maxDelay);

    if (this.config.jitter) {
      delay = delay * (0.5 + Math.random() * 0.5);
    }

    return Math.floor(delay);
  }
}

class ConstantBackoff extends RetryStrategy {
  constructor(config = {}) {
    super({
      factor: 1,
      ...config
    });
  }

  calculateDelay(attempt) {
    let delay = this.config.initialDelay;

    if (this.config.jitter) {
      delay = delay * (0.5 + Math.random() * 0.5);
    }

    return Math.floor(delay);
  }
}

class RetryManager extends EventEmitter {
  constructor(config = {}) {
    super();
    this.config = {
      strategy: config.strategy || new ExponentialBackoff(),
      ...config
    };

    this.attempts = new Map();
    this.timers = new Map();
  }

  async execute(id, fn) {
    const attempt = this.attempts.get(id) || 0;
    this.attempts.set(id, attempt + 1);

    try {
      const result = await fn();
      this.attempts.delete(id);
      this.emit('success', { id, attempt: attempt + 1 });
      return result;
    } catch (error) {
      const currentAttempt = this.attempts.get(id);

      if (this.config.strategy.shouldRetry(currentAttempt, error)) {
        const delay = this.config.strategy.calculateDelay(currentAttempt);
        this.emit('retry', { id, attempt: currentAttempt, delay, error });

        return new Promise((resolve, reject) => {
          const timer = setTimeout(async () => {
            this.timers.delete(id);
            try {
              const result = await this.execute(id, fn);
              resolve(result);
            } catch (err) {
              reject(err);
            }
          }, delay);

          this.timers.set(id, timer);
        });
      } else {
        this.attempts.delete(id);
        this.emit('failed', { id, attempt: currentAttempt, error });
        throw error;
      }
    }
  }

  cancel(id) {
    const timer = this.timers.get(id);
    if (timer) {
      clearTimeout(timer);
      this.timers.delete(id);
    }
    this.attempts.delete(id);
    this.emit('cancelled', { id });
  }

  getAttempts(id) {
    return this.attempts.get(id) || 0;
  }

  clear() {
    for (const timer of this.timers.values()) {
      clearTimeout(timer);
    }
    this.timers.clear();
    this.attempts.clear();
    this.emit('cleared');
  }

  getStats() {
    return {
      active: this.attempts.size,
      pending: this.timers.size
    };
  }
}

class CircuitBreaker extends EventEmitter {
  constructor(config = {}) {
    super();
    this.config = {
      threshold: config.threshold || 5,
      timeout: config.timeout || 60000,
      resetTimeout: config.resetTimeout || 30000,
      ...config
    };

    this.state = 'closed';
    this.failures = 0;
    this.successes = 0;
    this.lastFailure = null;
    this.timer = null;
  }

  async execute(fn) {
    if (this.state === 'open') {
      if (Date.now() - this.lastFailure >= this.config.resetTimeout) {
        this.state = 'half-open';
        this.emit('half-open');
      } else {
        throw new Error('Circuit breaker is open');
      }
    }

    try {
      const result = await this._executeWithTimeout(fn);
      this._onSuccess();
      return result;
    } catch (error) {
      this._onFailure();
      throw error;
    }
  }

  async _executeWithTimeout(fn) {
    return Promise.race([
      fn(),
      new Promise((_, reject) => {
        setTimeout(() => reject(new Error('Timeout')), this.config.timeout);
      })
    ]);
  }

  _onSuccess() {
    this.failures = 0;
    this.successes++;

    if (this.state === 'half-open') {
      this.state = 'closed';
      this.emit('closed');
    }
  }

  _onFailure() {
    this.failures++;
    this.successes = 0;
    this.lastFailure = Date.now();

    if (this.failures >= this.config.threshold) {
      this.state = 'open';
      this.emit('open');
    }
  }

  reset() {
    this.state = 'closed';
    this.failures = 0;
    this.successes = 0;
    this.lastFailure = null;
    this.emit('reset');
  }

  getState() {
    return {
      state: this.state,
      failures: this.failures,
      successes: this.successes,
      lastFailure: this.lastFailure
    };
  }
}

class BulkheadPattern extends EventEmitter {
  constructor(config = {}) {
    super();
    this.config = {
      maxConcurrent: config.maxConcurrent || 10,
      maxQueue: config.maxQueue || 100,
      timeout: config.timeout || 30000,
      ...config
    };

    this.active = 0;
    this.queue = [];
  }

  async execute(fn) {
    if (this.active >= this.config.maxConcurrent) {
      if (this.queue.length >= this.config.maxQueue) {
        throw new Error('Bulkhead queue is full');
      }

      return new Promise((resolve, reject) => {
        this.queue.push({ fn, resolve, reject });
        this.emit('queued', { queueSize: this.queue.length });
      });
    }

    return this._execute(fn);
  }

  async _execute(fn) {
    this.active++;
    this.emit('executing', { active: this.active });

    try {
      const result = await Promise.race([
        fn(),
        new Promise((_, reject) => {
          setTimeout(() => reject(new Error('Timeout')), this.config.timeout);
        })
      ]);

      this.active--;
      this._processQueue();
      return result;
    } catch (error) {
      this.active--;
      this._processQueue();
      throw error;
    }
  }

  _processQueue() {
    if (this.queue.length > 0 && this.active < this.config.maxConcurrent) {
      const { fn, resolve, reject } = this.queue.shift();
      this._execute(fn).then(resolve).catch(reject);
    }
  }

  getStats() {
    return {
      active: this.active,
      queued: this.queue.length,
      maxConcurrent: this.config.maxConcurrent,
      maxQueue: this.config.maxQueue
    };
  }

  clear() {
    this.queue = [];
    this.emit('cleared');
  }
}

module.exports = {
  RetryStrategy,
  ExponentialBackoff,
  LinearBackoff,
  ConstantBackoff,
  RetryManager,
  CircuitBreaker,
  BulkheadPattern
};
