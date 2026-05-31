function createGithubHandler(config = {}) {
  const { secret, events = [] } = config;

  return async (ctx) => {
    const event = ctx.headers['x-github-event'];
    const signature = ctx.headers['x-hub-signature-256'];

    if (events.length > 0 && !events.includes(event)) {
      ctx.status = 200;
      ctx.responseBody = { message: 'Event ignored' };
      return;
    }

    if (secret) {
      const crypto = require('crypto');
      const payload = ctx.rawBody || JSON.stringify(ctx.body);
      const hmac = crypto.createHmac('sha256', secret);
      hmac.update(payload);
      const expected = 'sha256=' + hmac.digest('hex');

      if (signature !== expected) {
        ctx.status = 401;
        ctx.responseBody = { error: 'Invalid signature' };
        return;
      }
    }

    ctx.metadata.provider = 'github';
    ctx.metadata.event = event;
    ctx.metadata.delivery = ctx.headers['x-github-delivery'];
  };
}

function createStripeHandler(config = {}) {
  const { secret } = config;

  return async (ctx) => {
    const signature = ctx.headers['stripe-signature'];

    if (secret && signature) {
      const crypto = require('crypto');
      const parts = signature.split(',');
      const timestamp = parts.find(p => p.startsWith('t='))?.substring(2);
      const sigs = parts.filter(p => p.startsWith('v1='));

      if (timestamp && sigs.length > 0) {
        const payload = ctx.rawBody || JSON.stringify(ctx.body);
        const signedPayload = `${timestamp}.${payload}`;
        const hmac = crypto.createHmac('sha256', secret);
        hmac.update(signedPayload);
        const expected = hmac.digest('hex');

        let valid = false;
        for (const sig of sigs) {
          if (sig.substring(3) === expected) {
            valid = true;
            break;
          }
        }

        if (!valid) {
          ctx.status = 401;
          ctx.responseBody = { error: 'Invalid signature' };
          return;
        }

        const age = Date.now() - parseInt(timestamp) * 1000;
        if (age > 300000) {
          ctx.status = 401;
          ctx.responseBody = { error: 'Timestamp too old' };
          return;
        }
      }
    }

    ctx.metadata.provider = 'stripe';
    ctx.metadata.event = ctx.body?.type;
  };
}

function createSlackHandler(config = {}) {
  const { secret } = config;

  return async (ctx) => {
    const signature = ctx.headers['x-slack-signature'];
    const timestamp = ctx.headers['x-slack-request-timestamp'];

    if (secret && signature && timestamp) {
      const age = Date.now() / 1000 - parseInt(timestamp);
      if (Math.abs(age) > 300) {
        ctx.status = 401;
        ctx.responseBody = { error: 'Request too old' };
        return;
      }

      const crypto = require('crypto');
      const payload = ctx.rawBody || JSON.stringify(ctx.body);
      const signedPayload = `v0:${timestamp}:${payload}`;
      const hmac = crypto.createHmac('sha256', secret);
      hmac.update(signedPayload);
      const expected = 'v0=' + hmac.digest('hex');

      if (signature !== expected) {
        ctx.status = 401;
        ctx.responseBody = { error: 'Invalid signature' };
        return;
      }
    }

    if (ctx.body?.type === 'url_verification') {
      ctx.responseBody = { challenge: ctx.body.challenge };
      ctx.handled = true;
      return;
    }

    ctx.metadata.provider = 'slack';
    ctx.metadata.event = ctx.body?.event?.type;
  };
}

function createShopifyHandler(config = {}) {
  const { secret } = config;

  return async (ctx) => {
    const signature = ctx.headers['x-shopify-hmac-sha256'];
    const topic = ctx.headers['x-shopify-topic'];

    if (secret && signature) {
      const crypto = require('crypto');
      const payload = ctx.rawBody || JSON.stringify(ctx.body);
      const hmac = crypto.createHmac('sha256', secret);
      hmac.update(payload, 'utf8');
      const expected = hmac.digest('base64');

      if (signature !== expected) {
        ctx.status = 401;
        ctx.responseBody = { error: 'Invalid signature' };
        return;
      }
    }

    ctx.metadata.provider = 'shopify';
    ctx.metadata.event = topic;
  };
}

function createTwilioHandler(config = {}) {
  const { secret } = config;

  return async (ctx) => {
    const signature = ctx.headers['x-twilio-signature'];

    if (secret && signature) {
      const crypto = require('crypto');
      const url = `${ctx.req.headers['x-forwarded-proto'] || 'http'}://${ctx.req.headers.host}${ctx.url}`;

      const params = ctx.body || {};
      const data = Object.keys(params)
        .sort()
        .map(key => `${key}${params[key]}`)
        .join('');

      const payload = url + data;
      const hmac = crypto.createHmac('sha1', secret);
      hmac.update(Buffer.from(payload, 'utf-8'));
      const expected = hmac.digest('base64');

      if (signature !== expected) {
        ctx.status = 401;
        ctx.responseBody = { error: 'Invalid signature' };
        return;
      }
    }

    ctx.metadata.provider = 'twilio';
  };
}

function createDiscordHandler(config = {}) {
  const { publicKey } = config;

  return async (ctx) => {
    const signature = ctx.headers['x-signature-ed25519'];
    const timestamp = ctx.headers['x-signature-timestamp'];

    if (publicKey && signature && timestamp) {
      const nacl = require('tweetnacl');
      const payload = ctx.rawBody || JSON.stringify(ctx.body);
      const message = timestamp + payload;

      const valid = nacl.sign.detached.verify(
        Buffer.from(message),
        Buffer.from(signature, 'hex'),
        Buffer.from(publicKey, 'hex')
      );

      if (!valid) {
        ctx.status = 401;
        ctx.responseBody = { error: 'Invalid signature' };
        return;
      }
    }

    if (ctx.body?.type === 1) {
      ctx.responseBody = { type: 1 };
      ctx.handled = true;
      return;
    }

    ctx.metadata.provider = 'discord';
    ctx.metadata.event = ctx.body?.type;
  };
}

module.exports = {
  createGithubHandler,
  createStripeHandler,
  createSlackHandler,
  createShopifyHandler,
  createTwilioHandler,
  createDiscordHandler
};
