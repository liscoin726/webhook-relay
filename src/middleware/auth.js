function authenticate(options = {}) {
  const config = {
    type: options.type || 'bearer',
    secret: options.secret,
    realm: options.realm || 'Webhook Relay',
    users: options.users || {},
    validator: options.validator,
    ...options
  };

  return async (ctx) => {
    const authHeader = ctx.headers.authorization;

    if (!authHeader) {
      unauthorized(ctx, config.realm);
      return;
    }

    if (config.type === 'bearer') {
      if (!authHeader.startsWith('Bearer ')) {
        unauthorized(ctx, config.realm);
        return;
      }

      const token = authHeader.substring(7);

      if (config.validator) {
        const valid = await config.validator(token, ctx);
        if (!valid) {
          unauthorized(ctx, config.realm);
          return;
        }
      } else if (config.secret) {
        if (token !== config.secret) {
          unauthorized(ctx, config.realm);
          return;
        }
      } else {
        unauthorized(ctx, config.realm);
        return;
      }

      ctx.metadata.authenticated = true;
      ctx.metadata.token = token;
    } else if (config.type === 'basic') {
      if (!authHeader.startsWith('Basic ')) {
        unauthorized(ctx, config.realm);
        return;
      }

      const credentials = Buffer.from(authHeader.substring(6), 'base64').toString('utf8');
      const [username, password] = credentials.split(':');

      if (!username || !password) {
        unauthorized(ctx, config.realm);
        return;
      }

      if (config.validator) {
        const valid = await config.validator(username, password, ctx);
        if (!valid) {
          unauthorized(ctx, config.realm);
          return;
        }
      } else if (config.users[username] === password) {
        ctx.metadata.authenticated = true;
        ctx.metadata.username = username;
      } else {
        unauthorized(ctx, config.realm);
        return;
      }
    } else if (config.type === 'apikey') {
      const apiKey = authHeader.startsWith('ApiKey ')
        ? authHeader.substring(7)
        : ctx.headers['x-api-key'];

      if (!apiKey) {
        unauthorized(ctx, config.realm);
        return;
      }

      if (config.validator) {
        const valid = await config.validator(apiKey, ctx);
        if (!valid) {
          unauthorized(ctx, config.realm);
          return;
        }
      } else if (config.secret && apiKey === config.secret) {
        ctx.metadata.authenticated = true;
        ctx.metadata.apiKey = apiKey;
      } else {
        unauthorized(ctx, config.realm);
        return;
      }
    }
  };
}

function unauthorized(ctx, realm) {
  ctx.status = 401;
  ctx.responseHeaders['WWW-Authenticate'] = `Bearer realm="${realm}"`;
  ctx.responseBody = { error: 'Unauthorized' };
  ctx.handled = true;
}

function authorize(options = {}) {
  const config = {
    roles: options.roles || [],
    permissions: options.permissions || [],
    validator: options.validator,
    ...options
  };

  return async (ctx) => {
    if (!ctx.metadata.authenticated) {
      ctx.status = 401;
      ctx.responseBody = { error: 'Authentication required' };
      ctx.handled = true;
      return;
    }

    if (config.validator) {
      const authorized = await config.validator(ctx);
      if (!authorized) {
        forbidden(ctx);
        return;
      }
    }

    if (config.roles.length > 0) {
      const userRoles = ctx.metadata.roles || [];
      const hasRole = config.roles.some(role => userRoles.includes(role));
      if (!hasRole) {
        forbidden(ctx);
        return;
      }
    }

    if (config.permissions.length > 0) {
      const userPermissions = ctx.metadata.permissions || [];
      const hasPermission = config.permissions.every(perm =>
        userPermissions.includes(perm)
      );
      if (!hasPermission) {
        forbidden(ctx);
        return;
      }
    }

    ctx.metadata.authorized = true;
  };
}

function forbidden(ctx) {
  ctx.status = 403;
  ctx.responseBody = { error: 'Forbidden' };
  ctx.handled = true;
}

function ipWhitelist(options = {}) {
  const config = {
    whitelist: options.whitelist || [],
    ...options
  };

  return async (ctx) => {
    const ip = ctx.ip;

    if (!config.whitelist.includes(ip)) {
      ctx.status = 403;
      ctx.responseBody = { error: 'IP not allowed' };
      ctx.handled = true;
      return;
    }
  };
}

function ipBlacklist(options = {}) {
  const config = {
    blacklist: options.blacklist || [],
    ...options
  };

  return async (ctx) => {
    const ip = ctx.ip;

    if (config.blacklist.includes(ip)) {
      ctx.status = 403;
      ctx.responseBody = { error: 'IP blocked' };
      ctx.handled = true;
      return;
    }
  };
}

module.exports = {
  authenticate,
  authorize,
  ipWhitelist,
  ipBlacklist
};
