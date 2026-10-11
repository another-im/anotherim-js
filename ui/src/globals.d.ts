/** The UI's version, package.json's, put in by vite.config.ts's `define`. */
declare const __APP_VERSION__: string;
/** The commit the UI was built from (`git describe --long --always --dirty`), or "unknown"; About shows it through describeLabel. */
declare const __APP_COMMIT__: string;
/** The libtacky the build embeds (`git describe --tags --long --always --dirty` of the tree built), or "unknown"; About shows it through describeLabel. */
declare const __TACKY_VERSION__: string;
/** When it was built, "YYYY-MM-DD HH:MMZ" (SOURCE_DATE_EPOCH's time where the build sets it). */
declare const __BUILD_DATE__: string;

/*
 * The feature modules of this build (`MODULES=`, `VITE_MODULES`), one literal
 * boolean each, put in by vite.config.ts's `define` -- so a module that is
 * off is dead code to the bundler, not a runtime check. `edition.ts`'s
 * `modules` is the same set as an object.
 */
declare const __MODULE_CALLS__: boolean;
declare const __MODULE_TRANSPORTS__: boolean;
declare const __MODULE_THREADS__: boolean;
declare const __MODULE_STICKERS__: boolean;
declare const __MODULE_BACKUP__: boolean;
declare const __MODULE_LOCK__: boolean;
