import { t } from '../i18n/index.js';
import { PQ_NAME } from '../protocol/omemo-pq.js';
import { personNameOf } from './person-name.js';
import type { Store } from './store.js';

/**
 * PQ-OMEMO2's refusals said once in a toast (libtacky tells them as events;
 * the chat's placeholder row is libtacky's own English line):
 *
 * - `<PqIdentityChanged>`: a contact's post-quantum identity changed and is
 *   refused until a scanned code verifies it (§4.9.2); their key list shows
 *   the same with Scan their code.
 * - `<DecryptFailed>` `outdated`: their app sent PQ-OMEMO2 of an older
 *   revision (§4.9.4); `pq_auth`: its handshake signature did not verify.
 *   `pq_identity` is the identity change above, told once, by that event.
 *
 * Once per contact and kind a session: a run of refused messages is one
 * toast. The main window's alone. Returns the uninstall.
 */
export function installPqNotices(store: Store): () => void {
    const told = new Set<string>();
    const once = (key: string, text: () => string) => {
        if (told.has(key)) return;
        told.add(key);
        store.ui.toast(text(), 6000);
    };
    const name = (acc: string, jid: string) => personNameOf(store, acc, jid) || jid;
    const offChanged = store.backend.on('omemo', 'PqIdentityChanged', (args) => {
        const acc = String(args.acc ?? '');
        const jid = String(args.jid ?? '');
        if (!acc || !jid) return;
        once(`${acc}\n${jid}\nidentity\n${String(args.device ?? '')}`, () =>
            t("{name}'s post-quantum identity changed. Verify it again.", { name: name(acc, jid) }),
        );
    });
    const offFailed = store.backend.on('omemo', 'DecryptFailed', (args) => {
        const acc = String(args.acc ?? '');
        const jid = String(args.jid ?? '');
        const why = String(args.reason ?? '');
        if (!acc || !jid) return;
        if (why === 'outdated') {
            once(`${acc}\n${jid}\noutdated`, () => t("{name}'s app must be updated for {protocol}.", { name: name(acc, jid), protocol: PQ_NAME }));
        } else if (why === 'pq_auth') {
            once(`${acc}\n${jid}\npq_auth`, () => t("A message from {name} was refused: its post-quantum signature is wrong.", { name: name(acc, jid) }));
        }
    });
    return () => {
        offChanged();
        offFailed();
    };
}
