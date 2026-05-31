const crypto = require('crypto');
const { EventEmitter } = require('events');

class WebhookProcessor extends EventEmitter {
  constructor(config = {}) {
    super();
    this.config = {
      maxRetries: config.maxRetries || 3,
      retryDelay: config.retryDelay || 1000,
      retryBackoff: config.retryBackoff || 2,
      timeout: config.timeout || 30000,
      concurrency: config.concurrency || 10,
      ...config
    };

    this.queue = [];
    this.processing = new Map();
    this.completed = new Map();
    this.failed = new Map();
    this.active = 0;
    this.paused = false;
  }

  async enqueue(webhook) {
    const id = webhook.id || crypto.randomBytes(16).toString('hex');
    const item = {
      id,
      webhook,
      attempts: 0,
      maxRetries: webhook.maxRetries ?? this.config.maxRetries,
      enqueuedAt: Date.now(),
      status: 'pending'
    };

    this.queue.push(item);
    this.emit('enqueued', item);

    if (!this.paused) {
      setImmediate(() => this._process());
    }

    return id;
  }

  async _process() {
    while (!this.paused && this.active < this.config.concurrency && this.queue.length > 0) {
      const item = this.queue.shift();
      this.active++;
      this.processing.set(item.id, item);

      this._processItem(item).finally(() => {
        this.active--;
        this.processing.delete(item.id);
        if (!this.paused && this.queue.length > 0) {
          setImmediate(() => this._process());
        }
      });
    }
  }

  async _processItem(item) {
    item.status = 'processing';
    item.startedAt = Date.now();
    this.emit('processing', item);

    try {
      const result = await this._executeWebhook(item);
      item.status = 'completed';
      item.completedAt = Date.now();
      item.result = result;
      this.completed.set(item.id, item);
      this.emit('completed', item);
    } catch (error) {
      item.attempts++;
      item.lastError = error;

      if (item.attempts < item.maxRetries) {
        const delay = this._calculateRetryDelay(item.attempts);
        item.status = 'retrying';
        item.nextRetryAt = Date.now() + delay;
        this.emit('retrying', item);

        await this._sleep(delay);
        this.queue.push(item);
        setImmediate(() => this._process());
      } else {
        item.status = 'failed';
        item.failedAt = Date.now();
        this.failed.set(item.id, item);
        this.emit('failed', item);
      }
    }
  }

  async _executeWebhook(item) {
    const { webhook } = item;

    if (typeof webhook.handler === 'function') {
      return await this._executeHandler(webhook.handler, webhook);
    }

    if (webhook.url) {
      return await this._executeHttpWebhook(webhook);
    }

    throw new Error('Webhook must have either handler function or url');
  }

  async _executeHandler(handler, webhook) {
    return await Promise.race([
      handler(webhook),
      this._timeout(this.config.timeout)
    ]);
  }

  async _executeHttpWebhook(webhook) {
    const https = require('https');
    const http = require('http');
    const { URL } = require('url');

    const url = new URL(webhook.url);
    const client = url.protocol === 'https:' ? https : http;

    const options = {
      method: webhook.method || 'POST',
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': 'WebhookRelay/1.0',
        ...webhook.headers
      },
      timeout: this.config.timeout
    };

    const body = webhook.body ? JSON.stringify(webhook.body) : null;

    return new Promise((resolve, reject) => {
      const req = client.request(url, options, (res) => {
        let data = '';

        res.on('data', (chunk) => {
          data += chunk;
        });

        res.on('end', () => {
          if (res.statusCode >= 200 && res.statusCode < 300) {
            resolve({
              statusCode: res.statusCode,
              headers: res.headers,
              body: data
            });
          } else {
            reject(new Error(`HTTP ${res.statusCode}: ${data}`));
          }
        });
      });

      req.on('error', reject);
      req.on('timeout', () => {
        req.destroy();
        reject(new Error('Request timeout'));
      });

      if (body) {
        req.write(body);
      }

      req.end();
    });
  }

  _calculateRetryDelay(attempt) {
    return this.config.retryDelay * Math.pow(this.config.retryBackoff, attempt - 1);
  }

  _timeout(ms) {
    return new Promise((_, reject) => {
      setTimeout(() => reject(new Error('Timeout')), ms);
    });
  }

  _sleep(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
  }

  pause() {
    this.paused = true;
    this.emit('paused');
  }

  resume() {
    this.paused = false;
    this.emit('resumed');
    setImmediate(() => this._process());
  }

  clear() {
    this.queue = [];
    this.emit('cleared');
  }

  getStatus(id) {
    if (this.processing.has(id)) {
      return this.processing.get(id);
    }
    if (this.completed.has(id)) {
      return this.completed.get(id);
    }
    if (this.failed.has(id)) {
      return this.failed.get(id);
    }
    const queued = this.queue.find(item => item.id === id);
    return queued || null;
  }

  getStats() {
    return {
      queued: this.queue.length,
      processing: this.processing.size,
      completed: this.completed.size,
      failed: this.failed.size,
      active: this.active,
      paused: this.paused
    };
  }

  cleanup(maxAge = 3600000) {
    const now = Date.now();
    const cutoff = now - maxAge;

    for (const [id, item] of this.completed.entries()) {
      if (item.completedAt < cutoff) {
        this.completed.delete(id);
      }
    }

    for (const [id, item] of this.failed.entries()) {
      if (item.failedAt < cutoff) {
        this.failed.delete(id);
      }
    }

    this.emit('cleanup', { completed: this.completed.size, failed: this.failed.size });
  }
}

module.exports = WebhookProcessor;
