//! macOS notices on UNUserNotificationCenter: the calls behind
//! notify.rs on a Mac, over notice_mac.rs's plain-std rules.
//!
//! notify-rust spoke NSUserNotificationCenter (deprecated since macOS 11)
//! and could only show: a click did not open the chat (and left a hidden
//! window hidden), a notice was never replaced or withdrawn, and the sound
//! was the page's own, which played under Focus and Do Not Disturb. Here a
//! chat has one notice, its identifier the chat's key: posting again
//! replaces it, reading the chat anywhere withdraws it (in this run or a
//! later one, the identifier being the chat's and not a number of this
//! process), and its sound is the notice's own, so the system decides
//! whether it plays. A chat's message offers Reply and Mark as read.
//!
//! The center needs the app bundle (`currentNotificationCenter` raises an
//! exception in a bare binary) and the person's leave, asked once at start.
//! Where there is no bundle, or the request for leave fails outright (an
//! ad-hoc signature UN refuses), [active] is false and notify.rs falls back
//! to notify-rust, with the page's own sound. A leave the person refused is
//! theirs: the notices are posted and the system keeps them back.
//!
//! The delegate answers on whatever thread the center calls it; what it
//! hears goes to notify.rs's callback ([setup]), which never waits on the
//! main thread.

use std::sync::OnceLock;
use std::sync::atomic::{AtomicU8, Ordering};

use block2::RcBlock;
use objc2::rc::Retained;
use objc2::runtime::{Bool, NSObject, ProtocolObject};
use objc2::{AnyThread, define_class, msg_send};
use objc2_foundation::{NSArray, NSBundle, NSDictionary, NSError, NSObjectProtocol, NSSet, NSString, NSURL};
use objc2_user_notifications::{
    UNAuthorizationOptions, UNMutableNotificationContent, UNNotification, UNNotificationAction, UNNotificationActionOptions,
    UNNotificationAttachment, UNNotificationCategory, UNNotificationCategoryOptions, UNNotificationInterruptionLevel,
    UNNotificationPresentationOptions, UNNotificationRequest, UNNotificationResponse, UNNotificationSound, UNTextInputNotificationAction,
    UNTextInputNotificationResponse, UNUserNotificationCenter, UNUserNotificationCenterDelegate,
};

use crate::notice_mac::{self, Pick, Words};

/// The center's state for this run.
const UNKNOWN: u8 = 0;
const READY: u8 = 1;
/// No bundle, or the leave could not be asked at all: notify-rust instead.
const UNAVAILABLE: u8 = 2;

static STATE: AtomicU8 = AtomicU8::new(UNKNOWN);

/// A notice picked: its chat's key, the message's id ("" for none), the
/// account and the chat it was posted with ("" for an earlier version's) and
/// what was done with it.
pub struct Picked {
    pub key: String,
    pub row: String,
    pub acc: String,
    pub chat: String,
    pub pick: Pick,
}

/// What notify.rs does with one.
type OnPick = Box<dyn Fn(Picked) + Send + Sync>;
static ON_PICK: OnceLock<OnPick> = OnceLock::new();

