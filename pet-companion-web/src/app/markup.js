/**
 * Pure markup-string builders for the pet companion surface.
 * Extracted from app.js to keep state/DOM logic concise and testable.
 */

import { escapeHtml, formatInteractionTimestamp } from './format.js';
import {
  INTERACTION_FILTER_ORDER,
  getFilterShortcut,
  getInteractionKindLabel,
  normalizeInteractionFilter,
  renderShortcutHelpItems,
} from './interaction.js';
import { normalizeState } from './state.js';

function parsePercentValue(value) {
  const match = String(value ?? '').trim().match(/^(\d{1,3})%$/);
  if (!match) {
    return null;
  }
  const num = Number.parseInt(match[1], 10);
  if (!Number.isFinite(num)) {
    return null;
  }
  return Math.max(0, Math.min(100, num));
}

export function resolveMoodSlug(moodLabel) {
  const label = String(moodLabel ?? '').trim().toLowerCase();
  if (label.includes('play') || label.includes('joy') || label.includes('happy') || label.includes('bright')) {
    return 'playful';
  }
  if (label.includes('alert') || label.includes('attentive')) {
    return 'alert';
  }
  if (
    label.includes('calm') ||
    label.includes('cozy') ||
    label.includes('rest') ||
    label.includes('settl') ||
    label.includes('comfort')
  ) {
    return 'calm';
  }
  if (label.includes('sleep') || label.includes('tired') || label.includes('low')) {
    return 'sleepy';
  }
  return 'curious';
}

export function renderMetrics(vitals) {
  return vitals
    .map((entry) => {
      const label = entry.label || 'State';
      const value = entry.value || 'Unknown';
      const pct = parsePercentValue(value);
      const meter =
        pct !== null
          ? `<div class="metric-meter" aria-hidden="true"><span class="metric-meter-fill" style="width:${pct}%"></span></div>`
          : '';

      return `
        <article class="metric-card">
          <span class="metric-label">${escapeHtml(label)}</span>
          <strong class="metric-value">${escapeHtml(value)}</strong>
          ${meter}
        </article>
      `;
    })
    .join('');
}

export function renderSignals(signals) {
  return signals
    .map((signal) => `<li class="signal-item">${escapeHtml(signal)}</li>`)
    .join('');
}

export function renderProactiveSignals(signals) {
  if (!signals.length) {
    return '<li class="signal-item">No proactive rituals are scheduled yet.</li>';
  }

  return signals
    .map((signal) => {
      const timing = signal.dueAt ? ` <span class="signal-time">${escapeHtml(signal.dueAt)}</span>` : '';
      return `<li class="signal-item"><strong>${escapeHtml(signal.label)}</strong>: ${escapeHtml(signal.detail)}${timing}</li>`;
    })
    .join('');
}

export function buildInteractionFilterOptions(interactions) {
  const counts = interactions.reduce(
    (accumulator, interaction) => {
      accumulator.all += 1;
      accumulator[interaction.kind] = (accumulator[interaction.kind] || 0) + 1;
      return accumulator;
    },
    { all: 0, pat: 0, feed: 0, wake: 0, signal: 0, fallback: 0 },
  );

  return INTERACTION_FILTER_ORDER.map((kind) => ({
    kind,
    label: getInteractionKindLabel(kind),
    count: counts[kind] || 0,
  }));
}

export function renderInteractionFilters(interactions, selectedFilter) {
  return buildInteractionFilterOptions(interactions)
    .map((option, index) => {
      const shortcut = getFilterShortcut(index);

      return `
        <button
          class="timeline-filter${option.kind === selectedFilter ? ' is-active' : ''}"
          type="button"
          data-role="timeline-filter"
          data-filter-kind="${escapeHtml(option.kind)}"
          data-filter-shortcut="${escapeHtml(shortcut.key)}"
          aria-pressed="${option.kind === selectedFilter ? 'true' : 'false'}"
        >
          <span>${escapeHtml(option.label)}</span>
          <span class="timeline-filter-shortcut" aria-hidden="true">${escapeHtml(shortcut.label)}</span>
          <span class="timeline-filter-count">${escapeHtml(option.count)}</span>
        </button>
      `;
    })
    .join('');
}

