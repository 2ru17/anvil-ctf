import { base64ToBytes } from './encoding';

export interface JwtCrackResult {
  found: boolean;
  secret: string | null;
  alg: string;
  testedCount: number;
  totalCount: number;
  aborted: boolean;
  durationMs: number;
  error?: string;
}

function getHashNameForJwtAlg(alg: string): 'SHA-256' | 'SHA-384' | 'SHA-512' | null {
  switch (alg.toUpperCase()) {
    case 'HS256':
      return 'SHA-256';
    case 'HS384':
      return 'SHA-384';
    case 'HS512':
      return 'SHA-512';
    default:
      return null;
  }
}

function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

export async function crackJwtHmac(
  token: string,
  candidates: string[],
  options: {
    batchSize?: number;
    signal?: AbortSignal;
    onProgress?: (tested: number, total: number) => void;
  } = {},
): Promise<JwtCrackResult> {
  const startedAt = Date.now();
  const parts = token.trim().split('.');
  if (parts.length !== 3) {
    return {
      found: false,
      secret: null,
      alg: 'unknown',
      testedCount: 0,
      totalCount: candidates.length,
      aborted: false,
      durationMs: 0,
      error: 'Token must have 3 dot-separated JWT segments',
    };
  }

  let alg = 'HS256';
  try {
    const headerBytes = base64ToBytes(parts[0] ?? '');
    const headerObj = JSON.parse(new TextDecoder().decode(headerBytes)) as { alg?: unknown };
    alg = typeof headerObj.alg === 'string' ? headerObj.alg : '';
  } catch {
    return {
      found: false,
      secret: null,
      alg: 'unknown',
      testedCount: 0,
      totalCount: candidates.length,
      aborted: false,
      durationMs: Date.now() - startedAt,
      error: 'Malformed JWT header JSON',
    };
  }

  const hashName = getHashNameForJwtAlg(alg);
  if (!hashName) {
    return {
      found: false,
      secret: null,
      alg: alg || 'none',
      testedCount: 0,
      totalCount: candidates.length,
      aborted: false,
      durationMs: Date.now() - startedAt,
      error: `Only HMAC JWT algorithms (HS256/HS384/HS512) can be dictionary-checked (got "${alg}")`,
    };
  }

  let targetSig: Uint8Array;
  try {
    targetSig = base64ToBytes(parts[2] ?? '');
  } catch {
    return {
      found: false,
      secret: null,
      alg,
      testedCount: 0,
      totalCount: candidates.length,
      aborted: false,
      durationMs: Date.now() - startedAt,
      error: 'Malformed JWT signature Base64URL segment',
    };
  }

  const enc = new TextEncoder();
  const signingInput = enc.encode(`${parts[0]}.${parts[1]}`);
  const batchSize = Math.max(20, Math.min(250, options.batchSize ?? 100));
  let tested = 0;

  for (let i = 0; i < candidates.length; i += batchSize) {
    if (options.signal?.aborted) {
      return {
        found: false,
        secret: null,
        alg,
        testedCount: tested,
        totalCount: candidates.length,
        aborted: true,
        durationMs: Date.now() - startedAt,
      };
    }

    const batch = candidates.slice(i, i + batchSize);
    for (const candidate of batch) {
      tested += 1;
      const rawKey = enc.encode(candidate);
      if (rawKey.length === 0) continue;
      const cryptoKey = await crypto.subtle.importKey(
        'raw',
        rawKey,
        { name: 'HMAC', hash: hashName },
        false,
        ['sign'],
      );
      const sigBuf = await crypto.subtle.sign('HMAC', cryptoKey, signingInput);
      if (bytesEqual(new Uint8Array(sigBuf), targetSig)) {
        options.onProgress?.(tested, candidates.length);
        return {
          found: true,
          secret: candidate,
          alg,
          testedCount: tested,
          totalCount: candidates.length,
          aborted: false,
          durationMs: Date.now() - startedAt,
        };
      }
    }

    options.onProgress?.(tested, candidates.length);
    // Yield to UI event loop between batches
    await new Promise((resolve) => setTimeout(resolve, 0));
  }

  return {
    found: false,
    secret: null,
    alg,
    testedCount: tested,
    totalCount: candidates.length,
    aborted: false,
    durationMs: Date.now() - startedAt,
  };
}
