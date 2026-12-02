// Apply these limits to documents and worker responses, including standalone CyberChef.
export const localResourcePolicy = [
  "connect-src 'self' ws://127.0.0.1:* ws://localhost:* blob: data:",
  "font-src 'self' data: blob:",
  "img-src 'self' data: blob:",
  "media-src 'self' data: blob:",
  "frame-src 'self' blob:",
  "style-src 'self' 'unsafe-inline'",
  "object-src 'none'",
  "base-uri 'self'",
].join('; ');
