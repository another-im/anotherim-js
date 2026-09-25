/** The UI's version, package.json's, put in by vite.config.ts's `define`. */
declare const __APP_VERSION__: string;

/*
 * The feature modules of this build (`MODULES=`, `VITE_MODULES`), one literal
 * boolean each, put in by vite.config.ts's `define` -- so a module that is
 * off is dead code to the bundler, not a runtime check. `edition.ts`'s
 * `modules` is the same set as an object.
 */
declare const __MODULE_CALLS__: boolean;
declare const __MODULE_WALLET__: boolean;
declare const __MODULE_TRANSPORTS__: boolean;
declare const __MODULE_WEBXDC__: boolean;
declare const __MODULE_THREADS__: boolean;
declare const __MODULE_MUC3__: boolean;
declare const __MODULE_SECRET__: boolean;
declare const __MODULE_STICKERS__: boolean;
declare const __MODULE_BACKUP__: boolean;
declare const __MODULE_LOCK__: boolean;
declare const __MODULE_EESTI__: boolean;
