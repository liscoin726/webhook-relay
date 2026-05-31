class PayloadTransformer {
  constructor(config = {}) {
    this.config = config;
    this.transformers = new Map();
    this._registerBuiltInTransformers();
  }

  _registerBuiltInTransformers() {
    this.register('json', (payload) => {
      if (typeof payload === 'string') {
        return JSON.parse(payload);
      }
      return payload;
    });

    this.register('xml', (payload) => {
      const xml2js = require('xml2js');
      const parser = new xml2js.Parser();
      return new Promise((resolve, reject) => {
        parser.parseString(payload, (err, result) => {
          if (err) reject(err);
          else resolve(result);
        });
      });
    });

    this.register('urlencoded', (payload) => {
      const params = new URLSearchParams(payload);
      const result = {};
      for (const [key, value] of params.entries()) {
        result[key] = value;
      }
      return result;
    });

    this.register('base64', (payload) => {
      return Buffer.from(payload, 'base64').toString('utf8');
    });

    this.register('flatten', (payload) => {
      return this._flatten(payload);
    });

    this.register('unflatten', (payload) => {
      return this._unflatten(payload);
    });
  }

  register(name, fn) {
    if (typeof fn !== 'function') {
      throw new TypeError('Transformer must be a function');
    }
    this.transformers.set(name, fn);
  }

  async transform(payload, transformerName) {
    const transformer = this.transformers.get(transformerName);
    if (!transformer) {
      throw new Error(`Transformer "${transformerName}" not found`);
    }
    return await transformer(payload);
  }

  async chain(payload, transformers) {
    let result = payload;
    for (const name of transformers) {
      result = await this.transform(result, name);
    }
    return result;
  }

  _flatten(obj, prefix = '', result = {}) {
    for (const key in obj) {
      const newKey = prefix ? `${prefix}.${key}` : key;
      if (typeof obj[key] === 'object' && obj[key] !== null && !Array.isArray(obj[key])) {
        this._flatten(obj[key], newKey, result);
      } else {
        result[newKey] = obj[key];
      }
    }
    return result;
  }

  _unflatten(obj) {
    const result = {};
    for (const key in obj) {
      const keys = key.split('.');
      let current = result;
      for (let i = 0; i < keys.length - 1; i++) {
        if (!current[keys[i]]) {
          current[keys[i]] = {};
        }
        current = current[keys[i]];
      }
      current[keys[keys.length - 1]] = obj[key];
    }
    return result;
  }

  middleware(transformerName) {
    return async (ctx) => {
      if (ctx.body) {
        ctx.body = await this.transform(ctx.body, transformerName);
      }
    };
  }
}

class DataMapper {
  constructor(config = {}) {
    this.config = config;
    this.mappings = new Map();
  }

  register(name, mapping) {
    this.mappings.set(name, mapping);
  }

  map(data, mappingName) {
    const mapping = this.mappings.get(mappingName);
    if (!mapping) {
      throw new Error(`Mapping "${mappingName}" not found`);
    }

    return this._applyMapping(data, mapping);
  }

  _applyMapping(data, mapping) {
    const result = {};

    for (const [targetKey, sourceKey] of Object.entries(mapping)) {
      if (typeof sourceKey === 'string') {
        result[targetKey] = this._getValue(data, sourceKey);
      } else if (typeof sourceKey === 'function') {
        result[targetKey] = sourceKey(data);
      } else if (typeof sourceKey === 'object') {
        result[targetKey] = this._applyMapping(data, sourceKey);
      }
    }

    return result;
  }

  _getValue(obj, path) {
    const keys = path.split('.');
    let current = obj;
    for (const key of keys) {
      if (current === null || current === undefined) {
        return undefined;
      }
      current = current[key];
    }
    return current;
  }

  middleware(mappingName) {
    return async (ctx) => {
      if (ctx.body) {
        ctx.body = this.map(ctx.body, mappingName);
      }
    };
  }
}

class TemplateEngine {
  constructor(config = {}) {
    this.config = config;
    this.templates = new Map();
  }

  register(name, template) {
    this.templates.set(name, template);
  }

  render(templateName, data) {
    const template = this.templates.get(templateName);
    if (!template) {
      throw new Error(`Template "${templateName}" not found`);
    }

    if (typeof template === 'string') {
      return this._renderString(template, data);
    } else if (typeof template === 'function') {
      return template(data);
    } else if (typeof template === 'object') {
      return this._renderObject(template, data);
    }

    return template;
  }

