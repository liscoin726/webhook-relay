const { EventEmitter } = require('events');

class PriorityQueue extends EventEmitter {
  constructor(config = {}) {
    super();
    this.config = {
      maxSize: config.maxSize || Infinity,
      comparator: config.comparator || ((a, b) => b.priority - a.priority),
      ...config
    };

    this.items = [];
    this.size = 0;
  }

  enqueue(item, priority = 0) {
    if (this.size >= this.config.maxSize) {
      throw new Error('Queue is full');
    }

    const entry = {
      item,
      priority,
      timestamp: Date.now()
    };

    this.items.push(entry);
    this.items.sort(this.config.comparator);
    this.size++;

    this.emit('enqueue', entry);
    return this.size;
  }

  dequeue() {
    if (this.size === 0) {
      return null;
    }

    const entry = this.items.shift();
    this.size--;

    this.emit('dequeue', entry);
    return entry.item;
  }

  peek() {
    return this.size > 0 ? this.items[0].item : null;
  }

  clear() {
    this.items = [];
    this.size = 0;
    this.emit('clear');
  }

  toArray() {
    return this.items.map(entry => entry.item);
  }

  getSize() {
    return this.size;
  }

  isEmpty() {
    return this.size === 0;
  }

  isFull() {
    return this.size >= this.config.maxSize;
  }
}

class CircularQueue extends EventEmitter {
  constructor(config = {}) {
    super();
    this.config = {
      maxSize: config.maxSize || 1000,
      ...config
    };

    this.items = new Array(this.config.maxSize);
    this.head = 0;
    this.tail = 0;
    this.size = 0;
  }

  enqueue(item) {
    if (this.isFull()) {
      this.dequeue();
    }

    this.items[this.tail] = item;
    this.tail = (this.tail + 1) % this.config.maxSize;
    this.size++;

    this.emit('enqueue', item);
    return this.size;
  }

  dequeue() {
    if (this.isEmpty()) {
      return null;
    }

    const item = this.items[this.head];
    this.items[this.head] = null;
    this.head = (this.head + 1) % this.config.maxSize;
    this.size--;

    this.emit('dequeue', item);
    return item;
  }

  peek() {
    return this.isEmpty() ? null : this.items[this.head];
  }

  clear() {
    this.items = new Array(this.config.maxSize);
    this.head = 0;
    this.tail = 0;
    this.size = 0;
    this.emit('clear');
  }

  toArray() {
    const result = [];
    let index = this.head;
    for (let i = 0; i < this.size; i++) {
      result.push(this.items[index]);
      index = (index + 1) % this.config.maxSize;
    }
    return result;
  }

  getSize() {
    return this.size;
  }

  isEmpty() {
    return this.size === 0;
  }

  isFull() {
    return this.size >= this.config.maxSize;
  }
}

class DelayQueue extends EventEmitter {
  constructor(config = {}) {
    super();
    this.config = {
      maxSize: config.maxSize || Infinity,
      ...config
    };

    this.items = [];
    this.size = 0;
    this.timer = null;
  }

  enqueue(item, delay) {
    if (this.size >= this.config.maxSize) {
      throw new Error('Queue is full');
    }

    const entry = {
      item,
      delay,
      executeAt: Date.now() + delay,
      timestamp: Date.now()
    };

    this.items.push(entry);
    this.items.sort((a, b) => a.executeAt - b.executeAt);
    this.size++;

    this.emit('enqueue', entry);
    this._scheduleNext();

    return this.size;
  }

  _scheduleNext() {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }

    if (this.size === 0) {
      return;
    }

    const next = this.items[0];
    const delay = Math.max(0, next.executeAt - Date.now());

