//! The network changed under a desktop app: what counts as a change, and
//! when libtacky is told of it (issue #335).
//!
//! A stream's socket outlives the network it was made on: a cable plugged
//! in for the Wi-Fi, a VPN on or off, and the socket waits out its ping,
//! up to a minute, with every message behind it. The page's engine says
//! `online` only where there was no network before (ui/src/state/shell.ts),
//! and the wake after a sleep is device_lock.rs's. So the shell hears the
//! system's own word that routes or addresses moved (net_change_watch.rs),
//! looks what is different, and says `conn network_changed` where it is
//! something of ours: a connected session is asked for an answer and kept
//! if it gives one, a waiting one dials at once.
//!
//! The system's word alone is no news: containers, their bridges and other
//! people's tunnels come and go all day on a developer's machine. What
//! counts ([Watch]) is the way out, by which interface, gateway and own
//! address the system would now reach the internet, and the way to each
//! server this process has a connection to, which a VPN for some addresses
//! only can move alone. Asked of the system's routing table: nothing is
//! sent and no name is looked up. An account behind Tor, I2P or a proxy has
//! its connection to that proxy, on this computer mostly, and dials through
//! it again.
//!
//! No network at all is not said here: the page's `offline` does, as
//! before, and with no way out there is nothing to dial. Its return is
//! said, also where it is the same network again.
//!
//! Plain `std` (`make test-shell`): the rules, the wait for a burst's end
//! and Linux's netlink messages; the hooks are net_change_watch.rs.

use std::net::{IpAddr, SocketAddr};
use std::sync::mpsc::{Receiver, RecvTimeoutError};
use std::time::{Duration, Instant};

/// How the system reaches an address: the interface, the gateway (none
/// where the address is on the link itself) and this computer's address there.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Way {
    pub iface: u32,
    pub gateway: Option<IpAddr>,
    pub source: Option<IpAddr>,
}

/// A TCP connection of this process.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Conn {
    pub local: SocketAddr,
    pub peer: SocketAddr,
}

/// One look at the system: the way out in IPv4 and in IPv6, and each
/// connection with the way its server is reached by now.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Look {
    pub v4: Option<Way>,
    pub v6: Option<Way>,
    pub conns: Vec<(Conn, Option<Way>)>,
}

/// An address inside the internet for each family, whose way is the way
/// out: a.root-servers.net's. Only ever looked up in the routing table.
pub const OUT_V4: IpAddr = IpAddr::V4(std::net::Ipv4Addr::new(198, 41, 0, 4));
pub const OUT_V6: IpAddr = IpAddr::V6(std::net::Ipv6Addr::new(0x2001, 0x503, 0xba3e, 0, 0, 0, 2, 0x30));

/// Whether two of this computer's addresses are in the same place: in IPv6
/// by the network's half alone, since a computer takes a new private
/// address there every day and keeps the old one for what uses it.
fn same_source(a: Option<IpAddr>, b: Option<IpAddr>) -> bool {
    match (a, b) {
        (Some(IpAddr::V6(a)), Some(IpAddr::V6(b))) => a.segments()[..4] == b.segments()[..4],
        _ => a == b,
    }
}

fn same_way(a: Option<Way>, b: Option<Way>) -> bool {
    match (a, b) {
        (Some(a), Some(b)) => a.iface == b.iface && a.gateway == b.gateway && same_source(a.source, b.source),
        (None, None) => true,
        _ => false,
    }
}

impl Look {
    /// The system, asked through `way`: the way to an address, or none.
    /// Connections inside this computer (a proxy's) and on a bare link
    /// have no way to lose and are left out.
    pub fn take(conns: Vec<Conn>, mut way: impl FnMut(IpAddr) -> Option<Way>) -> Look {
        let mut look = Look { v4: way(OUT_V4), v6: way(OUT_V6), conns: Vec::new() };
        for c in conns {
            let c = Conn { local: canonical(c.local), peer: canonical(c.peer) };
            if routed(c.peer.ip()) {
                look.conns.push((c, way(c.peer.ip())));
            }
        }
        look
    }

