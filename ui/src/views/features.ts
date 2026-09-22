/*
 * Every feature module, imported for its side effects: the sheet kinds it
 * registers (`sheets/registry.ts`), the menu entries it contributes
 * (`menus.ts`) and the shortcuts it binds (`shortcuts.ts`).
 *
 * One line per feature, so two branches that each add one merge cleanly.
 */
import './common-actions.js';
import './account-settings.js';
import './app-lock.js';
import './preferences.js';
