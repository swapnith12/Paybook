interface Config {
  SERVICE_NAME: string;
  PORT: number;
  DEFAULT_TIMEOUT: number;
  AUTH_JWT_SECRET: string;
  GATEWAY_JWT_SECRET: string;
  GATEWAY_JWT_EXPIRES_IN: string;
  LOG_LEVEL: string;
  REDIS_HOST: string;
  REDIS_PORT: number;
  REDIS_PASSWORD: string | undefined;
  AUTH_SERVICE_URL: string;
  BOOKS_SERVICE_URL: string;
  STREAM_SERVICE_URL: string;
  /** Comma-separated list of browser origins allowed to send credentials. */
  FRONTEND_URLS: string[];
  RATE_LIMIT_WINDOW_MINUTES: number;
  RATE_LIMIT_MAX_REQUESTS: number;
  /** Reverse proxies in front of the gateway: 1 behind an ALB, 0 locally. */
  TRUST_PROXY_HOPS: number;
}

export const config: Config = {
  SERVICE_NAME: require('../../package.json').name,
  PORT: Number(process.env.PORT) || 3000,
  DEFAULT_TIMEOUT: Number(process.env.DEFAULT_TIMEOUT || '30000'),
  AUTH_JWT_SECRET:
    process.env.AUTH_JWT_SECRET || 'your-default-auth-secret-key',
  GATEWAY_JWT_SECRET:
    process.env.GATEWAY_JWT_SECRET || 'your-default-gateway-secret-key',
  GATEWAY_JWT_EXPIRES_IN: process.env.GATEWAY_JWT_EXPIRES_IN || '1m',
  LOG_LEVEL: process.env.LOG_LEVEL || 'info',
  REDIS_HOST: process.env.REDIS_HOST || 'localhost',
  REDIS_PORT: Number(process.env.REDIS_PORT) || 6379,
  REDIS_PASSWORD: process.env.REDIS_PASSWORD || undefined,
  AUTH_SERVICE_URL: process.env.AUTH_SERVICE_URL || 'http://localhost:3001',
  // ACCOUNTS_/TRANSACTION_ names are legacy fallbacks from the banking template
  BOOKS_SERVICE_URL:
    process.env.BOOKS_SERVICE_URL ||
    process.env.ACCOUNTS_SERVICE_URL ||
    'http://localhost:3002',
  STREAM_SERVICE_URL:
    process.env.STREAM_SERVICE_URL ||
    process.env.TRANSACTION_SERVICE_URL ||
    'http://localhost:3003',
  FRONTEND_URLS: (process.env.FRONTEND_URL || 'http://localhost:8080')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean),
  RATE_LIMIT_WINDOW_MINUTES: Number(process.env.RATE_LIMIT_WINDOW) || 15,
  RATE_LIMIT_MAX_REQUESTS: Number(process.env.RATE_LIMIT_MAX_REQUESTS) || 1000,
  TRUST_PROXY_HOPS: Number(process.env.TRUST_PROXY_HOPS) || 0,
};
