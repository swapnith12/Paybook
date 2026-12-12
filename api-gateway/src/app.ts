import dotenv from 'dotenv';
dotenv.config();

import express, { NextFunction, Request, Response } from 'express';
import helmet from 'helmet';
import cors from 'cors';

import { limiter } from './middlewares/rate-limiter.middleware';
import { config } from './config';
import logger from './config/logger';
import { proxyServices } from './config/services';
import cookieParser from 'cookie-parser';


const app = express();

// Behind the AWS ALB the client IP arrives in X-Forwarded-For. Without this,
// every user shares the ALB's IP and therefore one rate-limit bucket.
app.set('trust proxy', config.TRUST_PROXY_HOPS);

app.use(
  helmet({
    // Responses (e.g. the PDF stream) may be embedded by the frontend.
    crossOriginResourcePolicy: { policy: 'cross-origin' },
    frameguard: false,
  })
);
app.use(
  cors({
    origin: config.FRONTEND_URLS,
    credentials: true,
  })
);
app.use(limiter);
app.use(cookieParser())

// Request logging
app.use((req: Request, res: Response, next: NextFunction) => {
  logger.debug(`${req.method} ${req.url}`);
  next();
});

app.get("/",(req,res)=>{
  res.send("Welcome to api-gateway")
})

// Health check endpoint
app.get('/health', (req: Request, res: Response) => {
  res.status(200).json({ status: 'ok' });
});

// Service routes
proxyServices(app);

// 404 handler
app.use((req: Request, res: Response) => {
  logger.warn(`Resource not found: ${req.method} ${req.url}`);
  res.status(404).json({ message: 'resource not found' });
});

// Error handling middleware
app.use((err: Error, req: Request, res: Response, next: NextFunction) => {
  logger.error('Unhandled error:', err);
  res.status(500).json({ message: 'Internal server error' });
});

// Start server
const startServer = () => {
  try {
    app.listen(config.PORT, () => {
      logger.info(`${config.SERVICE_NAME} running on port ${config.PORT}`);
    });
  } catch (error) {
    logger.error('Failed to start server:', error);
    process.exit(1);
  }
};

startServer();