    this.timer = setTimeout(() => {
      const entry = this.items.shift();
      this.size--;
      this.emit('ready', entry.item);
      this._scheduleNext();
    }, delay);
  }

  dequeue() {
    if (this.size === 0) {
      return null;
    }

    const now = Date.now();
    if (this.items[0].executeAt > now) {
      return null;
    }

    const entry = this.items.shift();
    this.size--;

    this.emit('dequeue', entry);
    this._scheduleNext();

    return entry.item;
  }

  peek() {
    return this.size > 0 ? this.items[0].item : null;
  }

  clear() {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }

    this.items = [];
    this.size = 0;
    this.emit('clear');
  }

  toArray() {
    return this.items.map(entry => entry.item);
  }

  getSize() {
    return this.size;
  }

  isEmpty() {
    return this.size === 0;
  }

  isFull() {
    return this.size >= this.config.maxSize;
  }

  destroy() {
    this.clear();
  }
}

class BatchQueue extends EventEmitter {
  constructor(config = {}) {
    super();
    this.config = {
      batchSize: config.batchSize || 10,
      batchTimeout: config.batchTimeout || 5000,
      maxSize: config.maxSize || Infinity,
      ...config
    };

    this.items = [];
    this.size = 0;
    this.timer = null;
  }

  enqueue(item) {
    if (this.size >= this.config.maxSize) {
      throw new Error('Queue is full');
    }

    this.items.push(item);
    this.size++;

    this.emit('enqueue', item);

    if (this.size >= this.config.batchSize) {
      this._flush();
    } else if (!this.timer) {
      this.timer = setTimeout(() => this._flush(), this.config.batchTimeout);
    }

    return this.size;
  }

  _flush() {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }

    if (this.size === 0) {
      return;
    }

    const batch = this.items.splice(0, this.config.batchSize);
    this.size -= batch.length;

    this.emit('batch', batch);

    if (this.size > 0) {
      this.timer = setTimeout(() => this._flush(), this.config.batchTimeout);
    }
  }

  flush() {
    this._flush();
  }

  clear() {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }

    this.items = [];
    this.size = 0;
    this.emit('clear');
  }

  toArray() {
    return [...this.items];
  }

  getSize() {
    return this.size;
  }

  isEmpty() {
    return this.size === 0;
  }

  isFull() {
    return this.size >= this.config.maxSize;
  }

  destroy() {
    this.clear();
  }
}

class WorkQueue extends EventEmitter {
  constructor(config = {}) {
    super();
    this.config = {
      concurrency: config.concurrency || 10,
      maxSize: config.maxSize || Infinity,
      ...config
    };

    this.items = [];
    this.size = 0;
    this.active = 0;
    this.paused = false;
  }

  enqueue(item, handler) {
    if (this.size >= this.config.maxSize) {
      throw new Error('Queue is full');
    }

    const entry = {
      item,
      handler,
      timestamp: Date.now()
    };

    this.items.push(entry);
    this.size++;

    this.emit('enqueue', entry);

    if (!this.paused) {
      setImmediate(() => this._process());
    }

    return this.size;
  }

  async _process() {
    while (!this.paused && this.active < this.config.concurrency && this.size > 0) {
      const entry = this.items.shift();
      this.size--;
      this.active++;

      this._processItem(entry).finally(() => {
        this.active--;
        if (!this.paused && this.size > 0) {
          setImmediate(() => this._process());
        }
      });
    }
  }

  async _processItem(entry) {
    this.emit('processing', entry);

    try {
      const result = await entry.handler(entry.item);
      this.emit('completed', { entry, result });
    } catch (error) {
      this.emit('failed', { entry, error });
    }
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
    this.items = [];
    this.size = 0;
    this.emit('clear');
  }

  toArray() {
    return this.items.map(entry => entry.item);
  }

  getSize() {
    return this.size;
  }

  getActive() {
    return this.active;
  }

  isEmpty() {
    return this.size === 0;
  }

  isFull() {
    return this.size >= this.config.maxSize;
  }

  getStats() {
    return {
      size: this.size,
      active: this.active,
      paused: this.paused,
      concurrency: this.config.concurrency
    };
  }
}

module.exports = {
  PriorityQueue,
  CircularQueue,
  DelayQueue,
  BatchQueue,
  WorkQueue
};
