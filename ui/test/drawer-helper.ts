import type { AimAppShell } from '../src/views/app-shell.js';
import type { AimDrawer } from '../src/views/drawer.js';

/** The drawer, as the list header's ☰ opens it (the title with one account and no workspaces, where there is no ☰): its element, once drawn. */
export async function openDrawer(shell: AimAppShell): Promise<AimDrawer> {
    const list = shell.shadowRoot!.querySelector('aim-chat-list')!;
    await list.updateComplete;
    const root = list.shadowRoot!;
    (root.querySelector<HTMLButtonElement>('.title .menu') ?? root.querySelector<HTMLButtonElement>('.title .me')!).click();
    await shell.updateComplete;
    const overlays = shell.shadowRoot!.querySelector('aim-overlays')!;
    await overlays.updateComplete;
    const drawer = overlays.shadowRoot!.querySelector('aim-drawer')!;
    await drawer.updateComplete;
    return drawer;
}

/** Add an account…, from the header: the drawer's account list (▾), with one account or more. */
export async function addAccountFromDrawer(shell: AimAppShell): Promise<void> {
    const drawer = await openDrawer(shell);
    const root = drawer.shadowRoot!;
    if (!root.querySelector('.add-account')) {
        root.querySelector<HTMLButtonElement>('.head .names')!.click();
        await drawer.updateComplete;
    }
    root.querySelector<HTMLButtonElement>('.add-account')!.click();
    await shell.updateComplete;
}