export function renderInteractions(interactions, selectedFilter) {
  const normalizedFilter = normalizeInteractionFilter(selectedFilter);
  const filteredInteractions =
    normalizedFilter === 'all'
      ? interactions
      : interactions.filter((interaction) => interaction.kind === normalizedFilter);

  if (filteredInteractions.length === 0) {
    const kindLower = getInteractionKindLabel(normalizedFilter).toLowerCase();
    return `
      <div class="timeline-empty" data-role="timeline-empty">
        <p class="timeline-empty-title">No ${escapeHtml(kindLower)} interactions yet.</p>
        <p class="timeline-empty-hint">
          Use Pat, Feed, or Wake above—or switch back to All—to log the next companion moment.
        </p>
      </div>
    `;
  }

  return filteredInteractions
    .map((interaction) => {
      const time = formatInteractionTimestamp(interaction.timestamp);
      const kindLabel = getInteractionKindLabel(interaction.kind);

      return `
        <article class="interaction-card interaction-card-${escapeHtml(interaction.kind)}">
          <div class="interaction-head">
            <div class="interaction-body">
              <h3 class="interaction-title">${escapeHtml(interaction.title)}</h3>
              <p class="interaction-detail">${escapeHtml(interaction.detail)}</p>
            </div>
            <div class="interaction-meta">
              <span class="interaction-kind interaction-kind-${escapeHtml(interaction.kind)}">${escapeHtml(kindLabel)}</span>
              <span class="interaction-source" title="${escapeHtml(interaction.source)}">${escapeHtml(interaction.source)}</span>
            </div>
          </div>
          <time
            class="interaction-time"
            ${time.machine ? `datetime="${escapeHtml(time.machine)}"` : ''}
            ${time.exact ? `title="${escapeHtml(time.exact)}"` : ''}
          >${escapeHtml(time.label)}</time>
        </article>
      `;
    })
    .join('');
}

function detectNonLiveBackendStatus(rawState, normalizedState) {
  const candidates = [rawState?.backendStatus, rawState?.companion?.backendStatus, normalizedState?.backendStatus];

  for (const candidate of candidates) {
    if (typeof candidate === 'string') {
      const status = candidate.trim().toLowerCase();
      if (status && status !== 'live') {
        return { status, reason: candidate.trim() };
      }
    } else if (candidate && typeof candidate === 'object') {
      if (typeof candidate.status === 'string') {
        const status = candidate.status.trim().toLowerCase();
        if (status && status !== 'live') {
          return { status, reason: candidate.reason || status };
        }
      }
      if (candidate.degraded === true) {
        return { status: 'degraded', reason: candidate.reason || 'backend_degraded' };
      }
    }
  }

  const loopText = `${rawState?.loopMode ?? ''} ${rawState?.adapterLabel ?? ''} ${normalizedState?.loopMode ?? ''} ${normalizedState?.adapterLabel ?? ''}`.toLowerCase();
  if (loopText.includes('offline')) {
    return { status: 'offline', reason: 'backend_offline' };
  }
  if (
    normalizedState?.degraded === true ||
    rawState?.degraded === true ||
    rawState?.companion?.degraded === true ||
    rawState?.dataSource === 'local-fallback' ||
    normalizedState?.dataSource === 'local-fallback' ||
    loopText.includes('degraded')
  ) {
    return {
      status: 'degraded',
      reason: normalizedState?.backendStatus?.reason || 'backend_degraded',
    };
  }

  return null;
}

