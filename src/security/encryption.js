const crypto = require('crypto');

class Encryptor {
  constructor(config = {}) {
    this.config = {
      algorithm: config.algorithm || 'aes-256-gcm',
      keyLength: config.keyLength || 32,
      ivLength: config.ivLength || 16,
      tagLength: config.tagLength || 16,
      ...config
    };

    if (config.key) {
      this.key = Buffer.from(config.key, 'hex');
    } else {
      this.key = crypto.randomBytes(this.config.keyLength);
    }
  }

  encrypt(data) {
    const iv = crypto.randomBytes(this.config.ivLength);
    const cipher = crypto.createCipheriv(this.config.algorithm, this.key, iv);

    const input = typeof data === 'string' ? data : JSON.stringify(data);
    let encrypted = cipher.update(input, 'utf8', 'hex');
    encrypted += cipher.final('hex');

    const tag = cipher.getAuthTag();

    return {
      encrypted,
      iv: iv.toString('hex'),
      tag: tag.toString('hex')
    };
  }

  decrypt(encrypted, iv, tag) {
    const decipher = crypto.createDecipheriv(
      this.config.algorithm,
      this.key,
      Buffer.from(iv, 'hex')
    );

    decipher.setAuthTag(Buffer.from(tag, 'hex'));

    let decrypted = decipher.update(encrypted, 'hex', 'utf8');
    decrypted += decipher.final('utf8');

    try {
      return JSON.parse(decrypted);
    } catch (e) {
      return decrypted;
    }
  }

  encryptString(str) {
    const result = this.encrypt(str);
    return `${result.encrypted}:${result.iv}:${result.tag}`;
  }

  decryptString(str) {
    const [encrypted, iv, tag] = str.split(':');
    return this.decrypt(encrypted, iv, tag);
  }

  getKey() {
    return this.key.toString('hex');
  }

  rotateKey(newKey) {
    this.key = Buffer.from(newKey, 'hex');
  }
}

class HashGenerator {
  constructor(config = {}) {
    this.config = {
      algorithm: config.algorithm || 'sha256',
      encoding: config.encoding || 'hex',
      ...config
    };
  }

  hash(data) {
    const input = typeof data === 'string' ? data : JSON.stringify(data);
    return crypto
      .createHash(this.config.algorithm)
      .update(input)
      .digest(this.config.encoding);
  }

  verify(data, hash) {
    return this.hash(data) === hash;
  }

  hmac(data, secret) {
    const input = typeof data === 'string' ? data : JSON.stringify(data);
    return crypto
      .createHmac(this.config.algorithm, secret)
      .update(input)
      .digest(this.config.encoding);
  }

  verifyHmac(data, secret, signature) {
    return this.hmac(data, secret) === signature;
  }
}

class PasswordHasher {
  constructor(config = {}) {
    this.config = {
      iterations: config.iterations || 100000,
      keyLength: config.keyLength || 64,
      digest: config.digest || 'sha512',
      ...config
    };
  }

  hash(password, salt) {
    if (!salt) {
      salt = crypto.randomBytes(16).toString('hex');
    }

    const hash = crypto.pbkdf2Sync(
      password,
      salt,
      this.config.iterations,
      this.config.keyLength,
      this.config.digest
    );

    return {
      hash: hash.toString('hex'),
      salt
    };
  }

  verify(password, hash, salt) {
    const result = this.hash(password, salt);
    return result.hash === hash;
  }

  hashString(password) {
    const result = this.hash(password);
    return `${result.hash}:${result.salt}`;
  }

  verifyString(password, hashString) {
    const [hash, salt] = hashString.split(':');
    return this.verify(password, hash, salt);
  }
}

class TokenGenerator {
  constructor(config = {}) {
    this.config = {
      length: config.length || 32,
      encoding: config.encoding || 'hex',
      ...config
    };
  }

  generate() {
    return crypto.randomBytes(this.config.length).toString(this.config.encoding);
  }

