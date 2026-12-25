import { createLocalPetAdapter } from './api/local-adapter.js';
import { formatInteractionTimestamp } from './app/format.js';
import {
  INTERACTION_FILTER_ORDER,
  getComposerCopy,
  getComposerGuide,
  getComposerStatus,
  getComposerSubmitBlockedMessage,
  getComposerTemplates,
  getInteractionKindLabel,
  inferInteractionKind,
  isActionFilter,
  normalizeInteractionFilter,
  normalizeInteractionKind,
} from './app/interaction.js';
import { composerSignature, syncComposerContextDom } from './app/composer.js';
import { normalizeBackendStatus, normalizeState } from './app/state.js';
import {
  applyDegradedStateGuards,
  createActionErrorMarkup,
  createErrorMarkup,
  createStateMarkup,
  createShellMarkup,
  renderDegradedPanel,
  renderInteractions,
  renderProactiveSignals,
  resolveMoodSlug,
} from './app/markup.js';

const RENDER_CLEANUP = Symbol('petCompanionCleanup');
const MAX_NOTE_LENGTH = 160;
const REACTION_LABELS = {
  pat: 'Happy purr!',
  feed: 'Snack enjoyed!',
  wake: 'Perked right up!',
};

export async function renderPetCompanion(target, { adapter = createLocalPetAdapter() } = {}) {
  if (!target) {
    throw new Error('A target element is required to render the pet companion surface.');
  }

  if (typeof target[RENDER_CLEANUP] === 'function') {
    target[RENDER_CLEANUP]();
  }

  target.innerHTML = createShellMarkup();

  const ownerDocument = target.ownerDocument;
  const content = target.querySelector('[data-role="content"]');
  const actionError = target.querySelector('[data-role="action-error"]');
  const refreshButton = target.querySelector('[data-action="refresh"]');
  const adapterStatus = target.querySelector('[data-role="adapter-status"]');
  const shortcutHelpToggle = target.querySelector('[data-role="shortcut-help-toggle"]');
  const shortcutHelp = target.querySelector('[data-role="shortcut-help"]');
  const shortcutHelpTitle = target.querySelector('[data-role="shortcut-help-title"]');
  const shortcutHelpClose = target.querySelector('[data-role="shortcut-help-close"]');
  const liveRegion = target.querySelector('[data-role="live-region"]');
  const actionNote = target.querySelector('[data-role="action-note"]');
  const actionNoteLabel = target.querySelector('[data-role="action-note-label"]');
  const actionNoteHint = target.querySelector('[data-role="action-note-hint"]');
  const actionNoteStatus = target.querySelector('[data-role="action-note-status"]');
  const actionNoteStatusLabel = target.querySelector('[data-role="action-note-status-label"]');
  const actionNoteStatusDetail = target.querySelector('[data-role="action-note-status-detail"]');
  const actionNoteClear = target.querySelector('[data-role="action-note-clear"]');
  const composerTemplates = target.querySelector('[data-role="composer-templates"]');
  const composerTemplateActions = target.querySelector('[data-role="composer-template-actions"]');
  const composerGuide = target.querySelector('[data-role="composer-guide"]');
  const actionButtons = [...target.querySelectorAll('[data-role="action-buttons"] [data-action]')];
  let selectedTimelineFilter = 'all';
  let latestState = null;
  let pendingTemplateValue = null;
  let showShortcutHelp = false;
  let lastAnnouncement = '';
  let isBusy = false;
  let isDestroyed = false;
  let loadGeneration = 0;
  let activeLoadController = null;
  let activeReaction = null;
  let reactionTimer = null;
  let lastComposerSignature = null;

  function setAdapterStatus(message, { degraded = false } = {}) {
    if (!adapterStatus) {
      return;
    }
    adapterStatus.textContent = message;
    adapterStatus.classList.toggle('is-degraded', degraded);
  }

  function clearActionError() {
    if (!actionError) {
      return;
    }
    actionError.innerHTML = '';
    actionError.hidden = true;
  }

  function bindStateErrorControls() {
    content?.querySelector('[data-role="state-error-retry"]')?.addEventListener('click', () => {
      void loadState();
    });
  }

  function showActionError(action, error) {
    if (!actionError || !latestState) {
      content.innerHTML = createErrorMarkup(error);
      bindStateErrorControls();
      return;
    }
    actionError.innerHTML = createActionErrorMarkup(getInteractionKindLabel(action), error);
    actionError.hidden = false;
    actionError.querySelector('[data-role="action-error-retry"]')?.addEventListener('click', () => {
      void triggerAction(action);
    });
    actionError.querySelector('[data-role="action-error-dismiss"]')?.addEventListener('click', () => {
      clearActionError();
      actionNote?.focus();
    });
  }

  function isEditableTarget(node) {
    if (!node || typeof node !== 'object') {
      return false;
    }
    if ('tagName' in node && ['INPUT', 'TEXTAREA', 'SELECT'].includes(String(node.tagName).toUpperCase())) {
      return true;
    }
    if (node.isContentEditable === true) {
      return true;
    }
    if (typeof node.getAttribute === 'function') {
      const ce = node.getAttribute('contenteditable');
      if (ce === '' || String(ce).toLowerCase() === 'true') {
        return true;
      }
    }
    if (typeof node.closest === 'function') {
      return Boolean(node.closest('[contenteditable=""], [contenteditable="true"]'));
    }
    return false;
  }

  function getFocusableTarget(node) {
    if (!node || typeof node !== 'object' || !('closest' in node)) {
      return null;
    }

    return node.closest(
      'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"]), [contenteditable="true"]',
    );
  }

  function syncLinkedActionButtons() {
    const mergeBlocked = Boolean(pendingTemplateValue);
    actionButtons.forEach((button) => {
      const action = button.getAttribute('data-action');
      const linked = action === selectedTimelineFilter;
      button.classList.toggle('is-linked', linked);
      button.classList.toggle('is-merge-blocked', mergeBlocked);
      button.setAttribute('data-filter-linked', linked ? 'true' : 'false');
      if (mergeBlocked) {
        button.setAttribute('aria-disabled', 'true');
      } else {
        button.removeAttribute('aria-disabled');
      }
    });
  }

  function announce(message) {
    const text = String(message ?? '').trim();
    if (!liveRegion || !text) {
      return;
    }
    if (lastAnnouncement === text) {
      liveRegion.textContent = '';
    }
    lastAnnouncement = text;
    liveRegion.textContent = text;
  }

  function syncShortcutHelp() {
    if (shortcutHelpToggle) {
      shortcutHelpToggle.setAttribute('aria-expanded', showShortcutHelp ? 'true' : 'false');
      shortcutHelpToggle.classList.toggle('is-active', showShortcutHelp);
    }
    if (shortcutHelp) {
      shortcutHelp.hidden = !showShortcutHelp;
    }
  }

  function focusShortcutHelpBoundary(reverse = false) {
    const focusables = [shortcutHelpTitle, shortcutHelpClose].filter(Boolean);
    const targetNode = reverse ? focusables[focusables.length - 1] : focusables[0];
    targetNode?.focus();
  }

  function setShortcutHelpVisible(nextVisible, announcement, { moveFocus = false } = {}) {
    showShortcutHelp = nextVisible;
    syncShortcutHelp();
    if (moveFocus) {
      if (nextVisible) {
        shortcutHelpTitle?.focus();
      } else {
        shortcutHelpToggle?.focus();
      }
    }
    announce(announcement);
  }

  function isShortcutHelpTarget(node) {
    return Boolean(node && (shortcutHelp?.contains(node) || shortcutHelpToggle?.contains(node)));
  }

  function syncTimelineInPlace() {
    const interactionList = content?.querySelector('[data-role="interaction-list"]');
    const filterBar = content?.querySelector('[data-role="timeline-filter-bar"]');
    if (!latestState || !interactionList || !filterBar) {
      return false;
    }

    const filterButtons = [...filterBar.querySelectorAll('[data-role="timeline-filter"]')];
    filterButtons.forEach((button) => {
      const active = button.getAttribute('data-filter-kind') === selectedTimelineFilter;
      button.classList.toggle('is-active', active);
      button.setAttribute('aria-pressed', active ? 'true' : 'false');
    });
    interactionList.innerHTML = renderInteractions(latestState.recentInteractions, selectedTimelineFilter);
    syncLinkedActionButtons();
    syncComposerContext();
    return true;
  }

  function setTimelineFilter(nextFilter, { announcement } = {}) {
    const normalized = normalizeInteractionFilter(nextFilter);
    if (normalized === selectedTimelineFilter) {
      return;
    }
    clearPendingTemplateAction();
    selectedTimelineFilter = normalized;
    if (!syncTimelineInPlace()) {
      renderCurrentState();
    }
    announce(announcement);
  }

  function clearPendingTemplateAction() {
    pendingTemplateValue = null;
  }

  function clearDraft() {
    actionNote.value = '';
    actionNote.focus();
    clearPendingTemplateAction();
    syncLinkedActionButtons();
    syncComposerContext();
    announce('Draft cleared.');
  }

  function applyTemplateToDraft(mode) {
    if (!pendingTemplateValue) {
      return;
    }

    const existingValue = actionNote.value.trim();
    if (mode === 'append' && existingValue) {
      actionNote.value = `${existingValue}\n${pendingTemplateValue}`.slice(0, MAX_NOTE_LENGTH);
    } else {
      actionNote.value = pendingTemplateValue.slice(0, MAX_NOTE_LENGTH);
    }

    actionNote.focus();
    clearPendingTemplateAction();
    syncLinkedActionButtons();
    syncComposerContext();
    announce(
      `${getInteractionKindLabel(selectedTimelineFilter)} template ${mode === 'append' ? 'appended to' : 'replaced'} draft.`,
    );
  }

  function setPendingTemplateValue(value) {
    pendingTemplateValue = value;
  }

  const composerRefs = {
    actionNote,
    actionNoteLabel,
    actionNoteHint,
    actionNoteStatus,
    actionNoteStatusLabel,
    actionNoteStatusDetail,
    actionNoteClear,
    composerTemplates,
    composerTemplateActions,
    composerGuide,
  };

  function syncComposerContext(force = true) {
    const signature = composerSignature(selectedTimelineFilter, pendingTemplateValue);
    const shouldRebuild = force || signature !== lastComposerSignature;
    lastComposerSignature = signature;
    syncComposerContextDom({
      refs: composerRefs,
      selectedTimelineFilter,
      pendingTemplateValue,
      isBusy,
      shouldRebuild,
      clearPendingTemplateAction,
      applyTemplateToDraft,
      setPendingTemplateValue,
      setTimelineFilter,
      syncLinkedActionButtons,
      announce,
      syncComposerContext,
    });
  }

  function setControlsDisabled(disabled) {
    isBusy = disabled;
    refreshButton.disabled = disabled;
    actionButtons.forEach((button) => {
      button.disabled = disabled;
    });
    if (actionNote) {
      actionNote.disabled = disabled;
    }
    if (actionNoteClear) {
      actionNoteClear.disabled = disabled || (!actionNote?.value.trim() && !pendingTemplateValue);
    }
    const secondaryControls = target.querySelectorAll(
      '[data-role="composer-template"], [data-role="template-merge-action"], [data-role="composer-shortcut"], [data-role="timeline-filter"], [data-role="avatar-pat"]',
    );
    secondaryControls.forEach((control) => {
      control.disabled = disabled;
    });
  }

  function pulseReaction(action) {
    if (isDestroyed) {
      return;
    }
    if (reactionTimer) {
      clearTimeout(reactionTimer);
    }
    activeReaction = { action, label: REACTION_LABELS[action] || 'Noted!' };
    reactionTimer = setTimeout(() => {
      if (isDestroyed) {
        return;
      }
      activeReaction = null;
      reactionTimer = null;
      content?.querySelector('[data-role="avatar-pat"]')?.classList.remove('is-reacting', `is-reacting-${action}`);
      content?.querySelector('[data-role="pet-reaction"]')?.remove();
    }, 2400);
  }

  actionNote?.addEventListener('input', () => {
    if (pendingTemplateValue) {
      clearPendingTemplateAction();
      syncLinkedActionButtons();
    }
    syncComposerContext(false);
  });

  actionNoteClear?.addEventListener('click', () => {
    clearDraft();
  });

  shortcutHelpToggle?.addEventListener('click', () => {
    setShortcutHelpVisible(!showShortcutHelp, `Shortcut help ${showShortcutHelp ? 'closed' : 'opened'}.`, {
      moveFocus: true,
    });
  });

  shortcutHelpClose?.addEventListener('click', () => {
    setShortcutHelpVisible(false, 'Shortcut help closed.', { moveFocus: true });
  });

  function handleDocumentClick(event) {
    if (!showShortcutHelp || isShortcutHelpTarget(event.target)) {
      return;
    }

    const focusableTarget = getFocusableTarget(event.target);
    const activeElementInsideHelp = Boolean(shortcutHelp?.contains(ownerDocument.activeElement));
    setShortcutHelpVisible(false, 'Shortcut help closed.', {
      moveFocus: !focusableTarget && activeElementInsideHelp,
    });
  }

  function handleDocumentKeydown(event) {
    if (isDestroyed) {
      return;
    }

    if (event.key === 'Escape' && pendingTemplateValue) {
      event.preventDefault();
      clearPendingTemplateAction();
      syncLinkedActionButtons();
      syncComposerContext();
      announce('Template merge cancelled.');
      return;
    }

    if (event.key === 'Escape' && showShortcutHelp) {
      event.preventDefault();
      setShortcutHelpVisible(false, 'Shortcut help closed.', { moveFocus: true });
      return;
    }

    if (event.key === 'Tab' && showShortcutHelp) {
      const focusables = [shortcutHelpTitle, shortcutHelpClose].filter(Boolean);
      if (!focusables.length) {
        return;
      }

      const activeElement = target.ownerDocument.activeElement;
      const currentIndex = focusables.indexOf(activeElement);

      if (currentIndex === -1) {
        event.preventDefault();
        focusShortcutHelpBoundary(event.shiftKey);
        return;
      }

      const nextIndex = event.shiftKey
        ? (currentIndex - 1 + focusables.length) % focusables.length
        : (currentIndex + 1) % focusables.length;
      event.preventDefault();
      focusables[nextIndex]?.focus();
      return;
    }

    if (event.key === '?' && !isEditableTarget(event.target)) {
      event.preventDefault();
      setShortcutHelpVisible(!showShortcutHelp, `Shortcut help ${showShortcutHelp ? 'closed' : 'opened'}.`, {
        moveFocus: true,
      });
      return;
    }

    if (!event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) {
      return;
    }

    if (isEditableTarget(event.target)) {
      return;
    }

    const filterIndex = Number.parseInt(event.key, 10) - 1;
    if (Number.isNaN(filterIndex) || filterIndex < 0 || filterIndex >= INTERACTION_FILTER_ORDER.length) {
      return;
    }

    event.preventDefault();
    const nextFilter = INTERACTION_FILTER_ORDER[filterIndex];
    setTimelineFilter(nextFilter, { announcement: `Timeline filter set to ${getInteractionKindLabel(nextFilter)}.` });
  }

  function handleVisibilityChange() {
    if (isDestroyed || isBusy) {
      return;
    }
    if (ownerDocument.visibilityState === 'visible') {
      void loadState();
    }
  }

  ownerDocument.addEventListener('click', handleDocumentClick);
  ownerDocument.addEventListener('keydown', handleDocumentKeydown);
  ownerDocument.addEventListener('visibilitychange', handleVisibilityChange);

  async function triggerAction(action) {
    if (!action || isBusy || isDestroyed) {
      return;
    }

    if (pendingTemplateValue) {
      announce('Resolve template merge before sending.');
      composerTemplateActions?.querySelector('[data-merge-mode="replace"]')?.focus();
      return;
    }

    if (typeof adapter.performAction !== 'function') {
      setAdapterStatus('Adapter: action unavailable');
      announce(`${getInteractionKindLabel(action)} action is unavailable in the current adapter.`);
      return;
    }

    const note = typeof actionNote?.value === 'string' ? actionNote.value.trim().slice(0, MAX_NOTE_LENGTH) : '';

    clearActionError();
    setControlsDisabled(true);
    setAdapterStatus(`Adapter: sending ${action}`);
    announce(`Sending ${getInteractionKindLabel(action)} action.`);

    try {
      await adapter.performAction(action, note || undefined);
      if (isDestroyed) {
        return;
      }
      clearPendingTemplateAction();
      selectedTimelineFilter = normalizeInteractionFilter(action);
      if (actionNote) {
        actionNote.value = '';
      }
      pulseReaction(action);
      const refreshed = await loadState();
      if (isDestroyed) {
        return;
      }
      if (refreshed) {
        announce(`${getInteractionKindLabel(action)} action sent.`);
      } else {
        announce(`${getInteractionKindLabel(action)} action sent, but refreshing companion state failed.`);
      }
    } catch (error) {
      if (isDestroyed) {
        return;
      }
      showActionError(action, error);
      setAdapterStatus('Adapter: action failed', { degraded: true });
      setControlsDisabled(false);
      announce(`${getInteractionKindLabel(action)} action failed.`);
    }
  }

  actionNote?.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && pendingTemplateValue) {
      event.preventDefault();
      clearPendingTemplateAction();
      syncLinkedActionButtons();
      syncComposerContext();
      announce('Template merge cancelled.');
      return;
    }

    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey) && !isActionFilter(selectedTimelineFilter)) {
      event.preventDefault();
      announce(getComposerSubmitBlockedMessage(selectedTimelineFilter));
      return;
    }

    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey) && isActionFilter(selectedTimelineFilter)) {
      event.preventDefault();
      void triggerAction(selectedTimelineFilter);
    }
  });

  function renderCurrentState() {
    if (!latestState) {
      syncLinkedActionButtons();
      syncComposerContext();
      return;
    }

    content.innerHTML = createStateMarkup(latestState, selectedTimelineFilter, activeReaction);
    syncLinkedActionButtons();
    syncComposerContext();
    const filterButtons = [...content.querySelectorAll('[data-role="timeline-filter"]')];
    filterButtons.forEach((button) => {
      button.addEventListener('click', () => {
        const nextFilter = normalizeInteractionFilter(button.getAttribute('data-filter-kind'));
        setTimelineFilter(nextFilter, { announcement: `Timeline filter set to ${getInteractionKindLabel(nextFilter)}.` });
      });
    });
    content.querySelector('[data-role="avatar-pat"]')?.addEventListener('click', () => {
      void triggerAction('pat');
    });
  }

  async function loadState() {
    if (isDestroyed) {
      return false;
    }

    const generation = ++loadGeneration;
    if (activeLoadController) {
      activeLoadController.abort();
      activeLoadController = null;
    }
    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    activeLoadController = controller;

    clearActionError();
    setControlsDisabled(true);
    refreshButton.textContent = 'Refreshing...';
    setAdapterStatus('Adapter: syncing companion state');

    try {
      const state = await adapter.getCompanionState(controller ? { signal: controller.signal } : undefined);
      if (isDestroyed || generation !== loadGeneration) {
        return false;
      }
      const normalized = applyDegradedStateGuards(state, normalizeState(state));
      latestState = normalized;
      renderCurrentState();
      setAdapterStatus(`Adapter: ${normalized.adapterLabel}`, { degraded: normalized.degraded });
      return true;
    } catch (error) {
      if (isDestroyed || generation !== loadGeneration) {
        return false;
      }
      latestState = null;
      content.innerHTML = createErrorMarkup(error);
      bindStateErrorControls();
      setAdapterStatus('Adapter: degraded', { degraded: true });
      announce('Companion state unavailable.');
      return false;
    } finally {
      if (activeLoadController === controller) {
        activeLoadController = null;
      }
      if (!isDestroyed && generation === loadGeneration) {
        setControlsDisabled(false);
        refreshButton.textContent = 'Refresh mood';
      }
    }
  }

  for (const button of actionButtons) {
    button.addEventListener('click', async () => {
      const action = button.getAttribute('data-action');
      await triggerAction(action);
    });
  }

  refreshButton.addEventListener('click', () => {
    void loadState();
  });

  function destroy() {
    isDestroyed = true;
    loadGeneration += 1;
    if (activeLoadController) {
      activeLoadController.abort();
      activeLoadController = null;
    }
    if (reactionTimer) {
      clearTimeout(reactionTimer);
      reactionTimer = null;
    }
    ownerDocument.removeEventListener('click', handleDocumentClick);
    ownerDocument.removeEventListener('keydown', handleDocumentKeydown);
    ownerDocument.removeEventListener('visibilitychange', handleVisibilityChange);
    delete target[RENDER_CLEANUP];
  }

  target[RENDER_CLEANUP] = destroy;

  syncLinkedActionButtons();
  syncShortcutHelp();
  syncComposerContext();
  await loadState();

  return {
    destroy,
    reload: loadState,
  };
}

export const __testHooks = {
  normalizeInteractionKind,
  inferInteractionKind,
  getInteractionKindLabel,
  normalizeInteractionFilter,
  isActionFilter,
  getComposerCopy,
  getComposerGuide,
  getComposerSubmitBlockedMessage,
  getComposerTemplates,
  getComposerStatus,
  formatInteractionTimestamp,
  normalizeBackendStatus,
  normalizeState,
  applyDegradedStateGuards,
  renderProactiveSignals,
  renderInteractions,
  renderDegradedPanel,
  resolveMoodSlug,
  createStateMarkup,
  createErrorMarkup,
};