export function applyDegradedStateGuards(rawState, normalizedState) {
  const nonLive = detectNonLiveBackendStatus(rawState, normalizedState);
  if (!nonLive) {
    return normalizedState;
  }

  const isOffline = nonLive.status === 'offline';
  const badgeValue = isOffline ? 'Offline' : 'Degraded';
  const fallbackDetail = isOffline
    ? 'Companion backend is offline; showing degraded state instead of live data.'
    : 'Companion backend is degraded; live sync is currently unavailable.';

  const highlightCards = Array.isArray(normalizedState.highlightCards)
    ? normalizedState.highlightCards.map((card) => {
        if (card.label === 'Connection' || card.value === 'Live link') {
          return {
            ...card,
            value: badgeValue,
            tone: 'warning',
            detail:
              card.detail && !/live/i.test(card.detail)
                ? card.detail
                : fallbackDetail,
          };
        }
        return card;
      })
    : [];

  const dataSourceLabel = /live/i.test(String(normalizedState.dataSourceLabel ?? ''))
    ? isOffline
      ? 'Offline snapshot'
      : 'Degraded backend snapshot'
    : normalizedState.dataSourceLabel;

  return {
    ...normalizedState,
    degraded: true,
    dataSourceLabel,
    backendStatus: {
      ...normalizedState.backendStatus,
      degraded: true,
      status: nonLive.status,
      reason: normalizedState.backendStatus?.reason || nonLive.reason,
    },
    highlightCards,
  };
}

export function renderDegradedPanel(state) {
  if (!state.degraded) {
    return '';
  }

  const attemptedEndpoints = [state.backendStatus.endpoint, state.backendStatus.legacyEndpoint].filter(Boolean).join(' -> ');
  const reason = String(state.backendStatus.reason || 'backend_unavailable');
  const needsAuthLink = reason.includes('401') || reason.includes('403');

  return `
    <section class="panel panel-degraded" role="status">
      <p class="section-label">Degraded mode</p>
      <h2>Backend companion state unavailable</h2>
      <p class="panel-copy">
        Showing a labeled degraded backend snapshot so the surface remains explorable without pretending the backend is healthy.
      </p>
      <ul class="signal-list">
        <li class="signal-item"><strong>Surface source:</strong> ${escapeHtml(state.dataSourceLabel)}</li>
        <li class="signal-item"><strong>Backend error:</strong> ${escapeHtml(reason)}</li>
        ${attemptedEndpoints ? `<li class="signal-item"><strong>Attempted endpoints:</strong> ${escapeHtml(attemptedEndpoints)}</li>` : ''}
        <li class="signal-item"><strong>Retry:</strong> ${escapeHtml(state.retryGuidance)}</li>
        ${needsAuthLink ? '<li class="signal-item"><strong>Authentication:</strong> <a href="/admin" data-role="degraded-admin-link">Sign in at /admin</a> to restore authenticated companion sync.</li>' : ''}
      </ul>
    </section>
  `;
}

export function renderHighlightCards(cards) {
  return cards
    .map(
      (card) => `
        <article class="hero-highlight hero-highlight-${escapeHtml(card.tone)}">
          <span class="hero-highlight-label">${escapeHtml(card.label)}</span>
          <strong class="hero-highlight-value">${escapeHtml(card.value)}</strong>
          <p class="hero-highlight-detail">${escapeHtml(card.detail)}</p>
        </article>
      `,
    )
    .join('');
}

