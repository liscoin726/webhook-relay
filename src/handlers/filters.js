class FilterChain {
  constructor(config = {}) {
    this.config = config;
    this.filters = [];
  }

  add(filter) {
    if (typeof filter !== 'function') {
      throw new TypeError('Filter must be a function');
    }
    this.filters.push(filter);
    return this;
  }

  async execute(data) {
    for (const filter of this.filters) {
      const result = await filter(data);
      if (result === false) {
        return false;
      }
    }
    return true;
  }

  middleware() {
    return async (ctx) => {
      const passed = await this.execute(ctx.body);
      if (!passed) {
        ctx.status = 403;
        ctx.responseBody = { error: 'Request filtered' };
        ctx.handled = true;
      }
    };
  }
}

class ContentFilter {
  constructor(config = {}) {
    this.config = {
      blacklist: config.blacklist || [],
      whitelist: config.whitelist || [],
      patterns: config.patterns || [],
      ...config
    };
  }

  filter(data) {
    const content = JSON.stringify(data).toLowerCase();

    for (const word of this.config.blacklist) {
      if (content.includes(word.toLowerCase())) {
        return false;
      }
    }

    if (this.config.whitelist.length > 0) {
      let found = false;
      for (const word of this.config.whitelist) {
        if (content.includes(word.toLowerCase())) {
          found = true;
          break;
        }
      }
      if (!found) {
        return false;
      }
    }

    for (const pattern of this.config.patterns) {
      const regex = new RegExp(pattern, 'i');
      if (regex.test(content)) {
        return false;
      }
    }

    return true;
  }

  middleware() {
    return async (ctx) => {
      if (ctx.body && !this.filter(ctx.body)) {
        ctx.status = 403;
        ctx.responseBody = { error: 'Content filtered' };
        ctx.handled = true;
      }
    };
  }
}

class SizeFilter {
  constructor(config = {}) {
    this.config = {
      minSize: config.minSize || 0,
      maxSize: config.maxSize || Infinity,
      ...config
    };
  }

  filter(data) {
    const size = JSON.stringify(data).length;
    return size >= this.config.minSize && size <= this.config.maxSize;
  }

  middleware() {
    return async (ctx) => {
      if (ctx.body && !this.filter(ctx.body)) {
        ctx.status = 413;
        ctx.responseBody = { error: 'Payload size out of range' };
        ctx.handled = true;
      }
    };
  }
}

class FieldFilter {
  constructor(config = {}) {
    this.config = {
      required: config.required || [],
      forbidden: config.forbidden || [],
      allowed: config.allowed || null,
      ...config
    };
  }

  filter(data) {
    if (!data || typeof data !== 'object') {
      return false;
    }

    for (const field of this.config.required) {
      if (!(field in data)) {
        return false;
      }
    }

    for (const field of this.config.forbidden) {
      if (field in data) {
        return false;
      }
    }

    if (this.config.allowed !== null) {
      for (const field in data) {
        if (!this.config.allowed.includes(field)) {
          return false;
        }
      }
    }

    return true;
  }

  middleware() {
    return async (ctx) => {
      if (ctx.body && !this.filter(ctx.body)) {
        ctx.status = 400;
        ctx.responseBody = { error: 'Invalid fields' };
        ctx.handled = true;
      }
    };
  }
}

class TypeFilter {
  constructor(config = {}) {
    this.config = {
      types: config.types || {},
      strict: config.strict || false,
      ...config
    };
  }

  filter(data) {
    if (!data || typeof data !== 'object') {
      return false;
    }

    for (const [field, expectedType] of Object.entries(this.config.types)) {
      if (!(field in data)) {
        if (this.config.strict) {
          return false;
        }
        continue;
      }

      const value = data[field];
      const actualType = Array.isArray(value) ? 'array' : typeof value;

      if (actualType !== expectedType) {
        return false;
      }
    }

    return true;
  }

  middleware() {
    return async (ctx) => {
      if (ctx.body && !this.filter(ctx.body)) {
        ctx.status = 400;
        ctx.responseBody = { error: 'Invalid types' };
        ctx.handled = true;
      }
    };
  }
}

class RangeFilter {
  constructor(config = {}) {
    this.config = {
      ranges: config.ranges || {},
      ...config
    };
  }

