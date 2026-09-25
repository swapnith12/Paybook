import "express";

declare global {
  namespace Express {
    interface Request {
      user?: {
        id: string;
        name: string | null;
        email?: string | null;
        googleId?: string | null;
        isAdmin: boolean;
      };
    }
  }
}
