const crypto = require('crypto');

class SignatureValidator {
  constructor(config = {}) {
    this.algorithms = {
      'sha256': 'sha256',
      'sha1': 'sha1',
      'sha512': 'sha512',
      'md5': 'md5'
    };
    this.config = config;
  }

  validate(payload, signature, secret, algorithm = 'sha256') {
    if (!signature || !secret) {
      return false;
    }

    const expected = this.generate(payload, secret, algorithm);
    return this.secureCompare(signature, expected);
  }

  generate(payload, secret, algorithm = 'sha256') {
    const alg = this.algorithms[algorithm];
    if (!alg) {
      throw new Error(`Unsupported algorithm: ${algorithm}`);
    }

    const hmac = crypto.createHmac(alg, secret);
    hmac.update(payload);
    return hmac.digest('hex');
  }

  secureCompare(a, b) {
    if (typeof a !== 'string' || typeof b !== 'string') {
      return false;
    }

    if (a.length !== b.length) {
      return false;
    }

    return crypto.timingSafeEqual(
      Buffer.from(a, 'utf8'),
      Buffer.from(b, 'utf8')
    );
  }

  validateGithub(payload, signature, secret) {
    if (!signature || !signature.startsWith('sha256=')) {
      return false;
    }

    const sig = signature.substring(7);
    const expected = this.generate(payload, secret, 'sha256');
    return this.secureCompare(sig, expected);
  }

  validateStripe(payload, signature, secret) {
    const parts = signature.split(',');
    const timestamp = parts.find(p => p.startsWith('t='))?.substring(2);
    const sigs = parts.filter(p => p.startsWith('v1='));

    if (!timestamp || sigs.length === 0) {
      return false;
    }

    const signedPayload = `${timestamp}.${payload}`;
    const expected = this.generate(signedPayload, secret, 'sha256');

    for (const sig of sigs) {
      const sigValue = sig.substring(3);
      if (this.secureCompare(sigValue, expected)) {
        const age = Date.now() - parseInt(timestamp) * 1000;
        return age < 300000;
      }
    }

    return false;
  }

  validateSlack(payload, signature, secret, timestamp) {
    const age = Date.now() / 1000 - parseInt(timestamp);
    if (Math.abs(age) > 300) {
      return false;
    }

    const signedPayload = `v0:${timestamp}:${payload}`;
    const expected = 'v0=' + this.generate(signedPayload, secret, 'sha256');
    return this.secureCompare(signature, expected);
  }

  validateTwilio(url, params, signature, secret) {
    const data = Object.keys(params)
      .sort()
      .map(key => `${key}${params[key]}`)
      .join('');

    const payload = url + data;
    const expected = crypto
      .createHmac('sha1', secret)
      .update(Buffer.from(payload, 'utf-8'))
      .digest('base64');

    return this.secureCompare(signature, expected);
  }

  validateShopify(payload, signature, secret) {
    const expected = crypto
      .createHmac('sha256', secret)
      .update(payload, 'utf8')
      .digest('base64');

    return this.secureCompare(signature, expected);
  }

  middleware(options = {}) {
    const {
      secret = this.config.secret,
      algorithm = 'sha256',
      header = 'x-webhook-signature',
      provider = null
    } = options;

    return async (ctx) => {
      if (!secret) {
        ctx.status = 500;
        ctx.responseBody = { error: 'Signature validation not configured' };
        ctx.handled = true;
        return;
      }

      const signature = ctx.headers[header.toLowerCase()];
      if (!signature) {
        ctx.status = 401;
        ctx.responseBody = { error: 'Missing signature' };
        ctx.handled = true;
        return;
      }

      const payload = ctx.body ? JSON.stringify(ctx.body) : '';
      let valid = false;

      if (provider === 'github') {
        valid = this.validateGithub(payload, signature, secret);
      } else if (provider === 'stripe') {
        valid = this.validateStripe(payload, signature, secret);
      } else if (provider === 'slack') {
        const timestamp = ctx.headers['x-slack-request-timestamp'];
        valid = this.validateSlack(payload, signature, secret, timestamp);
      } else if (provider === 'shopify') {
        valid = this.validateShopify(payload, signature, secret);
      } else {
        valid = this.validate(payload, signature, secret, algorithm);
      }

      if (!valid) {
        ctx.status = 401;
        ctx.responseBody = { error: 'Invalid signature' };
        ctx.handled = true;
        return;
      }

      ctx.metadata.signatureValid = true;
    };
  }
}

module.exports = SignatureValidator;
