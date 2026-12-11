import crypto from 'node:crypto';

const STATE_TTL_MS = 10 * 60 * 1000; // 10 minutes
const MAX_PENDING_NONCES = 500;
const SESSION_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours (Flattrade tokens expire daily at 5-6 AM IST)
const MAX_SESSIONS = 1000;

interface PendingNonceEntry {
  expiresAt: number;
}

export interface FlattradeSession {
  jKey: string;
  userId: string;
  createdAt: number;
  expiresAt: number;
}

const globalStore = globalThis as typeof globalThis & {
  __ftPendingNonces?: Map<string, PendingNonceEntry>;
  __ftSessions?: Map<string, FlattradeSession>;
  __ftLastAuthError?: { message: string; expiresAt: number } | null;
};

const pendingNonces = (globalStore.__ftPendingNonces ??= new Map());
const sessions = (globalStore.__ftSessions ??= new Map());

export const STATE_COOKIE_NAME = 'ft_oauth_nonce';
export const SESSION_COOKIE_NAME = 'ft_session';

export function setLastAuthError(message: string | null): void {
  if (!message) {
    globalStore.__ftLastAuthError = null;
    return;
  }
  globalStore.__ftLastAuthError = {
    message,
    expiresAt: Date.now() + 2 * 60 * 1000,
  };
}

export function getLastAuthError(): string | null {
  const entry = globalStore.__ftLastAuthError;
  if (!entry) return null;
  if (entry.expiresAt <= Date.now()) {
    globalStore.__ftLastAuthError = null;
    return null;
  }
  return entry.message;
}

export function getAppUrl(): string {
  const raw = process.env['APP_URL'] || 'http://localhost:3000';
  return raw.replace(/\/+$/, '');
}

export function getExpectedOrigin(): string {
  return new URL(getAppUrl()).origin;
}

export function isAllowedRequestOrigin(originHeader: string | undefined): boolean {
  if (!originHeader) return false;
  try {
    return new URL(originHeader).origin === getExpectedOrigin();
  } catch {
    return false;
  }
}

export function getRedirectUri(callbackPath = '/auth/callback'): string {
  return `${getAppUrl()}${callbackPath}`;
}

function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

export function createOAuthNonce(): string {
  const now = Date.now();
  for (const [key, entry] of pendingNonces.entries()) {
    if (entry.expiresAt <= now) pendingNonces.delete(key);
  }
  while (pendingNonces.size >= MAX_PENDING_NONCES) {
    const oldestKey = pendingNonces.keys().next().value;
    if (!oldestKey) break;
    pendingNonces.delete(oldestKey);
  }

  const nonce = crypto.randomBytes(32).toString('hex');
  const hash = sha256Hex(nonce);
  pendingNonces.set(hash, { expiresAt: now + STATE_TTL_MS });
  return nonce;
}

export function consumeOAuthNonce(cookieNonce: string | undefined): boolean {
  if (!cookieNonce || cookieNonce.length < 32) return false;
  const hash = sha256Hex(cookieNonce);
  const entry = pendingNonces.get(hash);
  if (!entry) return false;
  pendingNonces.delete(hash);
  return entry.expiresAt > Date.now();
}

/**
 * Fallback for single-user personal terminal when cross-site iframe cookie
 * partitioning drops the nonce cookie between the iframe and top-level popup.
 * Always pair with strict FT_USER_ID verification after token exchange.
 */
export function consumeAnyActiveNonce(): boolean {
  const now = Date.now();
  for (const [key, entry] of pendingNonces.entries()) {
    pendingNonces.delete(key);
    if (entry.expiresAt > now) {
      return true;
    }
  }
  return false;
}

export function saveFlattradeSession(
  sessionId: string,
  jKey: string,
  userId: string,
): void {
  const now = Date.now();
  for (const [key, entry] of sessions.entries()) {
    if (entry.expiresAt <= now) sessions.delete(key);
  }
  while (sessions.size >= MAX_SESSIONS) {
    const oldestKey = sessions.keys().next().value;
    if (!oldestKey) break;
    sessions.delete(oldestKey);
  }
  sessions.set(sessionId, {
    jKey,
    userId,
    createdAt: now,
    expiresAt: now + SESSION_TTL_MS,
  });
}

export function getFlattradeSession(sessionId: string | undefined): FlattradeSession | null {
  if (!sessionId) return null;
  const entry = sessions.get(sessionId);
  if (!entry) return null;
  if (entry.expiresAt <= Date.now()) {
    sessions.delete(sessionId);
    return null;
  }
  return entry;
}

export function deleteFlattradeSession(sessionId: string | undefined): void {
  if (sessionId) sessions.delete(sessionId);
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function renderOAuthCallbackHtml(
  success: boolean,
  errorMessage?: string,
): string {
  const payload = success
    ? { type: 'OAUTH_AUTH_SUCCESS' }
    : { type: 'OAUTH_AUTH_ERROR', error: errorMessage || 'Authentication failed' };
  const safeJson = JSON.stringify(payload).replace(/</g, '\\u003c');
  const titleText = success ? 'Flattrade Connected' : 'Flattrade Connection Failed';
  const detailText = success
    ? 'Your Flattrade session is verified. This window will close automatically.'
    : escapeHtml(errorMessage || 'Authentication failed. Check your Flattrade API settings and try again.');

  return `<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <title>Flattrade Authentication</title>
    <style>
      body { font-family: system-ui, sans-serif; background: #0B0F17; color: #E2E8F0; display: grid; place-items: center; min-height: 100vh; margin: 0; padding: 24px; box-sizing: border-box; }
      .card { max-width: 440px; width: 100%; background: #0F1520; border: 1px solid #1E293B; border-radius: 10px; padding: 24px; text-align: center; }
      h1 { font-size: 16px; margin: 0 0 10px; color: ${success ? '#34D399' : '#FBBF24'}; }
      p { font-size: 13px; line-height: 1.5; color: #CBD5E1; margin: 0 0 16px; word-break: break-word; }
      button { background: #0284C7; color: #fff; border: 0; border-radius: 6px; padding: 8px 16px; font-size: 13px; font-weight: 600; cursor: pointer; }
      button:hover { background: #0EA5E9; }
    </style>
  </head>
  <body>
    <div class="card">
      <h1>${titleText}</h1>
      <p>${detailText}</p>
      <button type="button" onclick="window.close()">Close Window</button>
    </div>
    <script>
      (function () {
        var msg = ${safeJson};
        if (window.opener) {
          try {
            window.opener.postMessage(msg, window.location.origin);
          } catch (e) {}
          if (${success ? 'true' : 'false'}) {
            window.close();
          }
        } else if (${success ? 'true' : 'false'}) {
          window.location.href = '/';
        }
      })();
    </script>
  </body>
</html>`;
}
