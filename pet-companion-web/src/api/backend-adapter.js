import { createLocalPetAdapter } from './local-adapter.js';

export const DEFAULT_FETCH_TIMEOUT_MS = 10_000;
const LEGACY_FALLBACK_STATUSES = new Set([404, 405, 501]);

function createLinkedTimeout(timeoutMs, externalSignal) {
  if (typeof AbortController !== 'function') {
    return {
      signal: externalSignal,
      cleanup() {},
      isTimedOut: () => false,
    };
  }

  const controller = new AbortController();
  let timedOut = false;

  const onExternalAbort = () => {
    controller.abort(externalSignal?.reason);
  };

  if (externalSignal) {
    if (externalSignal.aborted) {
      controller.abort(externalSignal.reason);
    } else {
      externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }
  }

  const timer =
    Number.isFinite(timeoutMs) && timeoutMs > 0
      ? setTimeout(() => {
          timedOut = true;
          controller.abort(new Error('companion_request_timeout'));
        }, timeoutMs)
      : null;

  return {
    signal: controller.signal,
    isTimedOut: () => timedOut,
    cleanup() {
      if (timer !== null) {
        clearTimeout(timer);
      }
      if (externalSignal) {
        externalSignal.removeEventListener('abort', onExternalAbort);
      }
    },
  };
}

function resolveNonLiveStatus(data) {
  const rawStatus = data?.backendStatus ?? data?.companion?.backendStatus;
  if (typeof rawStatus === 'string') {
    const normalized = rawStatus.trim().toLowerCase();
    if (normalized && normalized !== 'live') {
      return normalized;
    }
  }
  if (rawStatus && typeof rawStatus === 'object') {
    if (typeof rawStatus.status === 'string') {
      const normalized = rawStatus.status.trim().toLowerCase();
      if (normalized && normalized !== 'live') {
        return normalized;
      }
    }
    if (rawStatus.degraded === true) {
      return 'degraded';
    }
  }
  if (
    data?.degraded === true ||
    data?.companion?.degraded === true ||
    data?.dataSource === 'local-fallback' ||
    String(data?.loopMode ?? '').toLowerCase().includes('degraded') ||
    String(data?.adapterLabel ?? '').toLowerCase().includes('degraded')
  ) {
    return 'degraded';
  }
  return null;
}

function preserveDegradedMetadata(data, endpoint) {
  const nonLiveStatus = resolveNonLiveStatus(data);
  if (!nonLiveStatus) {
    return data;
  }

  const rawBackendStatus = data?.backendStatus;
  const existingObj =
    rawBackendStatus && typeof rawBackendStatus === 'object' ? rawBackendStatus : {};

  return {
    ...data,
    degraded: true,
    backendStatus: {
      source: 'backend',
      endpoint,
      retryable: true,
      ...existingObj,
      status: nonLiveStatus,
      degraded: true,
      reason:
        existingObj.reason ||
        (typeof rawBackendStatus === 'string' ? rawBackendStatus : null) ||
        `backend_${nonLiveStatus}`,
    },
  };
}

async function getFallbackState(fallback) {
  try {
    return await fallback.getCompanionState();
  } catch {
    return createLocalPetAdapter().getCompanionState();
  }
}

function buildDegradedState(fallbackState, { reason, endpoint, legacyEndpoint }) {
  const normalizedReason = String(reason || 'backend_unavailable').trim() || 'backend_unavailable';
  const attemptedEndpoints = [endpoint, legacyEndpoint].filter(Boolean);

  return {
    ...fallbackState,
    loopMode: 'Degraded backend snapshot',
    adapterLabel: 'Degraded backend snapshot',
    loopHint:
      'Backend companion state is unavailable. This labeled degraded snapshot keeps the surface explorable, but it is not live backend data.',
    recentSignals: [
      `Backend sync failed: ${normalizedReason}.`,
      'Retry after the companion backend recovers to restore live state.',
      ...(Array.isArray(fallbackState?.recentSignals) ? fallbackState.recentSignals : []),
    ],
    recentInteractions: [
      {
        kind: 'fallback',
        title: 'Degraded backend snapshot',
        detail: `The backend companion state could not be loaded from ${attemptedEndpoints.join(' -> ') || endpoint}. Showing a degraded backend snapshot instead.`,
        timestamp: new Date().toISOString(),
        source: 'Backend degraded',
      },
      ...(Array.isArray(fallbackState?.recentInteractions) ? fallbackState.recentInteractions : []).map((entry) => ({
        ...entry,
        source: `${entry?.source || 'Seed state adapter'} · degraded snapshot`,
      })),
    ],
    degraded: true,
    dataSource: 'local-fallback',
    backendStatus: {
      status: 'degraded',
      degraded: true,
      source: 'backend',
      reason: normalizedReason,
      endpoint,
      legacyEndpoint: legacyEndpoint || null,
      retryable: true,
    },
  };
}

