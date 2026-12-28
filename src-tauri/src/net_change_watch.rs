//! The system's word that the network moved, on the desktop
//! (net_change.rs says what counts and what libtacky is told):
//!
//! - Linux: rtnetlink, the kernel's own, whoever set the network up:
//!   NetworkManager, systemd-networkd, a VPN's script or nobody. A Flatpak's
//!   sandbox lets it through as it shares the network, so there is neither a
//!   service nor a portal to ask.
//! - Windows: `NotifyRouteChange2` and `NotifyUnicastIpAddressChange`; the
//!   way by `GetBestRoute2`.
//! - macOS: the dynamic store's `State:/Network`, whose global entry names
//!   the primary interface and its router. The way out alone: a VPN for
//!   some addresses only, which leaves the primary interface, is not seen.
//!
//! Each hook sends () on a channel; one thread waits for a burst's end and
//! looks. Nothing runs while nothing happens. The macOS arm is type-checked
//! only (`make check-macos`); of the Windows one, its test alone was run,
//! under Wine, never a change on a real Windows.

/// Watch from now to the app's end.
pub fn install() {
    let spawned = std::thread::Builder::new().name("network".into()).spawn(|| {
        let (tx, rx) = std::sync::mpsc::channel();
        if let Err(err) = system::listen(tx) {
            eprintln!("anotherim: no change of the network heard: {err}");
            return;
        }
        crate::net_change::follow(&rx, system::look, || {
            crate::lock_log::note("the network changed: libtacky told");
            let (module, method, args) = crate::device_lock::NETWORK_CHANGED;
            // Refused only with no backend running, which has nothing to look at.
            let _ = crate::app::shell_request(module, method, args);
        });
    });
    if let Err(err) = spawned {
        eprintln!("anotherim: no change of the network heard: {err}");
    }
}

#[cfg(target_os = "linux")]
mod system {
    use std::io;
    use std::mem::{size_of, zeroed};
    use std::net::{IpAddr, SocketAddr};
    use std::os::fd::{AsRawFd, FromRawFd, OwnedFd};
    use std::sync::mpsc::Sender;

    use crate::net_change::{Conn, Look, Way, netlink};

    fn socket(groups: u32) -> io::Result<OwnedFd> {
        // SAFETY: a new socket, owned here; the address is a whole sockaddr_nl.
        unsafe {
            let fd = libc::socket(libc::AF_NETLINK, libc::SOCK_RAW | libc::SOCK_CLOEXEC, libc::NETLINK_ROUTE);
            if fd < 0 {
                return Err(io::Error::last_os_error());
            }
            let fd = OwnedFd::from_raw_fd(fd);
            let mut at: libc::sockaddr_nl = zeroed();
            at.nl_family = libc::AF_NETLINK as libc::sa_family_t;
            at.nl_groups = groups;
            if libc::bind(fd.as_raw_fd(), (&raw const at).cast(), size_of::<libc::sockaddr_nl>() as u32) != 0 {
                return Err(io::Error::last_os_error());
            }
            Ok(fd)
        }
    }

    fn read(fd: &OwnedFd, buf: &mut [u8]) -> io::Result<usize> {
        loop {
            // SAFETY: `buf` is writable for its length.
            let n = unsafe { libc::recv(fd.as_raw_fd(), buf.as_mut_ptr().cast(), buf.len(), 0) };
            if n >= 0 {
                return Ok(n as usize);
            }
            let err = io::Error::last_os_error();
            if err.kind() != io::ErrorKind::Interrupted {
                return Err(err);
            }
        }
    }

    pub fn listen(tx: Sender<()>) -> io::Result<()> {
        let fd = socket(netlink::GROUPS)?;
        std::thread::Builder::new().name("netlink".into()).spawn(move || {
            // What it says is not read, only that it speaks: the look asks.
            let mut buf = [0; 64];
            loop {
                match read(&fd, &mut buf) {
                    Ok(_) => {}
                    // More was said than the socket holds.
                    Err(err) if err.raw_os_error() == Some(libc::ENOBUFS) => {}
                    Err(err) => {
                        eprintln!("anotherim: no more changes of the network heard: {err}");
                        return;
                    }
                }
                if tx.send(()).is_err() {
                    return;
                }
            }
        })?;
        Ok(())
    }

