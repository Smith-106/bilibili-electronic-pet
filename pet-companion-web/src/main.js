import './style.css';
import { createBackendPetAdapter } from './api/backend-adapter.js';
import { renderPetCompanion } from './app.js';
import { escapeHtml } from './app/format.js';

const appRoot = document.getElementById('app');

if (appRoot) {
  renderPetCompanion(appRoot, { adapter: createBackendPetAdapter() }).catch((error) => {
    const safeMessage = escapeHtml(error instanceof Error ? error.message : 'Unknown startup error');
    appRoot.innerHTML = `
      <main class="companion-shell" data-surface="pet-companion">
        <section class="panel panel-error">
          <p class="section-label">Bootstrap error</p>
          <h1>Surface failed to start</h1>
          <p class="panel-copy">${safeMessage}</p>
        </section>
      </main>
    `;
  });
}