  _renderString(template, data) {
    return template.replace(/\{\{(\w+(?:\.\w+)*)\}\}/g, (match, path) => {
      const value = this._getValue(data, path);
      return value !== undefined ? value : match;
    });
  }

  _renderObject(template, data) {
    const result = {};
    for (const [key, value] of Object.entries(template)) {
      if (typeof value === 'string') {
        result[key] = this._renderString(value, data);
      } else if (typeof value === 'object') {
        result[key] = this._renderObject(value, data);
      } else {
        result[key] = value;
      }
    }
    return result;
  }

  _getValue(obj, path) {
    const keys = path.split('.');
    let current = obj;
    for (const key of keys) {
      if (current === null || current === undefined) {
        return undefined;
      }
      current = current[key];
    }
    return current;
  }

  middleware(templateName) {
    return async (ctx) => {
      if (ctx.body) {
        ctx.responseBody = this.render(templateName, ctx.body);
        ctx.handled = true;
      }
    };
  }
}

class SchemaValidator {
  constructor(config = {}) {
    this.config = config;
    this.schemas = new Map();
  }

  register(name, schema) {
    this.schemas.set(name, schema);
  }

  validate(data, schemaName) {
    const schema = this.schemas.get(schemaName);
    if (!schema) {
      throw new Error(`Schema "${schemaName}" not found`);
    }

    const errors = [];
    this._validateObject(data, schema, '', errors);

    return {
      valid: errors.length === 0,
      errors
    };
  }

  _validateObject(data, schema, path, errors) {
    for (const [key, rules] of Object.entries(schema)) {
      const fieldPath = path ? `${path}.${key}` : key;
      const value = data[key];

      if (rules.required && (value === undefined || value === null)) {
        errors.push({
          field: fieldPath,
          message: 'Field is required'
        });
        continue;
      }

      if (value === undefined || value === null) {
        continue;
      }

      if (rules.type) {
        const actualType = Array.isArray(value) ? 'array' : typeof value;
        if (actualType !== rules.type) {
          errors.push({
            field: fieldPath,
            message: `Expected type ${rules.type}, got ${actualType}`
          });
          continue;
        }
      }

      if (rules.type === 'string') {
        if (rules.minLength && value.length < rules.minLength) {
          errors.push({
            field: fieldPath,
            message: `Minimum length is ${rules.minLength}`
          });
        }
        if (rules.maxLength && value.length > rules.maxLength) {
          errors.push({
            field: fieldPath,
            message: `Maximum length is ${rules.maxLength}`
          });
        }
        if (rules.pattern && !new RegExp(rules.pattern).test(value)) {
          errors.push({
            field: fieldPath,
            message: `Does not match pattern ${rules.pattern}`
          });
        }
      }

      if (rules.type === 'number') {
        if (rules.min !== undefined && value < rules.min) {
          errors.push({
            field: fieldPath,
            message: `Minimum value is ${rules.min}`
          });
        }
        if (rules.max !== undefined && value > rules.max) {
          errors.push({
            field: fieldPath,
            message: `Maximum value is ${rules.max}`
          });
        }
      }

      if (rules.type === 'array') {
        if (rules.minItems && value.length < rules.minItems) {
          errors.push({
            field: fieldPath,
            message: `Minimum items is ${rules.minItems}`
          });
        }
        if (rules.maxItems && value.length > rules.maxItems) {
          errors.push({
            field: fieldPath,
            message: `Maximum items is ${rules.maxItems}`
          });
        }
      }

      if (rules.enum && !rules.enum.includes(value)) {
        errors.push({
          field: fieldPath,
          message: `Value must be one of: ${rules.enum.join(', ')}`
        });
      }

      if (rules.custom && typeof rules.custom === 'function') {
        const customResult = rules.custom(value);
        if (customResult !== true) {
          errors.push({
            field: fieldPath,
            message: customResult || 'Custom validation failed'
          });
        }
      }

      if (rules.type === 'object' && rules.properties) {
        this._validateObject(value, rules.properties, fieldPath, errors);
      }
    }
  }

  middleware(schemaName) {
    return async (ctx) => {
      if (ctx.body) {
        const result = this.validate(ctx.body, schemaName);
        if (!result.valid) {
          ctx.status = 400;
          ctx.responseBody = {
            error: 'Validation failed',
            errors: result.errors
          };
          ctx.handled = true;
        }
      }
    };
  }
}

module.exports = {
  PayloadTransformer,
  DataMapper,
  TemplateEngine,
  SchemaValidator
};
