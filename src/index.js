const WebhookServer = require('./core/server');
const Router = require('./core/router');
const WebhookProcessor = require('./core/processor');
const SignatureValidator = require('./security/signature');
const { RateLimiter, TokenBucket } = require('./security/ratelimit');
const { bodyParser, cors, logger, errorHandler, timeout, compression } = require('./middleware/common');
const { authenticate, authorize, ipWhitelist, ipBlacklist } = require('./middleware/auth');
const { FileStorage, MemoryStorage } = require('./storage/storage');
const DeliveryManager = require('./delivery/manager');
const { MetricsCollector, HealthChecker } = require('./monitoring/metrics');

class WebhookRelay {
  constructor(config = {}) {
    this.config = config;
    this.server = new WebhookServer(config.server);
    this.router = new Router();
    this.processor = new WebhookProcessor(config.processor);
    this.storage = config.storage === 'file'
      ? new FileStorage(config.fileStorage)
      : new MemoryStorage(config.memoryStorage);
    this.delivery = new DeliveryManager(config.delivery);
    this.metrics = new MetricsCollector(config.metrics);
    this.health = new HealthChecker(config.health);
    this.signature = new SignatureValidator(config.signature);

    this._setupMiddleware();
    this._setupRoutes();
    this._setupEventHandlers();
  }

  _setupMiddleware() {
    this.server.use(logger({ format: 'combined' }));
    this.server.use(cors());
    this.server.use(bodyParser({ maxSize: 10 * 1024 * 1024 }));
    this.server.use(this.metrics.middleware());
    this.server.use(this.health.middleware());

    if (this.config.rateLimit) {
      const limiter = new RateLimiter(this.config.rateLimit);
      this.server.use(limiter.middleware());
    }

    this.server.use(this.router.middleware());
    this.server.onError(errorHandler({ exposeStack: this.config.debug }));
  }

  _setupRoutes() {
    this.router.post('/webhooks/:provider', async (ctx) => {
      const provider = ctx.params.provider;
      const webhook = {
        id: this._generateId(),
        provider,
        headers: ctx.headers,
        body: ctx.body,
        receivedAt: Date.now()
      };

      await this.storage.save(webhook.id, webhook);
      await this.processor.enqueue({
        id: webhook.id,
        handler: async (wh) => {
          return await this._processWebhook(wh);
        }
      });

      ctx.status = 202;
      ctx.responseBody = {
        id: webhook.id,
        status: 'accepted'
      };
    });

    this.router.get('/webhooks/:id', async (ctx) => {
      const id = ctx.params.id;
      const webhook = await this.storage.load(id);

      if (!webhook) {
        ctx.status = 404;
        ctx.responseBody = { error: 'Webhook not found' };
        return;
      }

      const status = this.processor.getStatus(id);
      ctx.responseBody = {
        webhook: webhook.data,
        status
      };
    });

    this.router.get('/webhooks', async (ctx) => {
      const limit = parseInt(ctx.query.limit) || 100;
      const offset = parseInt(ctx.query.offset) || 0;

      const result = await this.storage.list({ limit, offset });
      ctx.responseBody = result;
    });

    this.router.delete('/webhooks/:id', async (ctx) => {
      const id = ctx.params.id;
      await this.storage.delete(id);

      ctx.status = 204;
    });

    this.router.get('/metrics', async (ctx) => {
      ctx.responseBody = this.metrics.getMetrics();
    });

    this.router.get('/status', async (ctx) => {
      ctx.responseBody = {
        server: this.server.getStats(),
        processor: this.processor.getStats(),
        storage: this.storage.getStats(),
        delivery: this.delivery.getStats(),
        metrics: this.metrics.getMetrics(),
        health: this.health.getStatus()
      };
    });

    this.router.post('/replay/:id', async (ctx) => {
      const id = ctx.params.id;
      const webhook = await this.storage.load(id);

      if (!webhook) {
        ctx.status = 404;
        ctx.responseBody = { error: 'Webhook not found' };
        return;
      }

      await this.processor.enqueue({
        id: this._generateId(),
        handler: async (wh) => {
          return await this._processWebhook(wh);
        },
        ...webhook.data
      });

      ctx.status = 202;
      ctx.responseBody = { status: 'replaying' };
    });
  }

  _setupEventHandlers() {
    this.processor.on('completed', async (item) => {
      const webhook = await this.storage.load(item.id);
      if (webhook && webhook.data.deliveryUrl) {
        await this.delivery.schedule({
          url: webhook.data.deliveryUrl,
          method: 'POST',
          body: webhook.data.body,
          headers: webhook.data.headers
        });
      }
    });

    this.processor.on('failed', (item) => {
      this.metrics.recordError(new Error('Webhook processing failed'), {
        pathname: '/webhooks'
      });
    });

    this.server.on('error', (error, ctx) => {
      this.metrics.recordError(error, ctx);
    });
  }

  async _processWebhook(webhook) {
    if (this.config.onWebhook) {
      return await this.config.onWebhook(webhook);
    }
    return { processed: true };
  }

  _generateId() {
    return `${Date.now()}-${Math.random().toString(36).substring(2, 15)}`;
  }

  async start() {
    await this.server.start();
    this.health.addCheck('server', async () => ({
      running: true,
      uptime: this.server.getStats().uptime
    }));
    this.health.addCheck('storage', async () => ({
      available: true,
      ...this.storage.getStats()
    }));
    return this;
  }

  async stop() {
    this.processor.pause();
    await this.server.stop();
    this.metrics.destroy();
    this.health.destroy();
  }

  use(middleware) {
    this.server.use(middleware);
    return this;
  }

  route(path, handler) {
    this.router.post(path, handler);
    return this;
  }

  onWebhook(handler) {
    this.config.onWebhook = handler;
    return this;
  }
}

module.exports = WebhookRelay;
module.exports.WebhookServer = WebhookServer;
module.exports.Router = Router;
module.exports.WebhookProcessor = WebhookProcessor;
module.exports.SignatureValidator = SignatureValidator;
module.exports.RateLimiter = RateLimiter;
module.exports.TokenBucket = TokenBucket;
module.exports.FileStorage = FileStorage;
module.exports.MemoryStorage = MemoryStorage;
module.exports.DeliveryManager = DeliveryManager;
module.exports.MetricsCollector = MetricsCollector;
module.exports.HealthChecker = HealthChecker;
