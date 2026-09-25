export interface ServiceConfig {
  path: string;
  url: string;
  pathRewrite: Record<string, string>;
  name: string;
  timeout?: number;
  /** When true, requests need a valid session unless the method is in `publicMethods`. */
  isProtected?: boolean;
  /** HTTP methods that bypass authentication (e.g. GET for a public catalog). */
  publicMethods?: string[];
  /** HTTP methods that additionally require `user.isAdmin`. */
  adminMethods?: string[];
}

export interface ProxyErrorResponse {
  message: string;
  status: number;
  timestamp: string;
}

export interface User {
  id: string;
  name: string | null;
  email?: string | null;
  googleId?: string | null;
  isAdmin: boolean;
}
