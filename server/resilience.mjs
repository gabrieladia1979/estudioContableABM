import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

const TRANSIENT_STATUS_CODES = new Set([408, 425, 429, 500, 502, 503, 504]);
const TRANSIENT_NETWORK_PATTERNS = /timeout|timed out|econnreset|etimedout|enotfound|eai_again|socket hang up|temporarily unavailable|rate limit|429|502|503|504/i;

export function isTransientError(error) {
  if (!error) return false;
  if (error.transient === true) return true;
  if (error.transient === false) return false;
  const status = Number(error.status || error.statusCode || error.responseCode || 0);
  if (TRANSIENT_STATUS_CODES.has(status)) return true;
  if (status >= 400 && status < 500) return false;
  const text = `${error.name || ''} ${error.code || ''} ${error.message || ''}`;
  return TRANSIENT_NETWORK_PATTERNS.test(text);
}

export function computeBackoffMs(attempt, { baseDelayMs = 400, maxDelayMs = 8000, jitterRatio = 0.2, random = Math.random } = {}) {
  const exp = Math.min(maxDelayMs, baseDelayMs * (2 ** Math.max(0, attempt - 1)));
  const jitter = exp * jitterRatio * (random() * 2 - 1);
  return Math.max(0, Math.round(exp + jitter));
}

export async function withExponentialBackoff(
  operation,
  {
    maxAttempts = 3,
    baseDelayMs = 400,
    maxDelayMs = 8000,
    jitterRatio = 0.2,
    shouldRetry = isTransientError,
    sleepImpl = ms => new Promise(resolve => setTimeout(resolve, ms)),
    onRetry = null,
    random = Math.random,
  } = {},
) {
  const attemptsLimit = Math.max(1, Math.min(8, Number(maxAttempts) || 3));
  let lastError;
  for (let attempt = 1; attempt <= attemptsLimit; attempt += 1) {
    try {
      const value = await operation(attempt);
      return { value, attempts: attempt };
    } catch (error) {
      lastError = error;
      const canRetry = attempt < attemptsLimit && shouldRetry(error, attempt);
      if (!canRetry) {
        if (error && typeof error === 'object') error.attempts = attempt;
        throw error;
      }
      const computedDelayMs = computeBackoffMs(attempt, { baseDelayMs, maxDelayMs, jitterRatio, random });
      const retryAfterMs = Number.isFinite(error?.retryAfterSeconds) && error.retryAfterSeconds > 0
        ? Math.round(error.retryAfterSeconds * 1000)
        : 0;
      const delayMs = retryAfterMs > 0
        ? Math.min(maxDelayMs, Math.max(computedDelayMs, retryAfterMs))
        : computedDelayMs;
      if (typeof onRetry === 'function') {
        onRetry({ attempt, nextAttempt: attempt + 1, delayMs, error });
      }
      await sleepImpl(delayMs);
    }
  }
  throw lastError;
}

export async function fetchWithRetry(
  url,
  init = {},
  { fetcher = fetch, retryOptions = {}, timeoutMs = null } = {},
) {
  const { value } = await withExponentialBackoff(async () => {
    const attemptInit = timeoutMs && !init.signal
      ? { ...init, signal: AbortSignal.timeout(timeoutMs) }
      : init;
    const response = await fetcher(url, attemptInit);
    if (TRANSIENT_STATUS_CODES.has(response.status)) {
      const retryAfterHeader = Number(response.headers?.get?.('retry-after'));
      await response.body?.cancel?.().catch(() => {});
      const err = new Error(`HTTP ${response.status} desde servicio externo`);
      err.status = response.status;
      err.transient = true;
      if (Number.isFinite(retryAfterHeader) && retryAfterHeader > 0) err.retryAfterSeconds = retryAfterHeader;
      throw err;
    }
    return response;
  }, retryOptions);
  return value;
}

