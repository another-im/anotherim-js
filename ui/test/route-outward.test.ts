import { expect, it } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import { METHOD_KINDS } from '../src/protocol/generated/api.js';

/*
 * An account that waits for its route makes no request (state/route-hold.ts).
 * The gate holds back what goes out without the account's session, by name
 * (`Backend.OUTWARD`), so a method new to libtacky has to be sorted by hand.
 * This fails until it is.
 *
 * Ask of it, with the account disabled: does it dial, enable the account, or
 * fetch or put a file by its URL, now or as part of what it does (`file
 * download`, `http request` in tacky/xmpp/modules)? Then it goes to
 * `Backend.OUTWARD`. It belongs here when it needs the account's session,
 * reads or writes the store, names no account (`register.connect` and
 * `account.add` carry a route of their own), or leaves a disabled account
 * alone as `conn` does.
 */
const NOT_OUTWARD: Record<string, string> = {
    account: 'add add_from_uri certificates change_password disable disconnect disconnected exists get ignore_certificate_errors import_conversations_backup inspect_conversations_backup invalidate_fast_token list outage_status parse_uri remove reset_sasl_pin server_info set trust_certificate unregister untrust_certificate user_agent_id xml_console',
    activity: 'clear get list set',
    adhoc: 'execute list',
    audio: 'engine enumerate_devices get_preferred_device get_volume set_preferred_device set_volume',
    author: 'get',
    avatar: 'cancel data disable inject invisible metadata publish refresh visible',
    blocking: 'block list report supported unblock unblock_all',
    bookmarks: 'autojoin compat default_nick force_join get get_notification item leave nick pin remove request set_groups set_listed set_nick_all set_notification storage',
    calls: 'accept audio_level conference_info data_low data_message data_state frame_state hangup hide history list local_candidate local_description media_failed media_received media_state media_track reject set_devices set_hold set_mute set_screen_share set_video start stats status',
    caps: 'server_features server_identities software_version time',
    captcha: 'answer cancel',
    chatlist: 'close get mark_unread move pin reopen unpin',
    chatmail: 'accept_key add_member contact create_group invite join judged prefs remove_member rename_group set_group_avatar status',
    chats: 'hide latest looking mute pin_shared shared_pins show unmute unpin_shared view',
    clients: 'list revoke supported',
    color: 'batch of',
    conn: 'bound_jid network_changed pull resume set_active set_online suspend',
    debugtap: 'off on write',
    disco: 'info items',
    ephemeral: 'get_timer set_timer',
    extdisco: 'fetch',
    file: 'accept cancel decline delete_upload describe export get_thumbnail plain_copy read request_direct sender_admitted set_thumbnail slot transfer_done transfer_progress trust_sender trusted_senders uncache untrust_sender',
    gateway: 'prompt register registration resolve translate unregister',
    geoloc: 'allowed fetch get list publish set_allowed stop',
    groupcall: 'decline get in_call invite join leave list participants set_deafen set_listen set_mute set_screen_share set_video start status watch_stream',
    history: 'ask devices pull status',
    http: 'cancel',
    jinglefile: 'proxies proxy set_proxy set_transports transports',
    library: 'version',
    log: 'get_file get_level get_native_level read set_enabled set_file set_level set_native_level write',
    mam: 'discover_fields form_fields fulltext_supported metadata prefs query set_prefs',
    matrix: 'accept_identity backup_disable backup_enable backup_recovery_key backup_restore backup_status devices members own_keys pull request_keys reset_cross_signing sas_accept sas_cancel sas_match sas_mismatch set_encrypted state trust verify_user',
    media: 'backend backends capabilities host_event list status',
    meetings: 'accept create invite leave providers reject retract services',
    message: 'cancel chat_state clear_history clear_reactions delete delete_files edit fetch goto goto_reply history mark_displayed mark_own_read media media_counts moderate own_read p2p_target pending_uploads pull raw_xml react readers retract revisions search select_action send send_album send_contact send_direct send_file send_location set_caption thread_id threads upload_encrypt upload_slot uploaded',
    microblog: 'attachments comment comments create_feed feed feeds posts posts_page publish react retract retract_comment subscribe unsubscribe',
    mood: 'clear get list set',
    mtproto: 'accept chats clear_history decline end fingerprint forget pull set_ttl start state verify webapp_keep webapp_list webapp_open webapp_send_data',
    muc: 'accept_invite affiliation answer_voice_request assign_hat assigned_hats cancel_config create_hat create_instant create_invite_link decline decline_invite destroy_hat destroy_room direct_invite discover_rooms get_config get_list get_registration get_subject has_voice hats invite invite_links is_joined join join_by_link kick leave members my_affiliation my_nick my_occupant_id my_role nick occupant occupants people person pm request_voice reserved_nick revoke_invite_link role room_info rooms say search set_avatar set_config set_registration status subject unassign_hat',
    mucsub: 'subscribe subscribe_user subscribed subscribers subscriptions supported unsubscribe unsubscribe_user',
    mux: 'catalogue channels create create_channel create_hat default_subscriptions delete_channel destroy hats invite invites join leave lobby_choice overwrites participants permissions preview revoke_invite room rooms service services set_default_subscriptions set_nick set_overwrites set_subscription subscriptions summary update_channel update_room',
    muxvoice: 'channel moderate set_deafen set_hand set_listen unwatch watch',
    nick: 'fetch get publish set',
    notify: 'confirms forget get set told',
    omemo: 'accept_identity account_jid apply_trust_uri auto_trust blind_trust chat_state device_id device_label device_list find_key forget_inactive is_enabled mode own_devices own_fingerprint prepare_chat pull reset_sessions retire room_status set_auto_trust set_blind_trust set_device_label set_enabled set_mode trust trust_list trust_uri wipe_own_device wipe_own_devices',
    otr: 'accept decline end fingerprint forget pull resources smp_abort smp_respond smp_start start state verify',
    ox: 'backup chat_state ensure is_enabled restore set_enabled status trust trust_list',
    polls: 'close results send vote',
    presence: 'get idle is_online own resources set set_idle',
    pubsub: 'affiliations configuration create delete items publish purge retract set_affiliations set_configuration subscribe subscriptions unsubscribe',
    push: 'decrypt_envelope disable enable remove_target set_public_target set_target support supported target_states',
    register: 'cancel connect create_account form invite media set_challenge submit',
    roster: 'accept_invite add approve deny get identify invite invites item last_activity preapprove remove request revoke_invite subscribe subscription unsubscribe',
    search: 'form services submit',
    setting: 'certificates get get_many ignore_certificate_errors list privacy_status pull set trust_certificate untrust_certificate',
    shared: 'audience blob fetch get invisible list publish put_blob refresh retract set_audience visible',
    spaces: 'add_room browse create delete join leave list remove_room',
    status: 'clear get set',
    stickers: 'add_files create_pack packs remove remove_pack',
    storage: 'cancel_pending clear_device_key clear_pin close_main decrypt destroy encrypt export import info inspect_backup lock request_decrypt request_encrypt set_autolock set_device_key set_passphrase set_pin split status unlock verify',
    sync: 'delete get list set status',
    tune: 'clear get list set',
    vcard: 'clear_name clear_photo fetch get nick set set_fields set_name set_nick set_visibility visibility',
    verify: 'cancel confirm scan sessions start undecided',
    video: 'enumerate_cameras get_preferred_camera set_preferred_camera',
    webxdc: 'describe file inspect send_app send_realtime send_update updates',
};

it("every method of libtacky's is known to go out without a session, or not to", () => {
    const stays = Object.entries(NOT_OUTWARD).flatMap(([module, methods]) => methods.split(' ').map((m) => `${module}.${m}`));
    const all = Object.keys(METHOD_KINDS);
    const listed = new Set([...stays, ...Backend.OUTWARD]);
    expect(all.filter((m) => !listed.has(m)), 'new: sort them as the head of this file says').toEqual([]);
    expect(stays.filter((m) => Backend.OUTWARD.has(m)), 'on both lists').toEqual([]);
    expect([...listed].filter((m) => !all.includes(m)), 'no longer there').toEqual([]);
});