    pub fn look() -> Option<Look> {
        let fd = socket(0).ok()?;
        let wait = libc::timeval { tv_sec: 1, tv_usec: 0 };
        // SAFETY: a whole timeval; the kernel answers in the call itself, so this only bounds the impossible.
        unsafe {
            libc::setsockopt(fd.as_raw_fd(), libc::SOL_SOCKET, libc::SO_RCVTIMEO, (&raw const wait).cast(), size_of::<libc::timeval>() as u32);
        }
        let mut seq = 0;
        let mut failed = false;
        let look = Look::take(connections(), |to| {
            seq += 1;
            way(&fd, to, seq).unwrap_or_else(|_| {
                failed = true;
                None
            })
        });
        (!failed).then_some(look)
    }

    fn way(fd: &OwnedFd, to: IpAddr, seq: u32) -> io::Result<Option<Way>> {
        let ask = netlink::ask(to, seq);
        // SAFETY: `ask` is readable for its length.
        if unsafe { libc::send(fd.as_raw_fd(), ask.as_ptr().cast(), ask.len(), 0) } < 0 {
            return Err(io::Error::last_os_error());
        }
        let mut buf = [0; 4096];
        loop {
            let n = read(fd, &mut buf)?;
            if let Some(way) = netlink::answer(&buf[..n], seq) {
                return Ok(way);
            }
        }
    }

    /// This process's TCP connections, libtacky's among them.
    pub(super) fn connections() -> Vec<Conn> {
        let Ok(fds) = std::fs::read_dir("/proc/self/fd") else { return Vec::new() };
        let fds: Vec<i32> = fds.flatten().filter_map(|e| e.file_name().to_str()?.parse().ok()).collect();
        fds.into_iter().filter_map(connection).collect()
    }

    /// The connection on descriptor `fd`: None for a file, another kind of
    /// socket, or one closed since it was listed.
    fn connection(fd: i32) -> Option<Conn> {
        let mut kind: libc::c_int = 0;
        let mut len = size_of::<libc::c_int>() as libc::socklen_t;
        // SAFETY: only asks about a number; `kind` is as long as said.
        let rc = unsafe { libc::getsockopt(fd, libc::SOL_SOCKET, libc::SO_TYPE, (&raw mut kind).cast(), &mut len) };
        if rc != 0 || kind != libc::SOCK_STREAM {
            return None;
        }
        Some(Conn { local: name(fd, libc::getsockname)?, peer: name(fd, libc::getpeername)? })
    }

    type Name = unsafe extern "C" fn(libc::c_int, *mut libc::sockaddr, *mut libc::socklen_t) -> libc::c_int;

    fn name(fd: i32, ask: Name) -> Option<SocketAddr> {
        // SAFETY: a sockaddr_storage holds any address; it is read as the
        // family the kernel wrote into it.
        unsafe {
            let mut at: libc::sockaddr_storage = zeroed();
            let mut len = size_of::<libc::sockaddr_storage>() as libc::socklen_t;
            if ask(fd, (&raw mut at).cast(), &mut len) != 0 {
                return None;
            }
            match i32::from(at.ss_family) {
                libc::AF_INET => {
                    let a = &*(&raw const at).cast::<libc::sockaddr_in>();
                    Some(SocketAddr::new(IpAddr::from(a.sin_addr.s_addr.to_ne_bytes()), u16::from_be(a.sin_port)))
                }
                libc::AF_INET6 => {
                    let a = &*(&raw const at).cast::<libc::sockaddr_in6>();
                    Some(SocketAddr::new(IpAddr::from(a.sin6_addr.s6_addr), u16::from_be(a.sin6_port)))
                }
                _ => None,
            }
        }
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        #[test]
        fn the_kernel_answers_and_our_connections_are_found() {
            let server = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
            let c = std::net::TcpStream::connect(server.local_addr().unwrap()).unwrap();
            let ours = Conn { local: c.local_addr().unwrap(), peer: c.peer_addr().unwrap() };
            assert!(connections().contains(&ours));
            let fd = socket(0).unwrap();
            let way = way(&fd, ours.peer.ip(), 1).unwrap().expect("a way to this computer");
            assert_eq!(way.source, Some(ours.local.ip()));
            assert!(way.iface != 0);
            assert!(look().is_some());
        }
    }
}

