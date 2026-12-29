# Telegram links

A `t.me` address or a `tg:` link opens in the app while an account is
linked to Telegram through a gateway. With none linked they are
what they were: `t.me` is the browser's, `tg:` is plain words.

## Which links

`ui/src/state/telegram-link.ts` reads them, and only these:

| Link | Opens |
|---|---|
| `t.me/NAME`, `NAME.t.me`, `t.me/s/NAME`, `tg://resolve?domain=NAME` | the person, bot, group or channel |
| the same with `/123` or `&post=123` | that message |
| `t.me/NAME/TOPIC/123`, `?thread=TOPIC` | the message in a forum's topic |
| `t.me/c/ID/123`, `tg://privatepost?channel=ID&post=123` | the message in a private group you are in |
| `t.me/+HASH`, `t.me/joinchat/HASH`, `tg://join?invite=HASH` | the invite |
| `t.me/BOT?start=X`, `tg://resolve?domain=BOT&start=X` | the bot, `/start X` in the empty field |
| `tg://user?id=ID` | the person |

`telegram.me` and `telegram.dog` count as `t.me`. Login codes, proxies,
payments, sticker sets, mini apps, phone numbers and anything else stay the
browser's; a `tg:` one of these handed over by the system says "This link
opens only in Telegram."

## What a tap does

Telegram is asked only on a tap, never for a link merely shown. Nothing is
joined, sent or started by it:

- a group you are not in shows what it is and asks "Join this Telegram
  chat?" (the gateway's `join` command, whose last step is what joins), also
  when you left it and its old chat is still in the list. Join on that chat
  goes the same way if a link opened since the start named the group; the
  gateway takes a link or a name, no address, so else it refuses in words;
- a bot's start words wait in the field;
- what Telegram does not find says so and offers the browser.

A link from another program asks "Open link?" first, unless the app already
has the chat. With several accounts linked the one in front is asked; if
another one has the chat, that one opens it. "Open in browser" on the
message's menu goes past all this.

## Links from other programs

After Telegram is linked the app asks once: "Open Telegram links in
another.im?" The answer is a switch from then on, under the Telegram gateway
in Service discovery and in the settings' search, there only while linked.

The system is told at run time and the packages declare nothing, so an app
with no Telegram in it is offered nowhere:

| System | How |
|---|---|
| Android | an activity alias switched on; from Android 12 also `t.me` pages, which stay the browser's until you add them under the app's "Open by default" |
| Windows | an entry in Default apps; pick another.im there for TG links |
| Linux packages, AppImage | `~/.local/share/applications/im.another.messenger.tg.desktop` |
| Flatpak, macOS | not offered: neither can be told at run time |

It is never made the default over an installed Telegram; choosing it is up
to you. On Linux: `xdg-mime default im.another.messenger.tg.desktop
x-scheme-handler/tg`.

Declaring `tg:` in the Flatpak or the Mac bundle for good was looked at and
left: with nothing linked, a link would have to go on to its `t.me` page,
and that page calls `tg:` again as it opens.

## When Telegram counts as linked

`ui/src/state/telegram-linked.ts`: the gateway's registration says
`<registered/>` and its presence is there with no `<show/>`. A login begun,
a code awaited, or a session not known to be good yet is neither. It stops
counting when the account is unlinked or removed, when the gateway leaves
the roster, when the registration says no twice half a minute apart (the
session ended on Telegram's side), or when the server has not listed the
gateway for a week. No answer, being offline and an account turned off
change nothing. The word is kept in the installation's settings
(`telegram_linked`; the answer in `telegram_links`).
