const { pathToRegexp } = require('path-to-regexp');

class Router {
  constructor() {
    this.routes = [];
    this.namedRoutes = new Map();
  }

  add(method, path, handler, options = {}) {
    if (typeof handler !== 'function') {
      throw new TypeError('Handler must be a function');
    }

    const keys = [];
    const regexp = pathToRegexp(path, keys);

    const route = {
      method: method.toUpperCase(),
      path,
      regexp,
      keys,
      handler,
      name: options.name || null,
      metadata: options.metadata || {}
    };

    this.routes.push(route);

    if (route.name) {
      this.namedRoutes.set(route.name, route);
    }

    return this;
  }

  get(path, handler, options) {
    return this.add('GET', path, handler, options);
  }

  post(path, handler, options) {
    return this.add('POST', path, handler, options);
  }

  put(path, handler, options) {
    return this.add('PUT', path, handler, options);
  }

  patch(path, handler, options) {
    return this.add('PATCH', path, handler, options);
  }

  delete(path, handler, options) {
    return this.add('DELETE', path, handler, options);
  }

  options(path, handler, options) {
    return this.add('OPTIONS', path, handler, options);
  }

  head(path, handler, options) {
    return this.add('HEAD', path, handler, options);
  }

  all(path, handler, options) {
    return this.add('*', path, handler, options);
  }

  match(method, pathname) {
    for (const route of this.routes) {
      if (route.method !== '*' && route.method !== method.toUpperCase()) {
        continue;
      }

      const match = route.regexp.exec(pathname);
      if (!match) {
        continue;
      }

      const params = {};
      for (let i = 0; i < route.keys.length; i++) {
        const key = route.keys[i];
        const value = match[i + 1];
        params[key.name] = value ? decodeURIComponent(value) : value;
      }

      return {
        route,
        params
      };
    }

    return null;
  }

  url(name, params = {}) {
    const route = this.namedRoutes.get(name);
    if (!route) {
      throw new Error(`Route "${name}" not found`);
    }

    let url = route.path;
    for (const [key, value] of Object.entries(params)) {
      url = url.replace(`:${key}`, encodeURIComponent(value));
    }

    return url;
  }

  middleware() {
    return async (ctx) => {
      const match = this.match(ctx.method, ctx.pathname);

      if (match) {
        ctx.params = match.params;
        ctx.route = match.route;
        await match.route.handler(ctx);
        ctx.handled = true;
      }
    };
  }

  group(prefix, callback) {
    const subRouter = new Router();
    callback(subRouter);

    for (const route of subRouter.routes) {
      this.add(
        route.method,
        prefix + route.path,
        route.handler,
        {
          name: route.name,
          metadata: route.metadata
        }
      );
    }

    return this;
  }

  list() {
    return this.routes.map(route => ({
      method: route.method,
      path: route.path,
      name: route.name,
      metadata: route.metadata
    }));
  }
}

module.exports = Router;