#[cfg(target_os = "windows")]
mod system {
    use std::ffi::c_void;
    use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr};
    use std::sync::mpsc::Sender;

    use windows::Win32::Foundation::{HANDLE, NO_ERROR};
    use windows::Win32::NetworkManagement::IpHelper::{
        GetBestRoute2, GetExtendedTcpTable, MIB_IPFORWARD_ROW2, MIB_NOTIFICATION_TYPE, MIB_TCP6TABLE_OWNER_PID, MIB_TCPTABLE_OWNER_PID,
        MIB_UNICASTIPADDRESS_ROW, NotifyRouteChange2, NotifyUnicastIpAddressChange, TCP_TABLE_OWNER_PID_CONNECTIONS,
    };
    use windows::Win32::Networking::WinSock::{AF_INET, AF_INET6, AF_UNSPEC, SOCKADDR_INET};

    use crate::net_change::{Conn, Look, Way};

    pub fn listen(tx: Sender<()>) -> windows::core::Result<()> {
        // For the app's life, as the notifications are.
        let tx: *const Sender<()> = Box::leak(Box::new(tx));
        let mut handle = HANDLE::default();
        // SAFETY: the callbacks are 'static and so is the sender they get.
        unsafe {
            NotifyRouteChange2(AF_UNSPEC, Some(route), tx.cast(), false, &mut handle).ok()?;
            NotifyUnicastIpAddressChange(AF_UNSPEC, Some(address), Some(tx.cast()), false, &mut handle).ok()
        }
    }

    unsafe extern "system" fn route(tx: *const c_void, _: *const MIB_IPFORWARD_ROW2, _: MIB_NOTIFICATION_TYPE) {
        // SAFETY: `listen`'s sender, never freed.
        let _ = unsafe { &*tx.cast::<Sender<()>>() }.send(());
    }

    unsafe extern "system" fn address(tx: *const c_void, _: *const MIB_UNICASTIPADDRESS_ROW, _: MIB_NOTIFICATION_TYPE) {
        // SAFETY: as `route`'s.
        let _ = unsafe { &*tx.cast::<Sender<()>>() }.send(());
    }

    pub fn look() -> Option<Look> {
        Some(Look::take(connections(), way))
    }

    fn way(to: IpAddr) -> Option<Way> {
        let to = SOCKADDR_INET::from(SocketAddr::new(to, 0));
        let mut route = MIB_IPFORWARD_ROW2::default();
        let mut source = SOCKADDR_INET::default();
        // SAFETY: whole structures, filled in by the call.
        if unsafe { GetBestRoute2(None, 0, None, &to, 0, &mut route, &mut source) } != NO_ERROR {
            return None;
        }
        Some(Way { iface: route.InterfaceIndex, gateway: ip(&route.NextHop).filter(|a| !a.is_unspecified()), source: ip(&source) })
    }

    fn ip(a: &SOCKADDR_INET) -> Option<IpAddr> {
        // SAFETY: read as the family it says it is.
        unsafe {
            match a.si_family {
                AF_INET => Some(Ipv4Addr::from(a.Ipv4.sin_addr).into()),
                AF_INET6 => Some(Ipv6Addr::from(a.Ipv6.sin6_addr).into()),
                _ => None,
            }
        }
    }

    /// This process's TCP connections, libtacky's among them.
    fn connections() -> Vec<Conn> {
        let me = std::process::id();
        let port = |p: u32| u16::from_be(p as u16);
        let mut out = Vec::new();
        if let Some(t) = table(u32::from(AF_INET.0)) {
            // SAFETY: the system's table: as many rows as it says.
            let rows = unsafe {
                let t = t.as_ptr().cast::<MIB_TCPTABLE_OWNER_PID>();
                std::slice::from_raw_parts((&raw const (*t).table).cast::<windows::Win32::NetworkManagement::IpHelper::MIB_TCPROW_OWNER_PID>(), (*t).dwNumEntries as usize)
            };
            out.extend(rows.iter().filter(|r| r.dwOwningPid == me).map(|r| Conn {
                local: SocketAddr::new(Ipv4Addr::from(r.dwLocalAddr.to_ne_bytes()).into(), port(r.dwLocalPort)),
                peer: SocketAddr::new(Ipv4Addr::from(r.dwRemoteAddr.to_ne_bytes()).into(), port(r.dwRemotePort)),
            }));
        }
        if let Some(t) = table(u32::from(AF_INET6.0)) {
            // SAFETY: as above.
            let rows = unsafe {
                let t = t.as_ptr().cast::<MIB_TCP6TABLE_OWNER_PID>();
                std::slice::from_raw_parts((&raw const (*t).table).cast::<windows::Win32::NetworkManagement::IpHelper::MIB_TCP6ROW_OWNER_PID>(), (*t).dwNumEntries as usize)
            };
            out.extend(rows.iter().filter(|r| r.dwOwningPid == me).map(|r| Conn {
                local: SocketAddr::new(Ipv6Addr::from(r.ucLocalAddr).into(), port(r.dwLocalPort)),
                peer: SocketAddr::new(Ipv6Addr::from(r.ucRemoteAddr).into(), port(r.dwRemotePort)),
            }));
        }
        out
    }

    /// The system's table of connections in one family, aligned for its rows.
    fn table(family: u32) -> Option<Vec<u32>> {
        let mut size = 0u32;
        // It can grow between the question for its size and the table.
        for _ in 0..4 {
            let mut buf = vec![0u32; (size as usize).div_ceil(4).max(1)];
            let mut have = (buf.len() * 4) as u32;
            // SAFETY: `buf` is writable for `have` bytes.
            let rc = unsafe { GetExtendedTcpTable(Some(buf.as_mut_ptr().cast()), &mut have, false, family, TCP_TABLE_OWNER_PID_CONNECTIONS, 0) };
            if rc == NO_ERROR.0 {
                return Some(buf);
            }
            size = have + 1024;
        }
        None
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        #[test]
        fn the_system_answers_and_our_connections_are_found() {
            let server = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
            let c = std::net::TcpStream::connect(server.local_addr().unwrap()).unwrap();
            let ours = Conn { local: c.local_addr().unwrap(), peer: c.peer_addr().unwrap() };
            assert!(connections().contains(&ours));
            // Wine 8, where this was run, has no GetBestRoute2.
            if let Some(way) = way(ours.peer.ip()) {
                assert_eq!(way.source, Some(ours.local.ip()));
            }
            let (tx, _rx) = std::sync::mpsc::channel();
            listen(tx).expect("the notifications");
        }
    }
}

