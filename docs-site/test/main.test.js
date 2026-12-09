import { beforeEach, describe, expect, it } from 'vitest';

describe('docs site', () => {
  beforeEach(() => {
    document.body.innerHTML = '<div id="app"></div>';
    sessionStorage.clear();
  });

  it('renders the documentation surface with release, architecture, and platform sections', async () => {
    await import('../src/main.js?case=with-root');

    expect(document.querySelector('.site-header')).not.toBeNull();
    expect(document.querySelector('.skip-link')?.getAttribute('href')).toBe('#top');
    expect(document.querySelector('h1')?.textContent).toContain('runtime boundaries');
    expect(document.querySelector('#architecture')?.textContent).toContain('Fastify API');
    expect(document.querySelector('#architecture')?.textContent).toContain('Node.js 22+');
    expect(document.querySelector('#architecture')?.textContent).toContain('React 19');
    expect(document.querySelector('#architecture .diagram')?.tagName).toBe('UL');
    expect(document.querySelector('th')?.getAttribute('scope')).toBe('col');
    expect(document.querySelector('#platforms')?.textContent).toContain('Bilibili');
    expect(document.querySelector('#deploy')?.textContent).toContain('Release and deployment runbook');
    expect(document.querySelector('footer')?.textContent).toContain('Docs release v1.5.0');
  });

  it('supports interactive ops checklist persistence and deploy command copy', async () => {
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
    await Promise.resolve();
    expect(copyBtn.textContent).toBe('Copied');
  });

  it('does not throw when the app root is absent', async () => {
    document.body.innerHTML = '';

    await expect(import('../src/main.js?case=without-root')).resolves.toBeTruthy();
  });
});
