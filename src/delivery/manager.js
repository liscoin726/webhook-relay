const { EventEmitter } = require('events');

class DeliveryManager extends EventEmitter {
  constructor(config = {}) {
    super();
    this.config = {
      maxRetries: config.maxRetries || 3,
      retryDelay: config.retryDelay || 1000,
      retryBackoff: config.retryBackoff || 2,
      timeout: config.timeout || 30000,
      batchSize: config.batchSize || 10,
      ...config
    };

    this.pending = new Map();
    this.inProgress = new Map();
    this.completed = new Map();
    this.failed = new Map();
  }

  async schedule(delivery) {
    const id = delivery.id || this._generateId();
    const item = {
      id,
      delivery,
      attempts: 0,
      scheduledAt: Date.now(),
      status: 'pending'
    };

    this.pending.set(id, item);
    this.emit('scheduled', item);
    return id;
  }

  async deliver(id) {
    const item = this.pending.get(id);
    if (!item) {
      throw new Error(`Delivery ${id} not found`);
    }

    this.pending.delete(id);
    this.inProgress.set(id, item);

    item.status = 'delivering';
    item.startedAt = Date.now();
    this.emit('delivering', item);

    try {
      const result = await this._executeDelivery(item);
      item.status = 'completed';
      item.completedAt = Date.now();
      item.result = result;

      this.inProgress.delete(id);
      this.completed.set(id, item);
      this.emit('completed', item);

      return result;
    } catch (error) {
      item.attempts++;
      item.lastError = error;

      if (item.attempts < this.config.maxRetries) {
        const delay = this._calculateRetryDelay(item.attempts);
        item.status = 'retrying';
        item.nextRetryAt = Date.now() + delay;

        this.inProgress.delete(id);
        this.pending.set(id, item);
        this.emit('retrying', item);

        setTimeout(() => this.deliver(id), delay);
      } else {
        item.status = 'failed';
        item.failedAt = Date.now();

        this.inProgress.delete(id);
        this.failed.set(id, item);
        this.emit('failed', item);

        throw error;
      }
    }
  }

  async deliverBatch(ids) {
    const results = [];
    const batches = [];

    for (let i = 0; i < ids.length; i += this.config.batchSize) {
      batches.push(ids.slice(i, i + this.config.batchSize));
    }

    for (const batch of batches) {
      const promises = batch.map(id => this.deliver(id).catch(e => ({ error: e })));
      const batchResults = await Promise.all(promises);
      results.push(...batchResults);
    }

    return results;
  }

  async _executeDelivery(item) {
    const { delivery } = item;
    const https = require('https');
    const http = require('http');
    const { URL } = require('url');

    if (!delivery.url) {
      throw new Error('Delivery URL is required');
    }

    const url = new URL(delivery.url);
    const client = url.protocol === 'https:' ? https : http;

    const options = {
      method: delivery.method || 'POST',
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': 'WebhookRelay/1.0',
        ...delivery.headers
      },
      timeout: this.config.timeout
    };

    const body = delivery.body ? JSON.stringify(delivery.body) : null;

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

  _generateId() {
    return `${Date.now()}-${Math.random().toString(36).substring(2, 15)}`;
  }

  getStatus(id) {
    return (
      this.pending.get(id) ||
      this.inProgress.get(id) ||
      this.completed.get(id) ||
      this.failed.get(id) ||
      null
    );
  }

  getStats() {
    return {
      pending: this.pending.size,
      inProgress: this.inProgress.size,
      completed: this.completed.size,
      failed: this.failed.size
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

    this.emit('cleanup', {
      completed: this.completed.size,
      failed: this.failed.size
    });
  }
}

module.exports = DeliveryManager;
