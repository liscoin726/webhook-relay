const http = require('http');
const https = require('https');
const { EventEmitter } = require('events');
const { URL } = require('url');
const crypto = require('crypto');

class WebhookServer extends EventEmitter {
  constructor(config = {}) {
    super();
    this.config = {
      port: config.port || 3000,
      host: config.host || '0.0.0.0',
      maxPayloadSize: config.maxPayloadSize || 10 * 1024 * 1024,
      timeout: config.timeout || 30000,
      keepAliveTimeout: config.keepAliveTimeout || 65000,
      headersTimeout: config.headersTimeout || 66000,
      ssl: config.ssl || null,
      trustProxy: config.trustProxy || false,
      ...config
    };

    this.server = null;
    this.connections = new Map();
    this.stats = {
      requestsReceived: 0,
      requestsProcessed: 0,
      requestsFailed: 0,
      bytesReceived: 0,
      uptime: 0,
      startTime: null
    };
    this.middleware = [];
    this.routes = new Map();
    this.errorHandlers = [];
  }

  use(fn) {
    if (typeof fn !== 'function') {
      throw new TypeError('Middleware must be a function');
    }
    this.middleware.push(fn);
    return this;
  }

  route(path, handler) {
    if (typeof handler !== 'function') {
      throw new TypeError('Route handler must be a function');
    }
    this.routes.set(path, handler);
    return this;
  }

  onError(handler) {
    if (typeof handler !== 'function') {
      throw new TypeError('Error handler must be a function');
    }
    this.errorHandlers.push(handler);
    return this;
  }

  async start() {
    if (this.server) {
      throw new Error('Server already running');
    }

    const requestHandler = this._createRequestHandler();

    if (this.config.ssl) {
      this.server = https.createServer(this.config.ssl, requestHandler);
    } else {
      this.server = http.createServer(requestHandler);
    }

    this.server.timeout = this.config.timeout;
    this.server.keepAliveTimeout = this.config.keepAliveTimeout;
    this.server.headersTimeout = this.config.headersTimeout;

    this.server.on('connection', (conn) => {
      const connId = crypto.randomBytes(16).toString('hex');
      this.connections.set(connId, conn);
      conn.on('close', () => {
        this.connections.delete(connId);
      });
    });

    return new Promise((resolve, reject) => {
      this.server.listen(this.config.port, this.config.host, (err) => {
        if (err) {
          reject(err);
        } else {
          this.stats.startTime = Date.now();
          this.emit('started', {
            port: this.config.port,
            host: this.config.host,
            ssl: !!this.config.ssl
          });
          resolve();
        }
      });
    });
  }

  async stop() {
    if (!this.server) {
      return;
    }

    for (const conn of this.connections.values()) {
      conn.destroy();
    }
    this.connections.clear();

    return new Promise((resolve, reject) => {
      this.server.close((err) => {
        if (err) {
          reject(err);
        } else {
          this.server = null;
          this.emit('stopped');
          resolve();
        }
      });
    });
  }

  _createRequestHandler() {
    return async (req, res) => {
      this.stats.requestsReceived++;

      const ctx = this._createContext(req, res);

      try {
        await this._executeMiddleware(ctx);

        if (!ctx.handled) {
          await this._executeRoute(ctx);
        }

        if (!res.headersSent) {
          this._sendResponse(ctx);
        }

        this.stats.requestsProcessed++;
        this.emit('request', ctx);
      } catch (error) {
        this.stats.requestsFailed++;
        await this._handleError(ctx, error);
      }
    };
  }

  _createContext(req, res) {
    const ctx = {
      req,
      res,
      method: req.method,
      url: req.url,
      headers: req.headers,
      query: {},
      params: {},
      body: null,
      handled: false,
      status: 200,
      responseHeaders: {},
      responseBody: null,
      startTime: Date.now(),
      metadata: {}
    };

    try {
      const parsedUrl = new URL(req.url, `http://${req.headers.host}`);
      ctx.pathname = parsedUrl.pathname;
      ctx.query = Object.fromEntries(parsedUrl.searchParams);
    } catch (e) {
      ctx.pathname = req.url;
    }

    if (this.config.trustProxy) {
      ctx.ip = req.headers['x-forwarded-for']?.split(',')[0]?.trim() ||
               req.headers['x-real-ip'] ||
               req.socket.remoteAddress;
    } else {
      ctx.ip = req.socket.remoteAddress;
    }

    return ctx;
  }

  async _executeMiddleware(ctx) {
    for (const fn of this.middleware) {
      if (ctx.handled) break;
      await fn(ctx);
    }
  }

  async _executeRoute(ctx) {
    const handler = this.routes.get(ctx.pathname);
    if (handler) {
      await handler(ctx);
    } else {
      ctx.status = 404;
      ctx.responseBody = { error: 'Not Found' };
    }
  }

  _sendResponse(ctx) {
    const { res, status, responseHeaders, responseBody } = ctx;

    res.statusCode = status;

    for (const [key, value] of Object.entries(responseHeaders)) {
      res.setHeader(key, value);
    }

    if (responseBody !== null) {
      if (typeof responseBody === 'object') {
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify(responseBody));
      } else {
        res.end(String(responseBody));
      }
    } else {
      res.end();
    }
  }

  async _handleError(ctx, error) {
    this.emit('error', error, ctx);

    for (const handler of this.errorHandlers) {
      try {
        await handler(ctx, error);
        if (ctx.handled) return;
      } catch (handlerError) {
        this.emit('error', handlerError, ctx);
      }
    }

    if (!ctx.res.headersSent) {
      ctx.res.statusCode = 500;
      ctx.res.setHeader('Content-Type', 'application/json');
      ctx.res.end(JSON.stringify({
        error: 'Internal Server Error',
        message: error.message
      }));
    }
  }

  getStats() {
    return {
      ...this.stats,
      uptime: this.stats.startTime ? Date.now() - this.stats.startTime : 0,
      connectionsActive: this.connections.size
    };
  }
}

module.exports = WebhookServer;