#[cfg(target_os = "macos")]
mod system {
    use std::ffi::{CString, c_void};
    use std::net::IpAddr;
    use std::ptr::{null, null_mut};
    use std::sync::mpsc::Sender;

    use objc2::rc::Retained;
    use objc2::runtime::AnyObject;
    use objc2_foundation::{NSArray, NSDictionary, NSString};

    use crate::net_change::{Look, Way};

    /// `SCDynamicStoreContext`.
    #[repr(C)]
    struct Context {
        version: isize,
        info: *mut c_void,
        retain: *const c_void,
        release: *const c_void,
        describe: *const c_void,
    }

    type Changed = extern "C" fn(store: *const c_void, keys: *const c_void, info: *mut c_void);

    // NSString, NSArray and NSDictionary are CFString, CFArray and
    // CFDictionary (toll-free bridged).
    #[link(name = "SystemConfiguration", kind = "framework")]
    unsafe extern "C" {
        fn SCDynamicStoreCreate(allocator: *const c_void, name: *const NSString, changed: Option<Changed>, context: *mut Context) -> *const c_void;
        fn SCDynamicStoreSetNotificationKeys(store: *const c_void, keys: *const NSArray<NSString>, patterns: *const NSArray<NSString>) -> u8;
        fn SCDynamicStoreCreateRunLoopSource(allocator: *const c_void, store: *const c_void, order: isize) -> *mut c_void;
        fn SCDynamicStoreCopyValue(store: *const c_void, key: *const NSString) -> *mut AnyObject;
    }