    /// Whether anything can be reached: a way out, or to a server we use.
    fn any(&self) -> bool {
        self.v4.is_some() || self.v6.is_some() || self.conns.iter().any(|(_, w)| w.is_some())
    }
}

/// `::ffff:192.0.2.1` as the IPv4 address it is.
fn canonical(a: SocketAddr) -> SocketAddr {
    SocketAddr::new(a.ip().to_canonical(), a.port())
}

/// Whether an address is reached by a route that can change.
fn routed(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(a) => !(a.is_loopback() || a.is_link_local() || a.is_unspecified()),
        IpAddr::V6(a) => !(a.is_loopback() || a.is_unspecified() || (a.segments()[0] & 0xffc0) == 0xfe80),
    }
}

/// What was seen last, and so whether a new look is a change.
#[derive(Debug, Default)]
pub struct Watch {
    /// The last look with a network in it.
    last: Option<Look>,
    /// No network at the last look.
    cut: bool,
}

impl Watch {
    /// A new look: whether libtacky is to be told. The network the app
    /// started with is no change.
    pub fn look(&mut self, now: Look) -> bool {
        if !now.any() {
            self.cut = true;
            return false;
        }
        let back = std::mem::take(&mut self.cut);
        let told = back || self.last.as_ref().is_some_and(|was| changed(was, &now));
        self.last = Some(now);
        told
    }
}

fn changed(was: &Look, now: &Look) -> bool {
    !same_way(was.v4, now.v4)
        || !same_way(was.v6, now.v6)
        || now.conns.iter().any(|(c, way)| match was.conns.iter().find(|(o, _)| o == c) {
            Some((_, before)) => !same_way(*before, *way),
            // Made since the last look: over if its own address is not the
            // one its server is reached from now.
            None => !way.is_some_and(|w| same_source(w.source, Some(c.local.ip()))),
        })
}

/// A burst is over when the system has said nothing for this long...
pub const QUIET: Duration = Duration::from_millis(300);
/// ...and is looked at after this long whatever it goes on saying: a
/// machine starting containers in a row still hears of its own network.
pub const AT_MOST: Duration = Duration::from_millis(1500);

/// Follow the system's word (`heard`, one () each, whatever it was about)
/// until its sender is gone: once per burst a look is taken, and `say`
/// called where it is a change. A look that could not be taken (None)
/// changes nothing. Between bursts this waits without waking.
pub fn follow(heard: &Receiver<()>, mut look: impl FnMut() -> Option<Look>, mut say: impl FnMut()) {
    let mut watch = Watch::default();
    if let Some(first) = look() {
        watch.look(first);
    }
    while heard.recv().is_ok() {
        settle(heard, QUIET, AT_MOST);
        if look().is_some_and(|now| watch.look(now)) {
            say();
        }
    }
}

/// Wait for a burst's end: `quiet` without a word, `at_most` in all.
fn settle(heard: &Receiver<()>, quiet: Duration, at_most: Duration) {
    let end = Instant::now() + at_most;
    loop {
        let left = end.saturating_duration_since(Instant::now());
        if left.is_zero() {
            return;
        }
        match heard.recv_timeout(quiet.min(left)) {
            Ok(()) => {}
            Err(RecvTimeoutError::Timeout | RecvTimeoutError::Disconnected) => return,
        }
    }
}

/// Linux's routing socket (rtnetlink): the question for the way to an
/// address, and its answer.
pub mod netlink {
    use std::net::{IpAddr, Ipv4Addr, Ipv6Addr};

    use super::Way;

    /// The groups whose word is worth a look: addresses, routes and the
    /// rules that choose a table (a VPN's), in IPv4 and in IPv6.
    pub const GROUPS: u32 = 0x10 | 0x40 | 0x80 | 0x100 | 0x400 | 1 << 18;