export function createStateMarkup(rawState, selectedFilter = 'all', reaction = null) {
  const state = applyDegradedStateGuards(rawState, normalizeState(rawState));
  const normalizedFilter = normalizeInteractionFilter(selectedFilter);
  const moodSlug = resolveMoodSlug(state.mood.label);
  const reactionClass = reaction?.action ? ` is-reacting is-reacting-${escapeHtml(reaction.action)}` : '';
  const reactionBadge = reaction?.label
    ? `<span class="pet-reaction-badge" data-role="pet-reaction">${escapeHtml(reaction.label)}</span>`
    : '';

  return `
    ${renderDegradedPanel(state)}
    <div class="panel-grid">
      <section class="panel panel-highlights" aria-labelledby="surface-status-heading">
        <div class="panel-copy-stack">
          <p class="section-label">Surface status</p>
          <h2 id="surface-status-heading">Companion rhythm at a glance</h2>
          <p class="panel-copy">
            A quick read on connection health, bond direction, next ritual, and the recent timeline cadence.
          </p>
        </div>
        <div class="hero-highlight-grid">
          ${renderHighlightCards(state.highlightCards)}
        </div>
      </section>

      <section class="panel panel-pet" aria-labelledby="companion-name">
        <div class="pet-avatar-stage">
          <button
            class="pet-avatar${reactionClass}"
            type="button"
            data-role="avatar-pat"
            data-mood="${escapeHtml(moodSlug)}"
            data-degraded="${state.degraded ? 'true' : 'false'}"
            aria-label="Send a quick pat to ${escapeHtml(state.petName)}"
            title="Click to pat ${escapeHtml(state.petName)}"
          >
            <span class="pet-core" aria-hidden="true">
              <span class="pet-face">
                <span class="pet-eyes">
                  <span class="pet-eye"></span>
                  <span class="pet-eye"></span>
                </span>
                <span class="pet-cheeks">
                  <span class="pet-cheek"></span>
                  <span class="pet-cheek"></span>
                </span>
                <span class="pet-mouth"></span>
              </span>
            </span>
          </button>
          ${reactionBadge}
        </div>
        <div class="panel-copy-stack">
          <p class="section-label">Companion</p>
          <h2 id="companion-name">${escapeHtml(state.petName)}</h2>
          <p class="status-line">${escapeHtml(state.statusLine)}</p>
          <dl class="meta-list">
            <div>
              <dt>Loop mode</dt>
              <dd>${escapeHtml(state.loopMode)}</dd>
            </div>
            <div>
              <dt>Last check-in</dt>
              <dd>${escapeHtml(state.lastCheckIn)}</dd>
            </div>
            <div>
              <dt>Profile</dt>
              <dd>${escapeHtml(
                [state.profile.species, state.profile.archetype].filter(Boolean).join(' · ') || 'Companion profile',
              )}</dd>
            </div>
            <div>
              <dt>Connection</dt>
              <dd>${escapeHtml(state.dataSourceLabel)}</dd>
            </div>
          </dl>
        </div>
      </section>

      <section class="panel panel-mood" aria-labelledby="mood-heading">
        <p class="section-label">Mood</p>
        <h2 id="mood-heading">${escapeHtml(state.mood.label)}</h2>
        <p class="panel-copy">${escapeHtml(state.mood.note)}</p>
        <p class="hint-text">${escapeHtml(state.loopHint)}</p>
      </section>

      <section class="panel panel-arc" aria-labelledby="arc-heading">
        <p class="section-label">Pet arc</p>
        <h2 id="arc-heading">${escapeHtml(state.relationship.level)}</h2>
        <p class="panel-copy">${escapeHtml(state.relationship.note)}</p>
        <ul class="signal-list">
          <li class="signal-item"><strong>Stage:</strong> ${escapeHtml(state.progress.progressLabel)}</li>
          <li class="signal-item"><strong>Ritual:</strong> ${escapeHtml(state.onboarding.title)}</li>
          <li class="signal-item">${escapeHtml(state.onboarding.detail)}</li>
          ${
            state.progress.nextMilestone
              ? `<li class="signal-item"><strong>Next milestone:</strong> ${escapeHtml(state.progress.nextMilestone)}</li>`
              : ''
          }
        </ul>
      </section>

      <section class="panel panel-memory" aria-labelledby="memory-heading">
        <p class="section-label">Memory summary</p>
        <h2 id="memory-heading">${escapeHtml(state.memoryTitle)}</h2>
        <p class="panel-copy">${escapeHtml(state.memorySummary)}</p>
        <ul class="signal-list">
          ${renderSignals(state.recentSignals)}
        </ul>
      </section>

      <section class="panel panel-rituals" aria-labelledby="ritual-heading">
        <p class="section-label">Active rituals</p>
        <h2 id="ritual-heading">Proactive signals</h2>
        <ul class="signal-list">
          ${renderProactiveSignals(state.proactiveSignals)}
        </ul>
      </section>

      <section class="panel panel-history" aria-labelledby="timeline-heading">
        <p class="section-label">Recent interactions</p>
        <h2 id="timeline-heading">Companion timeline</h2>
        <div class="timeline-filter-bar" data-role="timeline-filter-bar">
          ${renderInteractionFilters(state.recentInteractions, normalizedFilter)}
        </div>
        <div class="interaction-list" data-role="interaction-list">
          ${renderInteractions(state.recentInteractions, normalizedFilter)}
        </div>
      </section>

      <section class="panel panel-wide" aria-labelledby="widgets-heading">
        <p class="section-label">State widgets</p>
        <h2 id="widgets-heading">Pet loop snapshot</h2>
        <div class="metric-grid">
          ${renderMetrics(state.vitals)}
        </div>
      </section>
    </div>
  `;
}