/// The delegate, kept for the app's life (the center holds it weakly).
struct Kept(#[allow(dead_code)] Retained<Delegate>);
// The delegate has no state; the center calls it from its own queue.
unsafe impl Send for Kept {}
unsafe impl Sync for Kept {}
static DELEGATE: OnceLock<Kept> = OnceLock::new();

define_class!(
    #[unsafe(super(NSObject))]
    #[name = "AnotherImNoticeDelegate"]
    struct Delegate;

    unsafe impl NSObjectProtocol for Delegate {}

    unsafe impl UNUserNotificationCenterDelegate for Delegate {
        /// The app in front: the page posts no notice for the chat on
        /// screen, so one that comes (another chat's) is shown as in the
        /// background, banner and sound.
        #[unsafe(method(userNotificationCenter:willPresentNotification:withCompletionHandler:))]
        fn will_present(&self, _center: &UNUserNotificationCenter, _notification: &UNNotification, handler: &block2::DynBlock<dyn Fn(UNNotificationPresentationOptions)>) {
            handler.call((UNNotificationPresentationOptions::Banner | UNNotificationPresentationOptions::List | UNNotificationPresentationOptions::Sound,));
        }

        #[unsafe(method(userNotificationCenter:didReceiveNotificationResponse:withCompletionHandler:))]
        fn did_receive(&self, _center: &UNUserNotificationCenter, response: &UNNotificationResponse, handler: &block2::DynBlock<dyn Fn()>) {
            heard(response);
            handler.call(());
        }
    }
);

impl Delegate {
    fn new() -> Retained<Self> {
        let this = Self::alloc().set_ivars(());
        unsafe { msg_send![super(this), init] }
    }
}

/// A response: its chat, message id and pick, to notify.rs.
fn heard(response: &UNNotificationResponse) {
    let request = response.notification().request();
    let info = request.content().userInfo();
    let read = |name: &str| -> Option<String> {
        let value = info.objectForKey(&NSString::from_str(name))?;
        value.downcast_ref::<NSString>().map(|s| s.to_string())
    };
    let key = read(notice_mac::INFO_KEY).or_else(|| notice_mac::key_of(&request.identifier().to_string()));
    let Some(key) = key else { return };
    let row = read(notice_mac::INFO_ROW).unwrap_or_default();
    let acc = read(notice_mac::INFO_ACC).unwrap_or_default();
    let chat = read(notice_mac::INFO_CHAT).unwrap_or_default();
    let action = response.actionIdentifier().to_string();
    let text = (response as &NSObject).downcast_ref::<UNTextInputNotificationResponse>().map(|r| r.userText().to_string());
    let pick = notice_mac::pick(&action, text.as_deref());
    if let Some(on) = ON_PICK.get() {
        on(Picked { key, row, acc, chat, pick });
    }
}

/// Whether this process runs as the app bundle, which the center needs.
fn bundled() -> bool {
    let bundle = NSBundle::mainBundle();
    bundle.bundleIdentifier().is_some() && bundle.bundlePath().to_string().ends_with(".app")
}

/// Whether notices go through the center (else notify-rust).
pub fn active() -> bool {
    STATE.load(Ordering::SeqCst) == READY
}

fn center() -> Retained<UNUserNotificationCenter> {
    UNUserNotificationCenter::currentNotificationCenter()
}

/// The delegate, the categories and the leave asked for; once, at start
/// (before the app finishes launching, so a click that starts the app is
/// heard too). `on_pick` hears every click, Reply and Mark as read.
pub fn setup(words: &Words, on_pick: impl Fn(Picked) + Send + Sync + 'static) {
    if STATE.load(Ordering::SeqCst) != UNKNOWN {
        return;
    }
    if !bundled() {
        STATE.store(UNAVAILABLE, Ordering::SeqCst);
        eprintln!("anotherim: not running as the app bundle; notices through NSUserNotification");
        return;
    }
    let _ = ON_PICK.set(Box::new(on_pick));
    let center = center();
    let delegate = DELEGATE.get_or_init(|| Kept(Delegate::new()));
    center.setDelegate(Some(ProtocolObject::from_ref(&*delegate.0)));
    set_categories(&center, words);
    STATE.store(READY, Ordering::SeqCst);
    let reply = RcBlock::new(|granted: Bool, error: *mut NSError| {
        if let Some(error) = unsafe { error.as_ref() } {
            if !granted.as_bool() {
                // Not the person's refusal (that comes without an error):
                // the center will not take this build. notify-rust instead.
                STATE.store(UNAVAILABLE, Ordering::SeqCst);
                eprintln!("anotherim: notices through NSUserNotification: the notification center refused ({} {})", error.domain(), error.code());
            }
        } else if !granted.as_bool() {
            eprintln!("anotherim: notices are turned off for another.im in System Settings");
        }
    });
    center.requestAuthorizationWithOptions_completionHandler(UNAuthorizationOptions::Alert | UNAuthorizationOptions::Sound | UNAuthorizationOptions::Badge, &reply);
}

/// The actions in the page's words.
pub fn relabel(words: &Words) {
    if active() {
        set_categories(&center(), words);
    }
}

fn set_categories(center: &UNUserNotificationCenter, words: &Words) {
    let reply = UNTextInputNotificationAction::actionWithIdentifier_title_options_textInputButtonTitle_textInputPlaceholder(
        &NSString::from_str(notice_mac::ACTION_REPLY),
        &NSString::from_str(&words.reply),
        UNNotificationActionOptions::empty(),
        &NSString::from_str(&words.send),
        &NSString::from_str(&words.placeholder),
    );
    let read = UNNotificationAction::actionWithIdentifier_title_options(
        &NSString::from_str(notice_mac::ACTION_READ),
        &NSString::from_str(&words.read),
        UNNotificationActionOptions::empty(),
    );
    let actions: Retained<NSArray<UNNotificationAction>> = NSArray::from_retained_slice(&[Retained::into_super(reply), read]);
    let category = UNNotificationCategory::categoryWithIdentifier_actions_intentIdentifiers_options(
        &NSString::from_str(notice_mac::CATEGORY_MESSAGE),
        &actions,
        &NSArray::new(),
        UNNotificationCategoryOptions::empty(),
    );
    center.setNotificationCategories(&NSSet::from_retained_slice(&[category]));
}

/// One notice to post.
pub struct Notice<'a> {
    pub key: &'a str,
    pub title: &'a str,
    pub body: &'a str,
    /// No sound, no banner: a message sent quietly, or a replacement of a
    /// notice already told (the page's after the shell's).
    pub quiet: bool,
    /// The chat's picture, a file of the app's cache.
    pub image: Option<&'a str>,
    /// The page's notice sound by name; None for none (Settings' Sound off).
    pub sound: Option<&'a str>,
    /// The message's id (Message.id), for Mark as read; "" for none.
    pub row: &'a str,
    /// The account and the chat as libtacky knows them, for Reply and Mark as read.
    pub acc: &'a str,
    pub chat: &'a str,
    /// Reply and Mark as read offered.
    pub actions: bool,
}