    const NLMSG_ERROR: u16 = 2;
    const RTM_NEWROUTE: u16 = 24;
    const RTM_GETROUTE: u16 = 26;
    const NLM_F_REQUEST: u16 = 1;
    const AF_INET: u8 = 2;
    const AF_INET6: u8 = 10;
    const RTA_DST: u16 = 1;
    const RTA_OIF: u16 = 4;
    const RTA_GATEWAY: u16 = 5;
    const RTA_PREFSRC: u16 = 7;
    /// A gateway of the other family (IPv4 through an IPv6 router).
    const RTA_VIA: u16 = 18;
    const RTN_UNICAST: u8 = 1;
    const RTN_LOCAL: u8 = 2;
    /// `nlmsghdr` and `rtmsg`.
    const HEAD: usize = 16;
    const ROUTE: usize = 12;

    /// "By which way is `to` reached", numbered `seq`.
    pub fn ask(to: IpAddr, seq: u32) -> Vec<u8> {
        let (family, addr) = match to {
            IpAddr::V4(a) => (AF_INET, a.octets().to_vec()),
            IpAddr::V6(a) => (AF_INET6, a.octets().to_vec()),
        };
        let mut m = Vec::with_capacity(HEAD + ROUTE + 4 + addr.len());
        m.extend(((HEAD + ROUTE + 4 + addr.len()) as u32).to_ne_bytes());
        m.extend(RTM_GETROUTE.to_ne_bytes());
        m.extend(NLM_F_REQUEST.to_ne_bytes());
        m.extend(seq.to_ne_bytes());
        m.extend([0; 4]);
        m.extend([family, (addr.len() * 8) as u8]);
        m.extend([0; ROUTE - 2]);
        m.extend(((4 + addr.len()) as u16).to_ne_bytes());
        m.extend(RTA_DST.to_ne_bytes());
        m.extend(addr);
        m
    }

    /// The answer to question `seq`: the way, or `Some(None)` where there is
    /// none (no route, or one that refuses). None for any other message.
    pub fn answer(m: &[u8], seq: u32) -> Option<Option<Way>> {
        let len = u32_at(m, 0)? as usize;
        let kind = u16_at(m, 4)?;
        if u32_at(m, 8)? != seq {
            return None;
        }
        if kind == NLMSG_ERROR {
            return Some(None);
        }
        let body = m.get(HEAD..len)?;
        if kind != RTM_NEWROUTE || body.len() < ROUTE {
            return None;
        }
        if !matches!(body[7], RTN_UNICAST | RTN_LOCAL) {
            return Some(None);
        }
        let mut way = Way { iface: 0, gateway: None, source: None };
        let mut rest = &body[ROUTE..];
        while let (Some(n), Some(kind)) = (u16_at(rest, 0), u16_at(rest, 2)) {
            let Some(value) = rest.get(4..n as usize) else { break };
            match kind {
                RTA_OIF => way.iface = u32_at(value, 0).unwrap_or(0),
                RTA_GATEWAY => way.gateway = address(value),
                RTA_VIA => way.gateway = value.get(2..).and_then(address),
                RTA_PREFSRC => way.source = address(value),
                _ => {}
            }
            rest = rest.get((n as usize).next_multiple_of(4)..).unwrap_or(&[]);
        }
        Some(Some(way))
    }

    fn address(b: &[u8]) -> Option<IpAddr> {
        if let Ok(a) = <[u8; 4]>::try_from(b) {
            return Some(Ipv4Addr::from(a).into());
        }
        <[u8; 16]>::try_from(b).ok().map(|a| Ipv6Addr::from(a).into())
    }

    fn u16_at(b: &[u8], at: usize) -> Option<u16> {
        Some(u16::from_ne_bytes(b.get(at..at + 2)?.try_into().ok()?))
    }

