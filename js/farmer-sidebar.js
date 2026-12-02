// =========================================
// FARMER HUB SIDEBAR (shared)
// Adds the same side menu as the Farmer hub (overview.html) to farmer pages that
// don't have their own: orders, sales history, messages, my profile, settings.
// Only shown to farmer accounts; buyers see these pages without it.
// =========================================
(function () {
    const ITEMS = [
        {
                "label": "Back to marketplace",
                "href": "index.html",
                "svg": "<svg viewBox=\"0 0 24 24\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"2\" stroke-linecap=\"round\" stroke-linejoin=\"round\"><path d=\"M3 9l1.5-5h15L21 9\"></path><path d=\"M3 9h18v2a3 3 0 0 1-6 0 3 3 0 0 1-6 0 3 3 0 0 1-6 0z\"></path><path d=\"M5 13v8h14v-8\"></path><path d=\"M10 21v-5h4v5\"></path></svg>"
        },
        {
                "label": "Overview",
                "href": "overview.html",
                "svg": "<svg viewBox=\"0 0 24 24\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"2\" stroke-linecap=\"round\" stroke-linejoin=\"round\"><rect x=\"3\" y=\"3\" width=\"7\" height=\"7\" rx=\"1\"></rect><rect x=\"14\" y=\"3\" width=\"7\" height=\"7\" rx=\"1\"></rect><rect x=\"3\" y=\"14\" width=\"7\" height=\"7\" rx=\"1\"></rect><rect x=\"14\" y=\"14\" width=\"7\" height=\"7\" rx=\"1\"></rect></svg>"
        },
        {
                "label": "My listings",
                "href": "my-listings.html",
                "svg": "<svg viewBox=\"0 0 24 24\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"2\" stroke-linecap=\"round\" stroke-linejoin=\"round\"><rect x=\"5\" y=\"4\" width=\"14\" height=\"17\" rx=\"2\"></rect><path d=\"M9 4V3h6v1\"></path><path d=\"M9 13l2 2 4-4\"></path></svg>"
        },
        {
                "label": "Orders",
                "href": "orders.html",
                "svg": "<svg viewBox=\"0 0 24 24\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"2\" stroke-linecap=\"round\" stroke-linejoin=\"round\"><path d=\"M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z\"></path><path d=\"M3.3 7L12 12l8.7-5\"></path><path d=\"M12 22V12\"></path></svg>"
        },
        {
                "label": "Sales history",
                "href": "sales-history.html",
                "svg": "<svg viewBox=\"0 0 24 24\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"2\" stroke-linecap=\"round\" stroke-linejoin=\"round\"><path d=\"M3 3v18h18\"></path><path d=\"M7 15l4-4 3 3 5-6\"></path></svg>"
        },
        {
                "label": "Payouts",
                "href": "payouts.html",
                "svg": "<svg viewBox=\"0 0 24 24\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"2\" stroke-linecap=\"round\" stroke-linejoin=\"round\"><rect x=\"3\" y=\"4\" width=\"18\" height=\"17\" rx=\"2\"></rect><path d=\"M3 9h18\"></path><path d=\"M9 13a3 3 0 0 0 6 0\"></path></svg>"
        },
        {
                "label": "Messages",
                "href": "messages.html",
                "svg": "<svg viewBox=\"0 0 24 24\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"2\" stroke-linecap=\"round\" stroke-linejoin=\"round\"><path d=\"M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z\"></path></svg>"
        },
        {
                "label": "My profile",
                "href": "farmer-profile.html",
                "svg": "<svg viewBox=\"0 0 24 24\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"2\" stroke-linecap=\"round\" stroke-linejoin=\"round\"><path d=\"M20 7H5a2 2 0 0 1 0-4h13v4\"></path><path d=\"M3 5v14a2 2 0 0 0 2 2h15V7\"></path><path d=\"M16 14h.01\"></path></svg>"
        },
        {
                "label": "Settings",
                "href": "settings.html",
                "svg": "<svg viewBox=\"0 0 24 24\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"2\" stroke-linecap=\"round\" stroke-linejoin=\"round\"><circle cx=\"12\" cy=\"12\" r=\"3\"></circle><path d=\"M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z\"></path></svg>"
        }
];
    const here = location.pathname.split('/').pop() || 'index.html';
    const escapeHtml = text => String(text == null ? '' : text).replace(/[&<>"']/g, ch => (
        { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));

    function build(farmer) {
        if (document.querySelector('.fh-wrap')) return;
        const header = document.querySelector('body > header');
        const footer = document.querySelector('body > footer');
        const wrap = document.createElement('div');
        wrap.className = 'fh-wrap';
        const links = ITEMS.map(item => {
            const active = item.href === here ? ' on' : '';
            const back = item.label === 'Back to marketplace' ? ' back-market' : '';
            return `<a href="${item.href}" class="${(active + back).trim()}">${item.svg}${item.label}</a>`;
        }).join('');
        wrap.innerHTML = `
            <aside class="fh-side" aria-label="Farmer hub">
                <div class="lbl">Farmer workspace</div>
                ${links}
                <div class="ver${farmer.verified ? '' : ' pending'}">
                    <span class="ic">${farmer.verified ? '✓' : '◯'}</span>
                    <b>${farmer.verified ? 'Verified farmer' : 'Verification pending'}</b>
                    ${escapeHtml(farmer.farmName || 'Your farm')}<br>${escapeHtml(farmer.farmParish ? `${farmer.farmParish}, Jamaica` : 'Jamaica')}
                </div>
            </aside>
            <div class="fh-main"></div>`;
        const main = wrap.querySelector('.fh-main');
        // Move everything between the header and the footer into the page area
        const nodes = Array.from(document.body.children).filter(el =>
            el !== header && el !== footer && el.tagName !== 'SCRIPT' && !el.classList.contains('header-panel') &&
            !el.classList.contains('must-change-bar') && !el.classList.contains('chat-widget'));
        nodes.forEach(el => main.appendChild(el));
        if (header) header.insertAdjacentElement('afterend', wrap);
        else document.body.prepend(wrap);
        document.body.classList.add('has-farmer-side');
    }

    function start() {
        fetch('/api/me')
            .then(res => (res.ok ? res.json() : null))
            .then(data => {
                const user = data && data.user;
                if (user && user.role === 'Farmer' && user.farmer) build(user.farmer);
            })
            .catch(() => { /* server not running: no sidebar */ });
    }
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
    else start();
})();