export function createActionErrorMarkup(actionLabel, error) {
  const message = error instanceof Error && error.message ? error.message : 'Unknown adapter error';
  const isAuthError = message.includes('401') || message.includes('403');
  const guidance = isAuthError
    ? 'Sign in through the Admin console or provide a valid admin session to publish actions.'
    : 'Your draft note was preserved so you can retry once the companion backend responds.';

  return `
    <div class="action-error-copy">
      <p class="action-error-title">${escapeHtml(actionLabel)} action could not be sent</p>
      <p class="action-error-detail">${escapeHtml(guidance)} <code class="action-error-code">${escapeHtml(message)}</code></p>
    </div>
    <div class="action-error-controls">
      <button class="action-error-button is-primary" type="button" data-role="action-error-retry">Retry ${escapeHtml(actionLabel)}</button>
      ${isAuthError ? '<a class="action-error-button" href="/admin" data-role="action-error-admin-link">Admin login</a>' : ''}
      <button class="action-error-button" type="button" data-role="action-error-dismiss">Dismiss</button>
    </div>
  `;
}

export function createErrorMarkup(error) {
  const message = error instanceof Error ? error.message : 'Unknown adapter error';
  const isAuthError = message.includes('401') || message.includes('403');

  return `
    <section class="panel panel-error" role="alert">
      <p class="section-label">Adapter state</p>
      <h2>Companion unavailable</h2>
      <p class="panel-copy">${escapeHtml(message)}</p>
      <p class="hint-text">
        ${
          isAuthError
            ? 'Your admin session is missing or expired. Sign in at /admin and retry loading companion state.'
            : 'The surface stays bootable even when the local adapter cannot provide state.'
        }
      </p>
      <div class="action-error-controls">
        <button class="action-error-button is-primary" type="button" data-role="state-error-retry">Retry</button>
        <a class="action-error-button" href="/admin" data-role="state-error-admin-link">Admin login</a>
      </div>
    </section>
  `;
}

export function createLoadingSkeletonMarkup() {
  return `
    <div class="loading-panel" role="status" aria-label="Loading local companion state">
      <span class="sr-only">Loading local companion state...</span>
      <div class="skeleton-grid" aria-hidden="true">
        <div class="skeleton-card skeleton-wide">
          <div class="skeleton-line skeleton-short"></div>
          <div class="skeleton-line skeleton-medium"></div>
          <div class="skeleton-row">
            <div class="skeleton-tile"></div>
            <div class="skeleton-tile"></div>
            <div class="skeleton-tile"></div>
            <div class="skeleton-tile"></div>
          </div>
        </div>
        <div class="skeleton-card skeleton-span-7">
          <div class="skeleton-line skeleton-short"></div>
          <div class="skeleton-line skeleton-long"></div>
          <div class="skeleton-line skeleton-medium"></div>
        </div>
        <div class="skeleton-card skeleton-span-5">
          <div class="skeleton-line skeleton-short"></div>
          <div class="skeleton-line skeleton-long"></div>
        </div>
      </div>
    </div>
  `;
}

