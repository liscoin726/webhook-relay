const fs = require('fs');
const path = require('path');
const { EventEmitter } = require('events');

class Logger extends EventEmitter {
  constructor(config = {}) {
    super();
    this.config = {
      level: config.level || 'info',
      format: config.format || 'text',
      output: config.output || 'console',
      file: config.file || './logs/app.log',
      maxSize: config.maxSize || 10 * 1024 * 1024,
      maxFiles: config.maxFiles || 5,
      timestamp: config.timestamp !== false,
      ...config
    };

    this.levels = {
      error: 0,
      warn: 1,
      info: 2,
      debug: 3,
      trace: 4
    };

    this.currentLevel = this.levels[this.config.level] || 2;
    this.stream = null;

    if (this.config.output === 'file') {
      this._initFileStream();
    }
  }

  _initFileStream() {
    const dir = path.dirname(this.config.file);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }

    this.stream = fs.createWriteStream(this.config.file, { flags: 'a' });
    this._checkRotation();
  }

  _checkRotation() {
    if (!this.config.file) return;

    try {
      const stats = fs.statSync(this.config.file);
      if (stats.size >= this.config.maxSize) {
        this._rotate();
      }
    } catch (error) {
      // File doesn't exist yet
    }
  }

  _rotate() {
    if (this.stream) {
      this.stream.end();
    }

    for (let i = this.config.maxFiles - 1; i > 0; i--) {
      const oldFile = `${this.config.file}.${i}`;
      const newFile = `${this.config.file}.${i + 1}`;

      if (fs.existsSync(oldFile)) {
        if (i === this.config.maxFiles - 1) {
          fs.unlinkSync(oldFile);
        } else {
          fs.renameSync(oldFile, newFile);
        }
      }
    }

    if (fs.existsSync(this.config.file)) {
      fs.renameSync(this.config.file, `${this.config.file}.1`);
    }

    this._initFileStream();
    this.emit('rotated');
  }

  log(level, message, meta = {}) {
    const levelValue = this.levels[level];
    if (levelValue === undefined || levelValue > this.currentLevel) {
      return;
    }

    const entry = this._createEntry(level, message, meta);
    this._write(entry);
    this.emit('log', entry);
  }

  error(message, meta) {
    this.log('error', message, meta);
  }

  warn(message, meta) {
    this.log('warn', message, meta);
  }

  info(message, meta) {
    this.log('info', message, meta);
  }

  debug(message, meta) {
    this.log('debug', message, meta);
  }

  trace(message, meta) {
    this.log('trace', message, meta);
  }

  _createEntry(level, message, meta) {
    const entry = {
      level,
      message,
      meta,
      timestamp: this.config.timestamp ? new Date().toISOString() : null
    };

    return entry;
  }

  _write(entry) {
    const formatted = this._format(entry);

    if (this.config.output === 'console') {
      console.log(formatted);
    } else if (this.config.output === 'file' && this.stream) {
      this.stream.write(formatted + '\n');
      this._checkRotation();
    } else if (this.config.output === 'both') {
      console.log(formatted);
      if (this.stream) {
        this.stream.write(formatted + '\n');
        this._checkRotation();
      }
    }
  }

  _format(entry) {
    if (this.config.format === 'json') {
      return JSON.stringify(entry);
    }

    let formatted = '';

    if (entry.timestamp) {
      formatted += `[${entry.timestamp}] `;
    }

    formatted += `${entry.level.toUpperCase()}: ${entry.message}`;

    if (Object.keys(entry.meta).length > 0) {
      formatted += ` ${JSON.stringify(entry.meta)}`;
    }

    return formatted;
  }

  setLevel(level) {
    if (this.levels[level] !== undefined) {
      this.config.level = level;
      this.currentLevel = this.levels[level];
      this.emit('level-changed', level);
    }
  }

  middleware() {
    return async (ctx) => {
      const start = Date.now();

      ctx.res.on('finish', () => {
        const duration = Date.now() - start;
        const level = ctx.res.statusCode >= 500 ? 'error' : 'info';

        this.log(level, 'HTTP Request', {
          method: ctx.method,
          url: ctx.url,
          status: ctx.res.statusCode,
          duration,
          ip: ctx.ip
        });
      });
    };
  }

  close() {
    if (this.stream) {
      this.stream.end();
      this.stream = null;
    }
  }
}

class StructuredLogger extends Logger {
  constructor(config = {}) {
    super({
      format: 'json',
      ...config
    });

    this.context = config.context || {};
  }

  setContext(key, value) {
    this.context[key] = value;
  }

  clearContext(key) {
    if (key) {
      delete this.context[key];
    } else {
      this.context = {};
    }
  }

  _createEntry(level, message, meta) {
    return {
      level,
      message,
      ...this.context,
      ...meta,
      timestamp: this.config.timestamp ? new Date().toISOString() : null
    };
  }
}

class MultiLogger extends EventEmitter {
  constructor(config = {}) {
    super();
    this.loggers = [];
  }

  add(logger) {
    this.loggers.push(logger);
    return this;
  }

  log(level, message, meta) {
    for (const logger of this.loggers) {
      logger.log(level, message, meta);
    }
  }

  error(message, meta) {
    this.log('error', message, meta);
  }

  warn(message, meta) {
    this.log('warn', message, meta);
  }

  info(message, meta) {
    this.log('info', message, meta);
  }

  debug(message, meta) {
    this.log('debug', message, meta);
  }

  trace(message, meta) {
    this.log('trace', message, meta);
  }

  middleware() {
    return async (ctx) => {
      const start = Date.now();

      ctx.res.on('finish', () => {
        const duration = Date.now() - start;
        const level = ctx.res.statusCode >= 500 ? 'error' : 'info';

        this.log(level, 'HTTP Request', {
          method: ctx.method,
          url: ctx.url,
          status: ctx.res.statusCode,
          duration,
          ip: ctx.ip
        });
      });
    };
  }

  close() {
    for (const logger of this.loggers) {
      if (logger.close) {
        logger.close();
      }
    }
  }
}

class BufferedLogger extends Logger {
  constructor(config = {}) {
    super(config);
    this.config.bufferSize = config.bufferSize || 100;
    this.config.flushInterval = config.flushInterval || 5000;

    this.buffer = [];
    this.timer = setInterval(() => this.flush(), this.config.flushInterval);
  }

  _write(entry) {
    this.buffer.push(entry);

    if (this.buffer.length >= this.config.bufferSize) {
      this.flush();
    }
  }

  flush() {
    if (this.buffer.length === 0) {
      return;
    }

    const entries = this.buffer.splice(0);

    for (const entry of entries) {
      const formatted = this._format(entry);

      if (this.config.output === 'console') {
        console.log(formatted);
      } else if (this.config.output === 'file' && this.stream) {
        this.stream.write(formatted + '\n');
      } else if (this.config.output === 'both') {
        console.log(formatted);
        if (this.stream) {
          this.stream.write(formatted + '\n');
        }
      }
    }

    if (this.stream) {
      this._checkRotation();
    }

    this.emit('flushed', entries.length);
  }

  close() {
    this.flush();
    clearInterval(this.timer);
    super.close();
  }
}

module.exports = {
  Logger,
  StructuredLogger,
  MultiLogger,
  BufferedLogger
};
