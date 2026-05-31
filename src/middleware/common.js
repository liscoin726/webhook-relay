function bodyParser(options = {}) {
  const config = {
    maxSize: options.maxSize || 10 * 1024 * 1024,
    encoding: options.encoding || 'utf8',
    ...options
  };

  return async (ctx) => {
    if (ctx.body !== null) {
      return;
    }

    const contentType = ctx.headers['content-type'] || '';
    const contentLength = parseInt(ctx.headers['content-length'] || '0');

    if (contentLength > config.maxSize) {
      ctx.status = 413;
      ctx.responseBody = { error: 'Payload too large' };
      ctx.handled = true;
      return;
    }

    try {
      const raw = await readStream(ctx.req, config.maxSize);

      if (contentType.includes('application/json')) {
        ctx.body = JSON.parse(raw);
      } else if (contentType.includes('application/x-www-form-urlencoded')) {
        ctx.body = parseUrlEncoded(raw);
      } else if (contentType.includes('text/')) {
        ctx.body = raw;
      } else {
        ctx.body = Buffer.from(raw, config.encoding);
      }

      ctx.rawBody = raw;
    } catch (error) {
      ctx.status = 400;
      ctx.responseBody = { error: 'Invalid body', message: error.message };
      ctx.handled = true;
    }
  };
}

function readStream(stream, maxSize) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;

    stream.on('data', (chunk) => {
      size += chunk.length;
      if (size > maxSize) {
        stream.destroy();
        reject(new Error('Payload too large'));
        return;
      }
      chunks.push(chunk);
    });

    stream.on('end', () => {
      resolve(Buffer.concat(chunks).toString('utf8'));
    });

    stream.on('error', reject);
  });
}

function parseUrlEncoded(str) {
  const params = new URLSearchParams(str);
  const result = {};
  for (const [key, value] of params.entries()) {
    result[key] = value;
  }
  return result;
}

function cors(options = {}) {
  const config = {
    origin: options.origin || '*',
    methods: options.methods || ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
    allowedHeaders: options.allowedHeaders || ['Content-Type', 'Authorization'],
    exposedHeaders: options.exposedHeaders || [],
    credentials: options.credentials || false,
    maxAge: options.maxAge || 86400,
    ...options
  };

  return async (ctx) => {
    const origin = ctx.headers.origin;

    if (typeof config.origin === 'function') {
      const allowed = config.origin(origin);
      if (allowed) {
        ctx.responseHeaders['Access-Control-Allow-Origin'] = origin;
      }
    } else if (config.origin === '*') {
      ctx.responseHeaders['Access-Control-Allow-Origin'] = '*';
    } else if (Array.isArray(config.origin)) {
      if (config.origin.includes(origin)) {
        ctx.responseHeaders['Access-Control-Allow-Origin'] = origin;
      }
    } else {
      ctx.responseHeaders['Access-Control-Allow-Origin'] = config.origin;
    }

    if (config.credentials) {
      ctx.responseHeaders['Access-Control-Allow-Credentials'] = 'true';
    }

    if (config.exposedHeaders.length > 0) {
      ctx.responseHeaders['Access-Control-Expose-Headers'] = config.exposedHeaders.join(', ');
    }

    if (ctx.method === 'OPTIONS') {
      ctx.responseHeaders['Access-Control-Allow-Methods'] = config.methods.join(', ');
      ctx.responseHeaders['Access-Control-Allow-Headers'] = config.allowedHeaders.join(', ');
      ctx.responseHeaders['Access-Control-Max-Age'] = config.maxAge;
      ctx.status = 204;
      ctx.handled = true;
    }
  };
}

function logger(options = {}) {
  const config = {
    format: options.format || 'combined',
    stream: options.stream || process.stdout,
    ...options
  };

  return async (ctx) => {
    const start = Date.now();

    ctx.res.on('finish', () => {
      const duration = Date.now() - start;
      const log = formatLog(ctx, duration, config.format);
      config.stream.write(log + '\n');
    });
  };
}

function formatLog(ctx, duration, format) {
  const timestamp = new Date().toISOString();
  const method = ctx.method;
  const url = ctx.url;
  const status = ctx.res.statusCode;
  const ip = ctx.ip;

  if (format === 'combined') {
    return `${ip} - [${timestamp}] "${method} ${url}" ${status} ${duration}ms`;
  } else if (format === 'json') {
    return JSON.stringify({
      timestamp,
      ip,
      method,
      url,
      status,
      duration
    });
  } else {
    return `${method} ${url} ${status} ${duration}ms`;
  }
}

function errorHandler(options = {}) {
  const config = {
    exposeStack: options.exposeStack || false,
    ...options
  };

  return async (ctx, error) => {
    const status = error.status || error.statusCode || 500;
    const message = error.message || 'Internal Server Error';

    ctx.status = status;
    ctx.responseBody = {
      error: message,
      ...(config.exposeStack && { stack: error.stack })
    };
    ctx.handled = true;
  };
}

function timeout(ms) {
  return async (ctx) => {
    const timer = setTimeout(() => {
      if (!ctx.res.headersSent) {
        ctx.status = 408;
        ctx.responseBody = { error: 'Request Timeout' };
        ctx.res.end(JSON.stringify(ctx.responseBody));
      }
    }, ms);

    ctx.res.on('finish', () => clearTimeout(timer));
  };
}

function compression(options = {}) {
  const zlib = require('zlib');
  const config = {
    threshold: options.threshold || 1024,
    level: options.level || 6,
    ...options
  };

  return async (ctx) => {
    const acceptEncoding = ctx.headers['accept-encoding'] || '';

    const originalEnd = ctx.res.end.bind(ctx.res);
    ctx.res.end = function(chunk, encoding) {
      if (!chunk || chunk.length < config.threshold) {
        return originalEnd(chunk, encoding);
      }

      if (acceptEncoding.includes('gzip')) {
        ctx.responseHeaders['Content-Encoding'] = 'gzip';
        const compressed = zlib.gzipSync(chunk, { level: config.level });
        return originalEnd(compressed);
      } else if (acceptEncoding.includes('deflate')) {
        ctx.responseHeaders['Content-Encoding'] = 'deflate';
        const compressed = zlib.deflateSync(chunk, { level: config.level });
        return originalEnd(compressed);
      }

      return originalEnd(chunk, encoding);
    };
  };
}

module.exports = {
  bodyParser,
  cors,
  logger,
  errorHandler,
  timeout,
  compression
};