    #[link(name = "CoreFoundation", kind = "framework")]
    unsafe extern "C" {
        static kCFRunLoopDefaultMode: *const c_void;
        fn CFRunLoopGetCurrent() -> *mut c_void;
        fn CFRunLoopAddSource(run: *mut c_void, source: *mut c_void, mode: *const c_void);
        fn CFRunLoopRun();
    }

    extern "C" fn changed(_store: *const c_void, _keys: *const c_void, info: *mut c_void) {
        // SAFETY: `listen`'s sender, never freed.
        let _ = unsafe { &*info.cast::<Sender<()>>() }.send(());
    }

    pub fn listen(tx: Sender<()>) -> Result<(), String> {
        std::thread::Builder::new()
            .name("scdynamicstore".into())
            .spawn(move || {
                // For the app's life, as the store and this thread are.
                let info: *mut Sender<()> = Box::leak(Box::new(tx));
                let mut context = Context { version: 0, info: info.cast(), retain: null(), release: null(), describe: null() };
                let name = NSString::from_str("another.im");
                let patterns = NSArray::from_retained_slice(&[
                    NSString::from_str("State:/Network/Global/IPv[46]"),
                    NSString::from_str("State:/Network/Interface/[^/]+/IPv[46]"),
                ]);
                // SAFETY: live objects of the kinds the calls take; the
                // store and its source are kept (never released).
                unsafe {
                    let store = SCDynamicStoreCreate(null(), &*name, Some(changed), &mut context);
                    let source = if store.is_null() || SCDynamicStoreSetNotificationKeys(store, null(), &*patterns) == 0 {
                        null_mut()
                    } else {
                        SCDynamicStoreCreateRunLoopSource(null(), store, 0)
                    };
                    if source.is_null() {
                        eprintln!("anotherim: no change of the network heard: the system's configuration store refused");
                        return;
                    }
                    CFRunLoopAddSource(CFRunLoopGetCurrent(), source, kCFRunLoopDefaultMode);
                    CFRunLoopRun();
                }
            })
            .map(drop)
            .map_err(|e| e.to_string())
    }

    pub fn look() -> Option<Look> {
        Some(Look { v4: way("IPv4"), v6: way("IPv6"), conns: Vec::new() })
    }

    /// The way out in one family: the primary interface, its router and its address.
    fn way(family: &str) -> Option<Way> {
        let global = value(&format!("State:/Network/Global/{family}"))?;
        let iface = text(&global, "PrimaryInterface")?;
        let own = value(&format!("State:/Network/Interface/{iface}/{family}"));
        let source = own.and_then(|d| {
            let list = d.objectForKey(&NSString::from_str("Addresses"))?.downcast::<NSArray>().ok()?;
            // In IPv6 the link's own address comes first, which every network gives.
            list.iter().filter_map(|a| a.downcast_ref::<NSString>()?.to_string().parse::<IpAddr>().ok()).find(|a| match a {
                IpAddr::V6(a) => (a.segments()[0] & 0xffc0) != 0xfe80,
                IpAddr::V4(_) => true,
            })
        });
        let name = CString::new(iface).ok()?;
        // SAFETY: a C string.
        let iface = unsafe { libc::if_nametoindex(name.as_ptr()) };
        // `fe80::1%en0`: the interface is told apart already.
        let gateway = text(&global, "Router").and_then(|r| r.split('%').next()?.parse().ok());
        Some(Way { iface, gateway, source })
    }

    fn value(key: &str) -> Option<Retained<NSDictionary>> {
        // SAFETY: no store: the call opens one of its own; what it answers
        // is ours to release.
        let v = unsafe { Retained::from_raw(SCDynamicStoreCopyValue(null(), &*NSString::from_str(key))) }?;
        v.downcast::<NSDictionary>().ok()
    }

    fn text(d: &NSDictionary, key: &str) -> Option<String> {
        let v = d.objectForKey(&NSString::from_str(key))?;
        Some(v.downcast_ref::<NSString>()?.to_string())
    }
}
