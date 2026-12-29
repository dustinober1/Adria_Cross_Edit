/**
 * Adria's Flodesk popup (free guide signup).
 * The design, wording and emails are edited in Flodesk. Flodesk is set to open the
 * popup on every page load, so timing is controlled here: it opens once after a
 * short delay, then stays away for 30 days on that browser.
 */
(function () {
    var FORM_ID = '6aca709df88288f9a1eba99d';
    var DELAY_MS = 10000;
    var QUIET_MS = 30 * 24 * 60 * 60 * 1000;
    var SEEN_KEY = 'flodesk-popup-seen';

    function seenRecently() {
        try {
            return Date.now() - Number(localStorage.getItem(SEEN_KEY) || 0) < QUIET_MS;
        } catch (e) {
            return true; // Can't remember visitors, so don't risk showing it on every page
        }
    }

    function markSeen() {
        try { localStorage.setItem(SEEN_KEY, String(Date.now())); } catch (e) { /* storage blocked */ }
    }

    function loadScript(src, isModule) {
        var script = document.createElement('script');
        script.async = true;
        if (isModule) script.type = 'module';
        else script.noModule = true;
        script.onload = markSeen;
        script.src = src;
        document.head.appendChild(script);
    }

    function openPopup() {
        if (seenRecently()) return; // May have opened in another tab during the delay

        window.FlodeskObject = 'fd';
        window.fd = window.fd || function () {
            (window.fd.q = window.fd.q || []).push(arguments);
        };
        var version = '?v=' + Math.floor(Date.now() / 120000) * 60;
        loadScript('https://assets.flodesk.com/universal.mjs' + version, true);
        loadScript('https://assets.flodesk.com/universal.js' + version, false);

        window.fd('form', { formId: FORM_ID });
    }

    if (!seenRecently()) setTimeout(openPopup, DELAY_MS);
})();
