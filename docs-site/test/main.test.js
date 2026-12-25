import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

describe('docs site', () => {
  const originalClipboardDescriptor = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
  const originalExecCommandDescriptor = Object.getOwnPropertyDescriptor(document, 'execCommand');

  beforeEach(() => {
    document.body.innerHTML = '<div id="app"></div>';
    sessionStorage.clear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    if (originalClipboardDescriptor) {
      Object.defineProperty(navigator, 'clipboard', originalClipboardDescriptor);
    } else {
      delete navigator.clipboard;
    }
    if (originalExecCommandDescriptor) {
      Object.defineProperty(document, 'execCommand', originalExecCommandDescriptor);
    } else {
      delete document.execCommand;
    }
  });

  it('renders the documentation surface with fixed readiness endpoints, valid ARIA lists, and platform sections', async () => {
    await import('../src/main.js?case=with-root');

    expect(document.querySelector('.site-header')).not.toBeNull();
    expect(document.querySelector('.skip-link')?.getAttribute('href')).toBe('#top');
    expect(document.querySelector('h1')?.textContent).toContain('runtime boundaries');
    expect(document.querySelector('#architecture')?.textContent).toContain('Fastify API');
    expect(document.querySelector('#architecture')?.textContent).toContain('Node.js 22+');
    expect(document.querySelector('#architecture')?.textContent).toContain('React 19');

    // ARIA list semantics: <ul> must not be overridden with role="region"
    const diagramList = document.querySelector('#architecture .diagram');
    expect(diagramList?.tagName).toBe('UL');
    expect(diagramList?.getAttribute('role')).toBeNull();
    expect(diagramList?.parentElement?.getAttribute('role')).toBe('region');
    expect(diagramList?.parentElement?.getAttribute('aria-label')).toBe('Runtime architecture diagram');

    const commandStack = document.querySelector('#deploy .command-stack');
    expect(commandStack?.tagName).toBe('UL');
    expect(commandStack?.querySelectorAll('li.command-row').length).toBeGreaterThanOrEqual(4);

    const statusList = document.querySelector('.status-table');
    expect(statusList?.tagName).toBe('UL');
    expect(statusList?.querySelectorAll('li.status-row').length).toBe(4);

    expect(document.querySelector('th')?.getAttribute('scope')).toBe('col');
    expect(document.querySelector('[data-role="docs-live"]')?.getAttribute('aria-live')).toBe('polite');
    expect(document.querySelector('#platforms')?.textContent).toContain('Bilibili');

    // Readiness probe port & authentication header verification
    const deployText = document.querySelector('#deploy')?.textContent ?? '';
    expect(deployText).toContain('Release and deployment runbook');
    expect(deployText).not.toContain('127.0.0.1:8080/readiness');
    expect(deployText).toContain('http://127.0.0.1:3000/readiness');
    expect(deployText).toContain('http://127.0.0.1:18000/readiness');
    expect(deployText).toContain('-H "x-api-key: <API_KEY>"');

    const commands = [...document.querySelectorAll('[data-role="copy-command"]')].map((btn) =>
      btn.getAttribute('data-command'),
    );
    expect(commands).toContain('curl -fsS -H "x-api-key: <API_KEY>" http://127.0.0.1:3000/readiness');
    expect(commands).toContain('curl -fsS -H "x-api-key: <API_KEY>" http://127.0.0.1:18000/readiness');
    expect(document.querySelector('footer')?.textContent).toContain('Docs release v1.7.0');
  });

  it('supports interactive ops checklist persistence and clipboard API copy', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    });

    await import('../src/main.js?case=interactive');

    const firstCheck = document.querySelector('[data-role="ops-check"]');
    const progress = document.querySelector('[data-role="ops-progress"]');
    expect(progress?.textContent).toBe('0 / 5 verified');

    firstCheck.checked = true;
    firstCheck.dispatchEvent(new Event('change', { bubbles: true }));
    expect(progress?.textContent).toBe('1 / 5 verified');

    document.querySelector('[data-role="ops-reset"]').click();
    expect(progress?.textContent).toBe('0 / 5 verified');

    const copyBtn = document.querySelector('[data-role="copy-command"]');
    copyBtn.click();
    await vi.waitFor(() => {
      expect(copyBtn.textContent).toBe('Copied');
    });
    expect(writeText).toHaveBeenCalledWith(copyBtn.getAttribute('data-command'));
    expect(copyBtn.classList.contains('is-copied')).toBe(true);
    expect(document.querySelector('[data-role="docs-live"]')?.textContent).toContain('Copied command:');
  });

  it('falls back to document.execCommand when navigator.clipboard fails or is unavailable', async () => {
    const writeText = vi.fn().mockRejectedValue(new Error('non-https context'));
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    });
    const execCommand = vi.fn().mockReturnValue(true);
    Object.defineProperty(document, 'execCommand', {
      configurable: true,
      value: execCommand,
    });

    await import('../src/main.js?case=clipboard-fallback');

    const copyBtn = document.querySelector('[data-role="copy-command"]');
    copyBtn.click();
    await vi.waitFor(() => {
      expect(copyBtn.textContent).toBe('Copied');
    });
    expect(writeText).toHaveBeenCalledTimes(1);
    expect(execCommand).toHaveBeenCalledWith('copy');
    expect(copyBtn.classList.contains('is-copied')).toBe(true);
    expect(copyBtn.classList.contains('is-copy-error')).toBe(false);
  });

  it('shows explicit error feedback when both clipboard API and execCommand fail', async () => {
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: undefined,
    });
    const execCommand = vi.fn().mockReturnValue(false);
    Object.defineProperty(document, 'execCommand', {
      configurable: true,
      value: execCommand,
    });

    await import('../src/main.js?case=clipboard-error');

    const copyBtn = document.querySelector('[data-role="copy-command"]');
    copyBtn.click();
    await vi.waitFor(() => {
      expect(copyBtn.textContent).toBe('Copy failed');
    });
    expect(copyBtn.classList.contains('is-copy-error')).toBe(true);
    expect(copyBtn.classList.contains('is-copied')).toBe(false);
    expect(document.querySelector('[data-role="docs-live"]')?.textContent).toContain('Copy failed');
  });

  it('does not throw when the app root is absent', async () => {
    document.body.innerHTML = '';

    await expect(import('../src/main.js?case=without-root')).resolves.toBeTruthy();
  });
});
