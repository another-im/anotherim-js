import { html } from 'lit';
import { missingFeatures, needsAppText } from '../state/requires.js';
import { registerComposerGate } from './composer-gates.js';

// A channel that requires what this app lacks: why, in the composer's place.
registerComposerGate(({ store, acc, chat }) =>
    missingFeatures(store, acc, chat).length
        ? html`<div class="composer-gate needs-gate" role="status" style="padding:12px 16px;color:var(--text-dim);text-align:center">${needsAppText()}</div>`
        : null,
);