  filter(data) {
    if (!data || typeof data !== 'object') {
      return false;
    }

    for (const [field, range] of Object.entries(this.config.ranges)) {
      if (!(field in data)) {
        continue;
      }

      const value = data[field];

      if (typeof value === 'number') {
        if (range.min !== undefined && value < range.min) {
          return false;
        }
        if (range.max !== undefined && value > range.max) {
          return false;
        }
      } else if (typeof value === 'string') {
        if (range.minLength !== undefined && value.length < range.minLength) {
          return false;
        }
        if (range.maxLength !== undefined && value.length > range.maxLength) {
          return false;
        }
      } else if (Array.isArray(value)) {
        if (range.minItems !== undefined && value.length < range.minItems) {
          return false;
        }
        if (range.maxItems !== undefined && value.length > range.maxItems) {
          return false;
        }
      }
    }

    return true;
  }

  middleware() {
    return async (ctx) => {
      if (ctx.body && !this.filter(ctx.body)) {
        ctx.status = 400;
        ctx.responseBody = { error: 'Values out of range' };
        ctx.handled = true;
      }
    };
  }
}

class PatternFilter {
  constructor(config = {}) {
    this.config = {
      patterns: config.patterns || {},
      ...config
    };
  }

  filter(data) {
    if (!data || typeof data !== 'object') {
      return false;
    }

    for (const [field, pattern] of Object.entries(this.config.patterns)) {
      if (!(field in data)) {
        continue;
      }

      const value = data[field];
      if (typeof value !== 'string') {
        return false;
      }

      const regex = new RegExp(pattern);
      if (!regex.test(value)) {
        return false;
      }
    }

    return true;
  }

  middleware() {
    return async (ctx) => {
      if (ctx.body && !this.filter(ctx.body)) {
        ctx.status = 400;
        ctx.responseBody = { error: 'Pattern validation failed' };
        ctx.handled = true;
      }
    };
  }
}

class DuplicateFilter {
  constructor(config = {}) {
    this.config = {
      window: config.window || 60000,
      keyGenerator: config.keyGenerator || ((data) => JSON.stringify(data)),
      ...config
    };

    this.seen = new Map();
    this.cleanupInterval = setInterval(() => this._cleanup(), this.config.window);
  }

  filter(data) {
    const key = this.config.keyGenerator(data);
    const now = Date.now();

    if (this.seen.has(key)) {
      const timestamp = this.seen.get(key);
      if (now - timestamp < this.config.window) {
        return false;
      }
    }

    this.seen.set(key, now);
    return true;
  }

  _cleanup() {
    const now = Date.now();
    const cutoff = now - this.config.window;

    for (const [key, timestamp] of this.seen.entries()) {
      if (timestamp < cutoff) {
        this.seen.delete(key);
      }
    }
  }

  middleware() {
    return async (ctx) => {
      if (ctx.body && !this.filter(ctx.body)) {
        ctx.status = 409;
        ctx.responseBody = { error: 'Duplicate request' };
        ctx.handled = true;
      }
    };
  }

  destroy() {
    clearInterval(this.cleanupInterval);
    this.seen.clear();
  }
}

class ConditionalFilter {
  constructor(config = {}) {
    this.config = {
      conditions: config.conditions || [],
      ...config
    };
  }

  filter(data) {
    for (const condition of this.config.conditions) {
      const { field, operator, value } = condition;

      if (!(field in data)) {
        return false;
      }

      const fieldValue = data[field];

      switch (operator) {
        case 'eq':
          if (fieldValue !== value) return false;
          break;
        case 'ne':
          if (fieldValue === value) return false;
          break;
        case 'gt':
          if (fieldValue <= value) return false;
          break;
        case 'gte':
          if (fieldValue < value) return false;
          break;
        case 'lt':
          if (fieldValue >= value) return false;
          break;
        case 'lte':
          if (fieldValue > value) return false;
          break;
        case 'in':
          if (!value.includes(fieldValue)) return false;
          break;
        case 'nin':
          if (value.includes(fieldValue)) return false;
          break;
        case 'contains':
          if (!fieldValue.includes(value)) return false;
          break;
        case 'startsWith':
          if (!fieldValue.startsWith(value)) return false;
          break;
        case 'endsWith':
          if (!fieldValue.endsWith(value)) return false;
          break;
        default:
          return false;
      }
    }

    return true;
  }

  middleware() {
    return async (ctx) => {
      if (ctx.body && !this.filter(ctx.body)) {
        ctx.status = 403;
        ctx.responseBody = { error: 'Conditions not met' };
        ctx.handled = true;
      }
    };
  }
}

module.exports = {
  FilterChain,
  ContentFilter,
  SizeFilter,
  FieldFilter,
  TypeFilter,
  RangeFilter,
  PatternFilter,
  DuplicateFilter,
  ConditionalFilter
};