export function createShellMarkup() {
  return `
    <main class="companion-shell" data-surface="pet-companion">
      <a class="skip-link" href="#companion-stage">Skip to companion state</a>
      <section class="hero-card">
        <div class="hero-copy">
          <p class="eyebrow">Pet companion surface</p>
          <h1>A calm browser companion with a readable ritual loop</h1>
          <p class="hero-note">
            This surface turns companion mood, memory, rituals, and interaction history into one pet-facing view that
            can stay understandable even when the backend drops into degraded snapshot mode.
          </p>
        </div>
        <div class="hero-actions">
          <div class="hero-utility-row">
            <span class="status-pill" data-role="adapter-status">Adapter: seed state adapter</span>
            <button
              class="shortcut-help-toggle"
              type="button"
              data-role="shortcut-help-toggle"
              aria-expanded="false"
              aria-controls="shortcut-help-card"
            >
              Shortcuts ?
            </button>
          </div>
          <section
            class="shortcut-help"
            id="shortcut-help-card"
            data-role="shortcut-help"
            role="dialog"
            aria-modal="true"
            aria-labelledby="shortcut-help-heading"
            hidden
          >
            <div class="shortcut-help-header">
              <p class="shortcut-help-title" id="shortcut-help-heading" data-role="shortcut-help-title" tabindex="0">Keyboard shortcuts</p>
              <button
                class="shortcut-help-close"
                type="button"
                data-role="shortcut-help-close"
                aria-label="Close shortcut help"
              >
                Close
              </button>
            </div>
            ${renderShortcutHelpItems()}
          </section>
          <div class="sr-only" data-role="live-region" aria-live="polite" aria-atomic="true"></div>
          <div class="note-stack">
            <label class="note-label" data-role="action-note-label" for="action-note">Interaction note</label>
            <textarea
              class="note-input"
              id="action-note"
              data-role="action-note"
              rows="3"
              maxlength="160"
              aria-describedby="action-note-hint action-note-status"
              placeholder="Optional note for the next pat, feed, or wake."
            ></textarea>
            <p class="note-hint" id="action-note-hint" data-role="action-note-hint">Optional context travels into the companion timeline.</p>
            <div class="note-actions">
              <div class="note-status" id="action-note-status" data-role="action-note-status" data-status-tone="idle">
                <span class="note-status-label" data-role="action-note-status-label">Composer idle</span>
                <span class="note-status-detail" data-role="action-note-status-detail">
                  Select Pat, Feed, or Wake to focus the draft composer.
                </span>
              </div>
              <button class="note-clear-button" type="button" data-role="action-note-clear">Clear draft</button>
            </div>
            <div class="composer-templates" data-role="composer-templates" hidden></div>
            <div class="composer-template-actions" data-role="composer-template-actions" hidden></div>
            <div class="composer-guide" data-role="composer-guide" hidden></div>
          </div>
          <div class="companion-actions" data-role="action-buttons">
            <button class="action-button" type="button" data-action="pat">Pat</button>
            <button class="action-button" type="button" data-action="feed">Feed</button>
            <button class="action-button" type="button" data-action="wake">Wake</button>
          </div>
          <button class="refresh-button" type="button" data-action="refresh">Refresh mood</button>
        </div>
      </section>

      <div class="action-error-banner" data-role="action-error" role="alert" hidden></div>

      <section class="companion-stage" id="companion-stage" tabindex="-1" data-role="content">
        ${createLoadingSkeletonMarkup()}
      </section>
    </main>
  `;
}