/// Post (or replace) a chat's notice. Whether it carries a sound of its own.
pub fn show(n: &Notice) -> Result<bool, String> {
    let content = UNMutableNotificationContent::new();
    content.setTitle(&NSString::from_str(n.title));
    content.setBody(&NSString::from_str(n.body));
    content.setThreadIdentifier(&NSString::from_str(&notice_mac::thread(n.key)));
    let keys = [notice_mac::INFO_KEY, notice_mac::INFO_ROW, notice_mac::INFO_ACC, notice_mac::INFO_CHAT].map(NSString::from_str);
    let values = [n.key, n.row, n.acc, n.chat].map(NSString::from_str);
    let (keys, values) = (keys.each_ref().map(|s| &**s), values.each_ref().map(|s| &**s));
    let info: Retained<NSDictionary<NSString, NSString>> = NSDictionary::from_slices(&keys, &values);
    // userInfo is a property-list dictionary; strings are.
    unsafe { content.setUserInfo(Retained::cast_unchecked::<NSDictionary>(info).as_ref()) };
    if n.actions {
        content.setCategoryIdentifier(&NSString::from_str(notice_mac::CATEGORY_MESSAGE));
    }
    let sounded = !n.quiet && n.sound.is_some();
    if sounded {
        let sound = match n.sound.and_then(notice_mac::sound_file) {
            Some(file) => UNNotificationSound::soundNamed(&NSString::from_str(&file)),
            None => UNNotificationSound::defaultSound(),
        };
        content.setSound(Some(&sound));
    }
    if n.quiet && objc2::available!(macos = 12.0) {
        content.setInterruptionLevel(UNNotificationInterruptionLevel::Passive);
    }
    if let Some(path) = n.image.and_then(attachment_copy) {
        let url = NSURL::fileURLWithPath(&NSString::from_str(&path));
        match unsafe { UNNotificationAttachment::attachmentWithIdentifier_URL_options_error(&NSString::from_str("picture"), &url, None) } {
            Ok(attachment) => content.setAttachments(&NSArray::from_retained_slice(&[attachment])),
            Err(e) => {
                let _ = std::fs::remove_file(&path);
                eprintln!("anotherim: the notice goes without its picture: {}", e.localizedDescription());
            }
        }
    }
    let request = UNNotificationRequest::requestWithIdentifier_content_trigger(&NSString::from_str(&notice_mac::identifier(n.key)), &content, None);
    let done = RcBlock::new(|error: *mut NSError| {
        if let Some(error) = unsafe { error.as_ref() } {
            eprintln!("anotherim: the notice was not posted: {} ({} {})", error.localizedDescription(), error.domain(), error.code());
        }
    });
    center().addNotificationRequest_withCompletionHandler(&request, Some(&done));
    Ok(sounded)
}

/// The center moves an attachment's file into its own store, so it gets a
/// copy of the cached picture (notify_icon.rs keeps the original).
fn attachment_copy(path: &str) -> Option<String> {
    use std::sync::atomic::AtomicU64;
    static N: AtomicU64 = AtomicU64::new(0);
    let src = std::path::Path::new(path);
    let ext = src.extension().and_then(|e| e.to_str()).unwrap_or("png");
    let dir = std::env::temp_dir().join("anotherim-notices");
    std::fs::create_dir_all(&dir).ok()?;
    let to = dir.join(format!("{}-{}.{ext}", std::process::id(), N.fetch_add(1, Ordering::SeqCst)));
    std::fs::copy(src, &to).ok()?;
    Some(to.to_string_lossy().into_owned())
}

/// Withdraw a chat's notice, delivered or still pending.
pub fn close(key: &str) {
    let ids = NSArray::from_retained_slice(&[NSString::from_str(&notice_mac::identifier(key))]);
    let center = center();
    center.removeDeliveredNotificationsWithIdentifiers(&ids);
    center.removePendingNotificationRequestsWithIdentifiers(&ids);
}
