import type { AimAppShell } from '../src/views/app-shell.js';
import type { AimDrawer } from '../src/views/drawer.js';

/** The drawer, as the list header's ☰ opens it (two accounts or more): its element, once drawn. */
export async function openDrawer(shell: AimAppShell): Promise<AimDrawer> {
    const list = shell.shadowRoot!.querySelector('aim-chat-list')!;
    await list.updateComplete;
    list.shadowRoot!.querySelector<HTMLButtonElement>('.title .menu')!.click();
    await shell.updateComplete;
    const overlays = shell.shadowRoot!.querySelector('aim-overlays')!;
    await overlays.updateComplete;
    const drawer = overlays.shadowRoot!.querySelector('aim-drawer')!;
    await drawer.updateComplete;
    return drawer;
}

/**
 * Add an account…, from the header: the drawer's account list (▾) with the
 * ☰ there, else the one account's menu (a click on the title).
 */
export async function addAccountFromDrawer(shell: AimAppShell): Promise<void> {
    const list = shell.shadowRoot!.querySelector('aim-chat-list')!;
    await list.updateComplete;
    if (!list.shadowRoot!.querySelector('.title .menu')) {
        list.shadowRoot!.querySelector<HTMLButtonElement>('.title .me')!.click();
        const ui = shell.store!.ui;
        // Account › holds it (the user, 2026-11-27).
        const item = ui.state.menu!.items.find((i) => i.label === 'Account')!.submenu!.find((i) => i.label === 'Add an account…')!;
        ui.closeMenu();
        item.run();
        await shell.updateComplete;
        return;
    }
    const drawer = await openDrawer(shell);
    const root = drawer.shadowRoot!;
    if (!root.querySelector('.add-account')) {
        root.querySelector<HTMLButtonElement>('.who')!.click();
        await drawer.updateComplete;
    }
    root.querySelector<HTMLButtonElement>('.add-account')!.click();
    await shell.updateComplete;
}