function readStoredCredential(key) {
  try {
    return globalThis.sessionStorage?.getItem(key)?.trim() || '';
  } catch {
    return '';
  }
}

function resolveAdminSessionToken() {
  return String(globalThis.__ADMIN_SESSION_TOKEN__ || readStoredCredential('admin_session_token')).trim();
}

function resolveAdminApiKey() {
  return String(globalThis.__ADMIN_API_KEY__ || readStoredCredential('admin_api_key')).trim();
}

function buildActionHeaders() {
  const headers = {
    Accept: 'application/json',
    'Content-Type': 'application/json',
  };
  const sessionToken = resolveAdminSessionToken();
  const apiKey = resolveAdminApiKey();
  if (sessionToken) {
    headers['x-admin-session'] = sessionToken;
  }
  if (apiKey) {
    headers['x-api-key'] = apiKey;
  }
  return headers;
}

export function createBackendPetAdapter({
  endpoint = '/companion/state-v2',
  legacyEndpoint = '/companion/state',
  actionEndpoint = '/companion/actions',
  timeoutMs = DEFAULT_FETCH_TIMEOUT_MS,
  fetchImpl = globalThis.fetch?.bind(globalThis),
  fallback = createLocalPetAdapter(),
} = {}) {
  return {
    async getCompanionState({ signal: externalSignal } = {}) {
      if (typeof fetchImpl !== 'function') {
        return fallback.getCompanionState();
      }

      let attemptedLegacyEndpoint = false;
      const timeout = createLinkedTimeout(timeoutMs, externalSignal);

      try {
        const response = await fetchImpl(endpoint, {
          credentials: 'same-origin',
          signal: timeout.signal,
          headers: {
            Accept: 'application/json',
          },
        });
        if (!response.ok && legacyEndpoint && LEGACY_FALLBACK_STATUSES.has(response.status)) {
          attemptedLegacyEndpoint = true;
          const legacyResponse = await fetchImpl(legacyEndpoint, {
            credentials: 'same-origin',
            signal: timeout.signal,
            headers: {
              Accept: 'application/json',
            },
          });
          if (!legacyResponse.ok) {
            throw new Error(`companion_state_${legacyResponse.status}`);
          }
          const legacyData = await legacyResponse.json();
          if (!legacyData || typeof legacyData !== 'object') {
            throw new Error('companion_state_invalid');
          }
          return preserveDegradedMetadata(legacyData, legacyEndpoint);
        }
        if (!response.ok) {
          throw new Error(`companion_state_${response.status}`);
        }
        const data = await response.json();
        if (!data || typeof data !== 'object') {
          throw new Error('companion_state_invalid');
        }
        return preserveDegradedMetadata(data, endpoint);
      } catch (error) {
        if (externalSignal?.aborted && !timeout.isTimedOut()) {
          throw error;
        }
        const reason = timeout.isTimedOut()
          ? 'companion_request_timeout'
          : error instanceof Error
            ? error.message
            : 'backend_unavailable';
        const fallbackState = await getFallbackState(fallback);
        return buildDegradedState(fallbackState, {
          reason,
          endpoint,
          legacyEndpoint: attemptedLegacyEndpoint ? legacyEndpoint : null,
        });
      } finally {
        timeout.cleanup();
      }
    },

    async performAction(action, note, { signal: externalSignal } = {}) {
      if (typeof fetchImpl !== 'function') {
        return { ok: false, fallback: true };
      }

      const timeout = createLinkedTimeout(timeoutMs, externalSignal);

      try {
        const response = await fetchImpl(actionEndpoint, {
          method: 'POST',
          credentials: 'same-origin',
          signal: timeout.signal,
          headers: buildActionHeaders(),
          body: JSON.stringify({ action, note }),
        });

        if (!response.ok) {
          throw new Error(`companion_action_${response.status}`);
        }

        return await response.json();
      } catch (error) {
        if (timeout.isTimedOut()) {
          throw new Error('companion_request_timeout');
        }
        throw error;
      } finally {
        timeout.cleanup();
      }
    },
  };
}