  generateNumeric(length = 6) {
    const max = Math.pow(10, length);
    const num = crypto.randomInt(0, max);
    return num.toString().padStart(length, '0');
  }

  generateAlphanumeric(length = 16) {
    const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
    let result = '';
    const bytes = crypto.randomBytes(length);

    for (let i = 0; i < length; i++) {
      result += chars[bytes[i] % chars.length];
    }

    return result;
  }

  generateUUID() {
    return crypto.randomUUID();
  }
}

class SecureStorage {
  constructor(config = {}) {
    this.encryptor = new Encryptor(config);
    this.store = new Map();
  }

  set(key, value) {
    const encrypted = this.encryptor.encrypt(value);
    this.store.set(key, encrypted);
  }

  get(key) {
    const encrypted = this.store.get(key);
    if (!encrypted) {
      return null;
    }

    return this.encryptor.decrypt(encrypted.encrypted, encrypted.iv, encrypted.tag);
  }

  has(key) {
    return this.store.has(key);
  }

  delete(key) {
    return this.store.delete(key);
  }

  clear() {
    this.store.clear();
  }

  keys() {
    return Array.from(this.store.keys());
  }

  size() {
    return this.store.size;
  }
}

class DataMasker {
  constructor(config = {}) {
    this.config = {
      maskChar: config.maskChar || '*',
      patterns: config.patterns || {
        email: /([^@]{2})[^@]*(@)/,
        phone: /(\d{3})\d{4}(\d{3})/,
        ssn: /(\d{3})\d{2}(\d{4})/,
        creditCard: /(\d{4})\d{8}(\d{4})/
      },
      ...config
    };
  }

  mask(data, type) {
    if (typeof data !== 'string') {
      return data;
    }

    const pattern = this.config.patterns[type];
    if (!pattern) {
      return this._maskDefault(data);
    }

    return data.replace(pattern, (match, ...groups) => {
      let result = '';
      for (let i = 0; i < groups.length - 2; i++) {
        if (i % 2 === 0) {
          result += groups[i];
        } else {
          result += this.config.maskChar.repeat(groups[i].length);
        }
      }
      return result;
    });
  }

  _maskDefault(data) {
    if (data.length <= 4) {
      return this.config.maskChar.repeat(data.length);
    }

    const visible = 2;
    const masked = data.length - visible * 2;
    return data.substring(0, visible) +
           this.config.maskChar.repeat(masked) +
           data.substring(data.length - visible);
  }

  maskObject(obj, fields) {
    const result = { ...obj };

    for (const field of fields) {
      if (field in result) {
        result[field] = this._maskDefault(String(result[field]));
      }
    }

    return result;
  }
}

class KeyRotation {
  constructor(config = {}) {
    this.config = {
      rotationInterval: config.rotationInterval || 86400000,
      maxKeys: config.maxKeys || 5,
      ...config
    };

    this.keys = [];
    this.currentKey = null;
    this.timer = null;

    this._generateKey();

    if (this.config.autoRotate) {
      this.startAutoRotation();
    }
  }

  _generateKey() {
    const key = crypto.randomBytes(32).toString('hex');
    this.keys.unshift({
      key,
      createdAt: Date.now(),
      active: true
    });

    if (this.currentKey) {
      this.currentKey.active = false;
    }

    this.currentKey = this.keys[0];

    if (this.keys.length > this.config.maxKeys) {
      this.keys.pop();
    }
  }

  rotate() {
    this._generateKey();
    return this.currentKey.key;
  }

  getCurrentKey() {
    return this.currentKey.key;
  }

  getKey(index = 0) {
    return this.keys[index]?.key || null;
  }

  getAllKeys() {
    return this.keys.map(k => k.key);
  }

  startAutoRotation() {
    if (this.timer) {
      return;
    }

    this.timer = setInterval(() => {
      this.rotate();
    }, this.config.rotationInterval);
  }

  stopAutoRotation() {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }
}

module.exports = {
  Encryptor,
  HashGenerator,
  PasswordHasher,
  TokenGenerator,
  SecureStorage,
  DataMasker,
  KeyRotation
};
