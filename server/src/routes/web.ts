import { Router } from 'express';
import { BadRequestError } from '../errors.js';

const ALLOWED_METHODS = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS']);
const REDIRECT_CODES = new Set([301, 302, 303, 307, 308]);

function assertLocalUrl(url: URL): void {
  if (!['http:', 'https:'].includes(url.protocol) ||
      !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) ||
      url.username || url.password) {
    throw new BadRequestError('HTTP Repeater accepts only HTTP(S) loopback URLs without credentials');
  }

  // Avoid hostname resolution for localhost.
  if (url.hostname === 'localhost') url.hostname = '127.0.0.1';
}

async function requestLoopback(
  url: URL,
  init: { method: string; headers: Headers; body?: string; signal: AbortSignal },
  followRedirects: boolean,
) {
  let currentUrl = url;
  for (let hop = 0; ; hop++) {
    const response = await fetch(currentUrl, { ...init, redirect: 'manual' });
    const location = response.headers.get('location');
    if (!followRedirects || !location || !REDIRECT_CODES.has(response.status)) {
      return { response, redirected: hop > 0 };
    }

    await response.body?.cancel();
    if (hop >= 19) throw new BadRequestError('Too many redirects');
    const nextUrl = new URL(location, currentUrl);
    assertLocalUrl(nextUrl);
    if (nextUrl.origin !== currentUrl.origin) {
      for (const key of ['authorization', 'proxy-authorization', 'cookie', 'host']) init.headers.delete(key);
    }
    if (
      ([301, 302].includes(response.status) && init.method === 'POST') ||
      (response.status === 303 && !['GET', 'HEAD'].includes(init.method))
    ) {
      init.method = 'GET';
      init.body = undefined;
      for (const key of ['content-encoding', 'content-language', 'content-location', 'content-type', 'content-length']) {
        init.headers.delete(key);
      }
    }
    currentUrl = nextUrl;
  }
}

const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;

interface HeaderInput {
  key?: unknown;
  value?: unknown;
  enabled?: unknown;
}

function isBinaryContent(contentType: string, buf: Buffer): boolean {
  const ct = contentType.toLowerCase();
  if (
    ct.startsWith('image/') ||
    ct.startsWith('audio/') ||
    ct.startsWith('video/') ||
    ct.startsWith('font/') ||
    ct.includes('application/octet-stream') ||
    ct.includes('application/zip') ||
    ct.includes('application/pdf') ||
    ct.includes('application/gzip')
  ) {
    return true;
  }

  const checkLen = Math.min(buf.length, 4096);
  for (let i = 0; i < checkLen; i += 1) {
    if (buf[i] === 0) {
      return true;
    }
  }
  return false;
}

function formatBinaryPreview(buf: Buffer): string {
  const limit = Math.min(buf.length, 4096);
  const lines: string[] = [];
  for (let offset = 0; offset < limit; offset += 16) {
    const slice = buf.subarray(offset, Math.min(offset + 16, limit));
    const hexPart = Array.from(slice, (b) => b.toString(16).padStart(2, '0')).join(' ');
    const asciiPart = Array.from(slice, (b) =>
      b >= 0x20 && b <= 0x7e ? String.fromCharCode(b) : '.',
    ).join('');
    lines.push(
      `${offset.toString(16).padStart(6, '0')}  ${hexPart.padEnd(47, ' ')}  |${asciiPart}|`,
    );
  }
  if (buf.length > limit) {
    lines.push(`... (${buf.length - limit} additional binary bytes omitted from preview)`);
  }
  return lines.join('\n');
}

export const webRouter = Router();