export function createCircuitBreaker({ failureThreshold = 3, cooldownMs = 30_000, now = Date.now } = {}) {
  let state = 'CLOSED';
  let failures = 0;
  let openedAt = 0;
  let lastError = null;

  function status() {
    if (state === 'OPEN' && now() - openedAt >= cooldownMs) {
      state = 'HALF_OPEN';
    }
    return { state, failures, openedAt: openedAt || null, lastError };
  }

  async function execute(fn) {
    const current = status();
    if (current.state === 'OPEN') {
      const err = new Error(`Circuit breaker OPEN (${lastError || 'servicio degradado'})`);
      err.code = 'CIRCUIT_OPEN';
      err.transient = false;
      throw err;
    }
    try {
      const result = await fn();
      failures = 0;
      state = 'CLOSED';
      lastError = null;
      return result;
    } catch (error) {
      failures += 1;
      lastError = error?.message || 'Error externo';
      if (failures >= failureThreshold || current.state === 'HALF_OPEN') {
        state = 'OPEN';
        openedAt = now();
      }
      throw error;
    }
  }

  return { execute, status };
}

export async function readDeadLetterQueue(dlqPath) {
  try {
    const raw = await readFile(dlqPath, 'utf8');
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export async function enqueueDeadLetter(dlqPath, entry, { now = () => new Date().toISOString() } = {}) {
  if (!entry || typeof entry !== 'object') throw new Error('Entrada DLQ inválida');
  const queue = await readDeadLetterQueue(dlqPath);
  const key = String(entry.idempotencyKey || entry.id || '').trim();
  const timestamp = now();

  const normalized = {
    dlqId: key || `dlq-${queue.length + 1}`,
    pipeline: String(entry.pipeline || 'unknown'),
    idempotencyKey: key || null,
    payload: entry.payload || {},
    error: String(entry.error || 'Fallo no especificado').slice(0, 500),
    transient: Boolean(entry.transient),
    attempts: Number(entry.attempts) || 1,
    status: 'dead_letter',
    firstFailedAt: timestamp,
    lastFailedAt: timestamp,
  };

  const existingIndex = key ? queue.findIndex(item => item.idempotencyKey === key && item.pipeline === normalized.pipeline) : -1;
  if (existingIndex >= 0) {
    const prev = queue[existingIndex];
    queue[existingIndex] = {
      ...normalized,
      firstFailedAt: prev.firstFailedAt || timestamp,
      attempts: (Number(prev.attempts) || 0) + normalized.attempts,
    };
  } else {
    queue.push(normalized);
  }

  await mkdir(dirname(dlqPath), { recursive: true });
  await writeFile(dlqPath, JSON.stringify(queue, null, 2), 'utf8');
  return existingIndex >= 0 ? queue[existingIndex] : normalized;
}

export async function emitOperationalAlert(
  alert,
  {
    webhookUrl = process.env.ALERT_WEBHOOK_URL,
    fetcher = fetch,
    logPath = null,
    now = () => new Date().toISOString(),
  } = {},
) {
  const payload = {
    service: 'ABM Estudio Contable · Automation & BI',
    severity: alert?.severity || 'warning',
    pipeline: alert?.pipeline || 'system',
    title: String(alert?.title || 'Alerta operativa').slice(0, 180),
    detail: String(alert?.detail || '').slice(0, 1000),
    metadata: alert?.metadata || {},
    timestamp: now(),
  };

  if (logPath) {
    const existing = await readDeadLetterQueue(logPath);
    existing.push(payload);
    await mkdir(dirname(logPath), { recursive: true });
    await writeFile(logPath, JSON.stringify(existing.slice(-200), null, 2), 'utf8');
  }

  if (webhookUrl && /^https:\/\//i.test(webhookUrl)) {
    try {
      const response = await fetcher(webhookUrl, {
        method: 'POST',
        signal: AbortSignal.timeout(6000),
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      return { delivered: response.ok, status: response.status, payload };
    } catch (error) {
      return { delivered: false, error: error.message, payload };
    }
  }

  return { delivered: false, reason: 'no_webhook_configured', payload };
}
