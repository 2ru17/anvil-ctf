import { localResourcePolicy } from './resourcePolicy.js';
import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { ForbiddenError, UnauthorizedError } from '../errors.js';

export const SESSION_TOKEN = crypto.randomBytes(32).toString('hex');

const ALLOWED_HOST_RE = /^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/i;
const ALLOWED_ORIGIN_RE = /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/i;

export function isLoopbackAddress(address: string | undefined): boolean {
  if (!address) return false;
  return address === '127.0.0.1' || address === '::1' || address === '::ffff:127.0.0.1';
}

export function isAllowedHost(hostHeader: string | undefined): boolean {
  if (!hostHeader) return false;
  return ALLOWED_HOST_RE.test(hostHeader.trim());
}

export function isAllowedOrigin(originHeader: string | undefined): boolean {
  if (originHeader === undefined) return true;
  return ALLOWED_ORIGIN_RE.test(originHeader.trim());
}

export function verifySessionToken(candidate: unknown): boolean {
  if (typeof candidate !== 'string') return false;
  const trimmed = candidate.trim();
  if (trimmed.length !== SESSION_TOKEN.length) return false;

  const expectedBuf = Buffer.from(SESSION_TOKEN, 'utf8');
  const candidateBuf = Buffer.from(trimmed, 'utf8');
  if (expectedBuf.length !== candidateBuf.length) return false;
  return crypto.timingSafeEqual(expectedBuf, candidateBuf);
}

export function localhostMiddleware(req: Request, res: Response, next: NextFunction): void {
  if (!isLoopbackAddress(req.socket.remoteAddress)) {
    next(new ForbiddenError('Non-loopback client address rejected'));
    return;
  }

  if (!isAllowedHost(req.headers.host)) {
    next(new ForbiddenError('Invalid Host header: localhost required'));
    return;
  }

  const originHeader = req.headers.origin;
  if (originHeader !== undefined && !isAllowedOrigin(originHeader)) {
    next(new ForbiddenError('Non-localhost Origin header rejected'));
    return;
  }

  const secFetchSite = req.headers['sec-fetch-site'];
  if (typeof secFetchSite === 'string' && secFetchSite.toLowerCase() === 'cross-site') {
    next(new ForbiddenError('Cross-site requests are blocked'));
    return;
  }

  // Prevent browser caching of sensitive local endpoints and never set permissive CORS
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Security-Policy', localResourcePolicy);
  res.setHeader('Referrer-Policy', 'no-referrer');
  next();
}

export function requireSessionToken(req: Request, _res: Response, next: NextFunction): void {
  const tokenHeader = req.header('x-session-token');
  if (!verifySessionToken(tokenHeader)) {
    next(new UnauthorizedError('Missing or invalid X-Session-Token'));
    return;
  }

  next();
}