webRouter.post('/request', async (req, res, next) => {
  try {
    const body = req.body as
      | {
          method?: unknown;
          url?: unknown;
          headers?: unknown;
          cookies?: unknown;
          body?: unknown;
          followRedirects?: unknown;
          timeoutMs?: unknown;
        }
      | undefined;

    const method =
      typeof body?.method === 'string' ? body.method.trim().toUpperCase() : 'GET';
    if (!ALLOWED_METHODS.has(method)) {
      throw new BadRequestError(`Unsupported HTTP method: ${method}`);
    }

    const rawUrl = typeof body?.url === 'string' ? body.url.trim() : '';
    if (!rawUrl) {
      throw new BadRequestError('Field "url" is required');
    }

    let parsedUrl: URL;
    try {
      parsedUrl = new URL(rawUrl);
    } catch {
      throw new BadRequestError('Invalid URL format');
    }

    assertLocalUrl(parsedUrl);

    const rawTimeout =
      typeof body?.timeoutMs === 'number' && Number.isFinite(body.timeoutMs)
        ? body.timeoutMs
        : 10_000;
    const timeoutMs = Math.min(15_000, Math.max(500, Math.floor(rawTimeout)));
    const followRedirects = body?.followRedirects !== false;

    const outHeaders = new Headers();
    if (Array.isArray(body?.headers)) {
      for (const entry of body.headers as HeaderInput[]) {
        if (entry?.enabled === false) continue;
        const name = typeof entry?.key === 'string' ? entry.key.trim() : '';
        const value = typeof entry?.value === 'string' ? entry.value : '';
        if (!name || /[\r\n\0]/.test(name) || /[\r\n\0]/.test(value)) continue;
        try {
          outHeaders.append(name, value);
        } catch {
          throw new BadRequestError(`Invalid HTTP header name: ${name}`);
        }
      }
    } else if (body?.headers && typeof body.headers === 'object') {
      for (const [name, value] of Object.entries(body.headers as Record<string, unknown>)) {
        const cleanName = name.trim();
        if (!cleanName || typeof value !== 'string') continue;
        if (/[\r\n\0]/.test(cleanName) || /[\r\n\0]/.test(value)) continue;
        try {
          outHeaders.set(cleanName, value);
        } catch {
          throw new BadRequestError(`Invalid HTTP header name: ${cleanName}`);
        }
      }
    }

    const cookieStr = typeof body?.cookies === 'string' ? body.cookies.trim() : '';
    if (cookieStr) {
      if (/[\r\n\0]/.test(cookieStr)) {
        throw new BadRequestError('Cookie header contains invalid control characters');
      }
      const existingCookie = outHeaders.get('cookie');
      outHeaders.set('cookie', existingCookie ? `${existingCookie}; ${cookieStr}` : cookieStr);
    }

    const reqBody =
      method === 'GET' || method === 'HEAD'
        ? undefined
        : typeof body?.body === 'string'
          ? body.body
          : undefined;

    const startedAt = Date.now();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const { response: upstream, redirected } = await requestLoopback(
        parsedUrl, { method, headers: outHeaders, body: reqBody, signal: controller.signal },
        followRedirects,
      );

      const chunks: Buffer[] = [];
      let totalBytes = 0;
      let truncated = false;

      if (upstream.body) {
        const reader = upstream.body.getReader();
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (!value) continue;
          const remaining = MAX_RESPONSE_BYTES - totalBytes;
          if (remaining <= 0) {
            truncated = true;
            await reader.cancel().catch(() => undefined);
            break;
          }
          if (value.byteLength > remaining) {
            chunks.push(Buffer.from(value.subarray(0, remaining)));
            totalBytes += remaining;
            truncated = true;
            await reader.cancel().catch(() => undefined);
            break;
          }
          chunks.push(Buffer.from(value));
          totalBytes += value.byteLength;
        }
      }

      const durationMs = Date.now() - startedAt;
      const bodyBuf = Buffer.concat(chunks, totalBytes);
      const contentType = upstream.headers.get('content-type') ?? '';
      const isBinary = isBinaryContent(contentType, bodyBuf);
      const bodyText = isBinary ? formatBinaryPreview(bodyBuf) : bodyBuf.toString('utf8');

      const responseHeaders: { name: string; value: string }[] = [];
      upstream.headers.forEach((value, name) => {
        responseHeaders.push({ name, value });
      });

      const setCookies =
        typeof upstream.headers.getSetCookie === 'function'
          ? upstream.headers.getSetCookie()
          : [];

      res.json({
        data: {
          status: upstream.status,
          statusText: upstream.statusText,
          url: upstream.url || parsedUrl.toString(),
          redirected,
          durationMs,
          sizeBytes: totalBytes,
          headers: responseHeaders,
          setCookies,
          body: bodyText,
          truncated,
          isBinary,
        },
      });
    } catch (fetchErr) {
      const durationMs = Date.now() - startedAt;
      const isAbort = fetchErr instanceof Error && fetchErr.name === 'AbortError';
      const errMessage = isAbort
        ? `Request timed out after ${timeoutMs}ms`
        : fetchErr instanceof Error
          ? fetchErr.message
          : 'Upstream HTTP request failed';
      res.json({
        data: {
          status: 0,
          statusText: 'NETWORK_ERROR',
          url: parsedUrl.toString(),
          redirected: false,
          durationMs,
          sizeBytes: 0,
          headers: [],
          setCookies: [],
          body: '',
          truncated: false,
          isBinary: false,
          error: errMessage,
        },
      });
    } finally {
      clearTimeout(timer);
    }
  } catch (err) {
    next(err);
  }
});