    fn u32_at(b: &[u8], at: usize) -> Option<u32> {
        Some(u32::from_ne_bytes(b.get(at..at + 4)?.try_into().ok()?))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ip(s: &str) -> IpAddr {
        s.parse().unwrap()
    }
    fn way(iface: u32, gateway: &str, source: &str) -> Option<Way> {
        Some(Way { iface, gateway: gateway.parse().ok(), source: Some(ip(source)) })
    }
    fn conn(local: &str, peer: &str) -> Conn {
        Conn { local: local.parse().unwrap(), peer: peer.parse().unwrap() }
    }
    fn wifi() -> Option<Way> {
        way(3, "192.168.1.1", "192.168.1.20")
    }
    fn at(v4: Option<Way>) -> Look {
        Look { v4, ..Look::default() }
    }

    #[test]
    fn another_way_out_is_told_once() {
        let mut w = Watch::default();
        assert!(!w.look(at(wifi())), "what the app started with");
        let cable = way(2, "10.0.0.1", "10.0.0.7");
        assert!(w.look(at(cable)));
        assert!(!w.look(at(cable)));
        // The gateway alone, the address alone.
        assert!(w.look(at(way(2, "10.0.0.2", "10.0.0.7"))));
        assert!(w.look(at(way(2, "10.0.0.2", "10.0.0.8"))));
    }

    #[test]
    fn a_bridge_that_comes_and_goes_is_nothing() {
        // The system speaks of docker0's address and routes; the way out
        // and the way to our server are what they were.
        let c = conn("192.168.1.20:41000", "203.0.113.5:5222");
        let look = Look { conns: vec![(c, wifi())], ..at(wifi()) };
        let mut w = Watch::default();
        for _ in 0..5 {
            assert!(!w.look(look.clone()));
        }
    }

    #[test]
    fn the_network_lost_is_not_told_and_its_return_is() {
        let mut w = Watch::default();
        w.look(at(wifi()));
        assert!(!w.look(at(None)), "the page's `offline` says it");
        assert!(!w.look(at(None)));
        assert!(w.look(at(wifi())), "the same network again");
        assert!(!w.look(at(wifi())));
        // Started with none.
        let mut w = Watch::default();
        assert!(!w.look(at(None)));
        assert!(w.look(at(wifi())));
    }

    #[test]
    fn a_vpn_for_the_servers_network_alone_counts() {
        let c = conn("10.8.0.2:41000", "10.20.0.5:5222");
        let tunnel = way(9, "", "10.8.0.2");
        let mut w = Watch::default();
        w.look(at(wifi()));
        // Signed in over it since the last look: its way is its own.
        assert!(!w.look(Look { conns: vec![(c, tunnel)], ..at(wifi()) }));
        // The tunnel is gone; the way out never moved.
        let gone = Look { conns: vec![(c, wifi())], ..at(wifi()) };
        assert!(w.look(gone.clone()));
        assert!(!w.look(gone));
    }

    #[test]
    fn a_connection_made_since_the_last_look_counts_by_its_own_address() {
        let c = conn("192.168.1.20:41000", "203.0.113.5:5222");
        let mut w = Watch::default();
        w.look(at(wifi()));
        assert!(!w.look(Look { conns: vec![(c, wifi())], ..at(wifi()) }));
        let old = conn("192.168.7.7:41000", "203.0.113.5:5222");
        assert!(w.look(Look { conns: vec![(c, wifi()), (old, wifi())], ..at(wifi()) }));
        // One that ended is nothing.
        assert!(!w.look(at(wifi())));
    }

    #[test]
    fn a_new_private_ipv6_address_is_the_same_place() {
        let v6 = |source| Look { v6: way(3, "fe80::1", source), ..Look::default() };
        let mut w = Watch::default();
        w.look(v6("2001:db8:1:2:aaaa::1"));
        assert!(!w.look(v6("2001:db8:1:2:bbbb::1")));
        assert!(w.look(v6("2001:db8:1:3:bbbb::1")), "the provider's new prefix");
    }

    #[test]
    fn a_look_leaves_out_what_no_route_can_move() {
        let conns = vec![
            conn("127.0.0.1:5000", "127.0.0.1:9050"),
            conn("[::1]:5000", "[::1]:7656"),
            conn("[fe80::2]:5000", "[fe80::1]:5222"),
            conn("[::ffff:192.168.1.20]:41000", "[::ffff:203.0.113.5]:5222"),
        ];
        let mut asked = Vec::new();
        let look = Look::take(conns, |to| {
            asked.push(to);
            wifi()
        });
        assert_eq!(asked, vec![OUT_V4, OUT_V6, ip("203.0.113.5")]);
        assert_eq!(look.conns, vec![(conn("192.168.1.20:41000", "203.0.113.5:5222"), wifi())]);
    }

    #[test]
    fn a_burst_is_one_look_and_its_end_ends_the_watch() {
        let (tx, rx) = std::sync::mpsc::channel();
        let looks = std::cell::Cell::new(0);
        let mut said = 0;
        for _ in 0..50 {
            tx.send(()).unwrap();
        }
        drop(tx);
        follow(
            &rx,
            || {
                looks.set(looks.get() + 1);
                Some(at(if looks.get() == 1 { wifi() } else { way(2, "10.0.0.1", "10.0.0.7") }))
            },
            || said += 1,
        );
        assert_eq!((looks.get(), said), (2, 1));
    }

    #[test]
    fn a_burst_without_end_is_looked_at_all_the_same() {
        let (tx, rx) = std::sync::mpsc::channel();
        let stop = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
        let over = stop.clone();
        let noise = std::thread::spawn(move || {
            while !over.load(std::sync::atomic::Ordering::Relaxed) && tx.send(()).is_ok() {
                std::thread::sleep(Duration::from_millis(5));
            }
        });
        let t = Instant::now();
        settle(&rx, Duration::from_millis(500), Duration::from_millis(200));
        let took = t.elapsed();
        stop.store(true, std::sync::atomic::Ordering::Relaxed);
        noise.join().unwrap();
        assert!(took >= Duration::from_millis(200) && took < Duration::from_secs(5), "{took:?}");
    }

    /// A route message as the kernel writes it.
    fn route(seq: u32, kind: u8, attrs: &[(u16, &[u8])]) -> Vec<u8> {
        let mut m = vec![0u8; 28];
        m[4..6].copy_from_slice(&24u16.to_ne_bytes());
        m[8..12].copy_from_slice(&seq.to_ne_bytes());
        m[16 + 7] = kind;
        for (k, v) in attrs {
            m.extend((4 + v.len() as u16).to_ne_bytes());
            m.extend(k.to_ne_bytes());
            m.extend(*v);
            m.resize(m.len().next_multiple_of(4), 0);
        }
        let n = m.len() as u32;
        m[..4].copy_from_slice(&n.to_ne_bytes());
        m
    }

    #[test]
    fn netlink_answers_are_read() {
        let iface = 3u32.to_ne_bytes();
        let m = route(7, 1, &[(15, &[1]), (4, &iface), (5, &[192, 168, 1, 1]), (7, &[192, 168, 1, 20])]);
        assert_eq!(netlink::answer(&m, 7), Some(wifi()));
        assert_eq!(netlink::answer(&m, 8), None, "another question's");
        // IPv4 through an IPv6 router: family, then the address.
        let mut via = 10u16.to_ne_bytes().to_vec();
        via.extend("fe80::1".parse::<std::net::Ipv6Addr>().unwrap().octets());
        let m = route(1, 1, &[(4, &iface), (18, &via), (7, &[10, 0, 0, 7])]);
        assert_eq!(netlink::answer(&m, 1), Some(way(3, "fe80::1", "10.0.0.7")));
        // Unreachable by a route that says so, and by there being none.
        assert_eq!(netlink::answer(&route(1, 7, &[]), 1), Some(None));
        let mut none = route(1, 0, &[]);
        none[4..6].copy_from_slice(&2u16.to_ne_bytes());
        assert_eq!(netlink::answer(&none, 1), Some(None));
        // Cut short anywhere: no way made up, no panic.
        for n in 0..m.len() {
            assert_eq!(netlink::answer(&m[..n], 1), None);
        }
    }

    #[test]
    fn netlink_questions_name_the_address() {
        let q = netlink::ask(ip("198.41.0.4"), 5);
        assert_eq!(q.len(), 36);
        assert_eq!(q[..4], 36u32.to_ne_bytes());
        assert_eq!((q[16], q[17]), (2, 32));
        assert_eq!(q[32..], [198, 41, 0, 4]);
        let q = netlink::ask(OUT_V6, 5);
        assert_eq!((q.len(), q[16], q[17]), (48, 10, 128));
    }
}
