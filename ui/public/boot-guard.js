// After boot-probe.js (index.html): when that file did not run -- the engine
// could not parse the bundle's syntax, see there -- the page says so instead
// of staying white, before the module bundle is even fetched. ES5 only, down
// to `var` and string concatenation, since the engines this is for are the
// ones that choke on anything newer. The one condition is the probe's flag,
// never a timer, so a slow start on a supported engine cannot trigger it.
//
// On Android the fix is a newer Android System WebView, and the message
// links to it on Google Play: through the Android shell's own opener
// (AndroidShell.openLink, MainActivity.kt, which takes https links) in the
// app, and as a market: link, which a browser hands to Play, elsewhere.
// Anywhere else the message is the generic one: this browser is too old.
(function () {
    'use strict';
    // The Android shell's question (BootWatch.kt, src/boot-watch.ts): from
    // here on the page is ours and starting, until the bundle answers it
    // itself; an engine too old for the bundle is a stop the page has said,
    // which the shell leaves on screen.
    var supported = window.anotherimEngine === 'es2020';
    window.__anotherBoot = function () {
        return supported ? 'boot:html' : 'stalled:engine';
    };
    if (supported) {
        // The splash index.html drew is the one spinner from its first frame
        // on: the shell takes its own (BootCover, MainActivity.kt) away when
        // told, not two of them on screen at once (forge #263). Told from the
        // frame that paints it, so the window is never left bare either: a
        // page that gets no frame (a frozen process) keeps the shell's.
        var shell = window.AndroidShell;
        if (shell && typeof shell.bootPhase === 'function' && document.getElementById('boot-splash') && window.requestAnimationFrame) {
            window.requestAnimationFrame(function () {
                try {
                    if (document.getElementById('boot-splash')) shell.bootPhase('splash');
                } catch (e) {
                    // An older shell, or none.
                }
            });
        }
        return;
    }
    var android = /\bAndroid\b/.test(navigator.userAgent || '');
    var play = 'https://play.google.com/store/apps/details?id=com.google.android.webview';
    var market = 'market://details?id=com.google.android.webview';

    function el(tag, text, style) {
        var e = document.createElement(tag);
        if (text) e.appendChild(document.createTextNode(text));
        if (style) e.setAttribute('style', style);
        return e;
    }
    var box = el('div', null, 'font: 16px/1.5 system-ui, sans-serif; max-width: 32em; margin: 15vh auto; padding: 0 1.5em;');
    box.id = 'boot-guard';
    if (android) {
        box.appendChild(el('h1', 'Update Android System WebView', 'font-size: 1.4em;'));
        box.appendChild(
            el('p', 'The Android System WebView on this device is too old to run another.im. Update it from Google Play, then open the app again.'),
        );
        var link = el('a', 'Open Android System WebView in Google Play');
        link.href = market;
        link.onclick = function (ev) {
            // In the app, the shell opens the https address (Play takes it);
            // a browser follows the market: link itself.
            var shell = window.AndroidShell;
            if (shell && typeof shell.openLink === 'function') {
                if (ev && ev.preventDefault) ev.preventDefault();
                shell.openLink(play);
            }
        };
        box.appendChild(el('p')).appendChild(link);
        var plain = el('a', play);
        plain.href = play;
        box.appendChild(el('p', 'Or at ')).appendChild(plain);
    } else {
        box.appendChild(el('h1', 'This browser is too old', 'font-size: 1.4em;'));
        box.appendChild(el('p', 'This browser, or the web view the app runs in, is too old to run another.im. Update it and open the page again.'));
    }
    document.body.appendChild(box);
})();
