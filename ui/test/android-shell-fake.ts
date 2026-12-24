import type { AndroidShell } from '../src/state/android-shell.js';

/**
 * MainActivity's ShellBridge as the page sees it, every method there and
 * quiet: no notices allowed, no distributor, nothing to take, every action a
 * no-op that answers as the shell would on success. `over` replaces any of
 * them, so a test names only what it looks at.
 */
export function fakeAndroidShell<T extends Partial<AndroidShell>>(over: T = {} as T): AndroidShell & T {
    return {
        setSystemBars: () => undefined,
        notificationsAllowed: () => false,
        requestNotifications: () => undefined,
        notify: () => undefined,
        withdraw: () => undefined,
        takeActivation: () => '',
        takeDeepLink: () => '',
        takeOAuthRedirect: () => '',
        takeShare: () => '',
        shareTaken: () => undefined,
        shareDiscard: () => undefined,
        pushStatus: () => '{}',
        pushRegister: () => undefined,
        pushMap: () => undefined,
        pushUnregister: () => undefined,
        pushThrough: () => '{}',
        pushMutes: () => undefined,
        openLog: () => 'view',
        fileBegin: () => 'id1',
        fileAppend: () => '',
        fileAbort: () => undefined,
        saveFile: () => 'saved:file',
        shareFile: () => 'share',
        openFile: () => 'view',
        openLink: () => 'view',
        callAccepted: () => undefined,
        callSpeaker: () => 'earpiece',
        callAudioRoute: () => 'earpiece',
        takeCallOpen: () => '',
        requestCallPermissions: () => undefined,
        callsFullScreenAllowed: () => true,
        requestFullScreenCalls: () => true,
        backgroundStatus: () => JSON.stringify({ exempt: false, service: false }),
        requestBatteryExemption: () => undefined,
        setConnectedService: () => undefined,
        setStayConnected: () => undefined,
        openAutostart: () => undefined,
        deviceUnlockSaved: () => false,
        deviceUnlock: () => undefined,
        ...over,
    };
}
