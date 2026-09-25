import { Application, RequestHandler } from 'express';
import { createProxyMiddleware, Options } from 'http-proxy-middleware';
import { config } from '.';
import logger from './logger';
import { ProxyErrorResponse, ServiceConfig } from '../types';
import { authenticate, requireAdmin } from '../middlewares/auth-middleware';

class ServiceProxy {
  private static readonly serviceConfigs: ServiceConfig[] = [
    {
      path: '/api/v1/auth/',
      url: config.AUTH_SERVICE_URL,
      pathRewrite: { '^/': '/api/v1/auth/' },
      name: 'auth-service',
      timeout: 5000,
      isProtected: false,
    },
    {
      path: '/api/v1/books/',
      url: config.BOOKS_SERVICE_URL,
      pathRewrite: { '^/': '/api/v1/books/' },
      name: 'book-service',
      isProtected: true,
      // Catalog is public; only admins can upload / update / delete.
      publicMethods: ['GET', 'HEAD'],
      adminMethods: ['POST', 'PUT', 'PATCH', 'DELETE'],
    },
    {
      path: '/api/v1/stream/',
      url: config.STREAM_SERVICE_URL,
      pathRewrite: { '^/': '/api/v1/stream/' },
      name: 'stream-service',
      isProtected: true,
    },
  ];

  private static createProxyOptions(service: ServiceConfig): Options {
    return {
      target: service.url,
      changeOrigin: true,
      pathRewrite: service.pathRewrite,
      timeout: service.timeout || config.DEFAULT_TIMEOUT,
      proxyTimeout: service.timeout || config.DEFAULT_TIMEOUT,
      logger: logger,
      on: {
        error: ServiceProxy.handleProxyError,
        proxyReq: ServiceProxy.handleProxyRequest,
        proxyRes: ServiceProxy.handleProxyResponse,
      },
    };
  }

  private static handleProxyError(err: Error, req: any, res: any): void {
    logger.error(`Proxy error for ${req.path}:`, err);

    if (res.headersSent) {
      return;
    }

    const errorResponse: ProxyErrorResponse = {
      message: 'Service unavailable',
      status: 503,
      timestamp: new Date().toISOString(),
    };

    res
      .status(503)
      .setHeader('Content-Type', 'application/json')
      .end(JSON.stringify(errorResponse));
  }

  /** Forward the authenticated user to downstream services as headers. */
  private static handleProxyRequest(proxyReq: any, req: any): void {
    if (req.user) {
      proxyReq.setHeader('x-user-id', req.user.id);
      proxyReq.setHeader('x-user-admin', req.user.isAdmin ? 'true' : 'false');
      if (req.user.name) proxyReq.setHeader('x-user-name', encodeURIComponent(req.user.name));
    }
  }

  private static handleProxyResponse(proxyRes: any, req: any): void {
    // logger.debug(`Received response for ${req.path}`);
  }

  /** Builds the auth guard for a service based on its method rules. */
  private static createGuard(service: ServiceConfig): RequestHandler {
    return (req, res, next) => {
      if (!service.isProtected) return next();
      if (service.publicMethods?.includes(req.method)) return next();

      authenticate(req, res, (err?: unknown) => {
        if (err) return next(err);
        if (service.adminMethods?.includes(req.method)) {
          return requireAdmin(req, res, next);
        }
        return next();
      });
    };
  }

  public static setupProxy(app: Application): void {
    ServiceProxy.serviceConfigs.forEach((service) => {
      const proxyOptions = ServiceProxy.createProxyOptions(service);

      app.use(
        service.path,
        ServiceProxy.createGuard(service),
        createProxyMiddleware(proxyOptions)
      );

      logger.info(
        `Configured proxy for ${service.name} at ${service.path} -> ${service.url}` +
          (service.isProtected ? ' (protected)' : '')
      );
    });
  }
}

export const proxyServices = (app: Application): void => {
  ServiceProxy.setupProxy(app);
};
