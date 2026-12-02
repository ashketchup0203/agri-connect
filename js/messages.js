// =========================================
// MESSAGES (messages.html)
// Buyers and farmers see all their chats and reply. New messages show up
// every few seconds while the page is open. ?c=<id> opens one chat.
// =========================================
document.addEventListener('DOMContentLoaded', () => {
    const SIGN_IN = 'Agri Connect - Sign In.html';
    const CHECK_EVERY_MS = 4000;
    const $ = id => document.getElementById(id);
    const escapeHtml = text => String(text == null ? '' : text).replace(/[&<>"']/g, ch => (
        { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));

    let conversations = [];
    let side = null;
    let current = Number(new URLSearchParams(location.search).get('c')) || null;
    let lastId = 0;

    function showError(text) {
        $('messages-error').textContent = text;
        $('messages-error').hidden = !text;
    }

    function renderList() {
        $('conversation-list').innerHTML = conversations.map(c => `
            <button type="button" class="conversation${c.id === current ? ' active' : ''}" data-id="${c.id}">
                <span class="conversation-avatar">${escapeHtml(c.initials)}</span>
                <span class="conversation-text">
                    <strong>${escapeHtml(c.with)}</strong>${c.unread ? `<span class="unread">${c.unread}</span>` : ''}
                    <small>${escapeHtml(c.last || 'No messages yet')}</small>
                    <small class="conversation-when">${escapeHtml(c.when)}${c.product ? ` · ${escapeHtml(c.product)}` : ''}</small>
                </span>
            </button>`).join('');
    }

    function addMessages(messages) {
        const box = $('thread-messages');
        if (box.querySelector('.chat-notice')) box.innerHTML = '';
        for (const m of messages) {
            const el = document.createElement('div');
            el.className = `message ${m.mine ? 'sent' : 'received'}${m.removed ? ' removed' : ''}`;
            el.dataset.id = m.id;
            const report = m.mine || m.removed ? ''
                : m.reported ? '<span class="reported-tag">Reported</span>'
                    : `<button type="button" class="report-link" data-report="${m.id}">Report</button>`;
            el.innerHTML = `<p>${escapeHtml(m.body)}</p><span class="message-time">${escapeHtml(m.when)}${m.mine && m.seen ? ' · Seen' : ''}${report}</span>`;
            box.appendChild(el);
            lastId = Math.max(lastId, m.id);
        }
        if (messages.length) box.scrollTop = box.scrollHeight;
    }

    async function openConversation(id) {
        const c = conversations.find(x => x.id === id);
        if (!c) return;
        current = id;
        lastId = 0;
        history.replaceState(null, '', `messages.html?c=${id}`);
        renderList();
        $('thread-header').innerHTML = `<strong>${escapeHtml(c.with)}</strong> <span>${escapeHtml(c.withDetail)}</span>` +
            (c.productId ? ` <a href="product.html?id=${c.productId}">${escapeHtml(c.product)}</a>` : '') +
            (side === 'Buyer' ? ` <a href="farmer-profile-view.html?id=${c.farmerId}">View farm</a>` : '');
        $('thread-messages').innerHTML = '';
        $('thread-form').hidden = false;
        await check();
        if (!lastId) $('thread-messages').innerHTML = '<p class="chat-notice">No messages yet. Say hello!</p>';
        $('thread-input').focus();
        c.unread = 0;
        renderList();
    }


    // Hide messages an admin removed while this chat was open
    function hideRemoved(container, data) {
        (data.removedIds || []).forEach(id => {
            const el = container.querySelector(`.message[data-id="${id}"]`);
            if (!el || el.classList.contains('removed')) return;
            el.classList.add('removed');
            el.querySelector('p').textContent = data.removedText || 'This message was removed.';
            const report = el.querySelector('.report-link, .reported-tag');
            if (report) report.remove();
        });
    }

    async function check() {
        if (!current) return;
        try {
            const res = await fetch(`/api/conversations/${current}/messages?after=${lastId}`);
            if (!res.ok) return;
            const data = await res.json();
            addMessages(data.messages);
            hideRemoved($('thread-messages'), data);
        } catch (err) { /* try again next time */ }
    }

    async function loadList() {
        const res = await fetch('/api/conversations');
        if (res.status === 401) { location.href = `${SIGN_IN}?next=messages.html`; return false; }
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || 'Could not load your messages.');
        side = data.side;
        conversations = data.conversations;
        return true;
    }

    async function start() {
        try {
            if (!(await loadList())) return;
            if (!side) {
                $('messages-empty').innerHTML = 'Admins don\'t have buyer–farmer chats. <a href="admin-pages/admin.html">Go to the admin dashboard</a>.';
                $('messages-empty').hidden = false;
                return;
            }
            $('messages-subtitle').textContent = side === 'Farmer'
                ? 'Questions from buyers about your produce. Replies are saved and the buyer sees them straight away.'
                : 'Your chats with farmers. Start one with the Message button on any product or farm page.';
            if (!conversations.length) {
                $('messages-empty').innerHTML = side === 'Farmer'
                    ? 'No messages yet. Buyers can message you from your products and your farm page.'
                    : 'No messages yet. Open a product and click <strong>Message</strong> to ask the farmer something. <a href="index.html">Browse the marketplace</a>.';
                $('messages-empty').hidden = false;
                return;
            }
            $('messages-layout').hidden = false;
            renderList();
            await openConversation(conversations.some(c => c.id === current) ? current : conversations[0].id);

            // Keep checking: new messages in the open chat, and new chats / unread counts in the list
            setInterval(async () => {
                await check();
                try {
                    await loadList();
                    const open = conversations.find(c => c.id === current);
                    if (open) open.unread = 0;
                    renderList();
                } catch (err) { /* try again next time */ }
            }, CHECK_EVERY_MS);
        } catch (err) {
            showError(err instanceof TypeError ? 'Could not reach the server. Make sure it is running, then refresh the page.' : err.message);
        }
    }

    // Report a message you received
    $('thread-messages').addEventListener('click', e => {
        const btn = e.target.closest('[data-report]');
        if (!btn || typeof AgriReport === 'undefined') return;
        AgriReport.open(Number(btn.dataset.report), () => { btn.outerHTML = '<span class="reported-tag">Reported</span>'; });
    });

    $('conversation-list').addEventListener('click', e => {
        const btn = e.target.closest('[data-id]');
        if (btn) openConversation(Number(btn.dataset.id));
    });

    $('thread-form').addEventListener('submit', async e => {
        e.preventDefault();
        const text = $('thread-input').value.trim();
        if (!text || !current) return;
        $('thread-input').value = '';
        try {
            const res = await fetch(`/api/conversations/${current}/messages`, {
                method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ body: text })
            });
            const out = await res.json().catch(() => ({}));
            if (!res.ok) throw new Error(out.error || 'Message not sent.');
            await check();
            showError(out.flagged ? 'Please keep messages respectful. Messages with rude language are checked by the Agri Connect team.' : '');
        } catch (err) {
            $('thread-input').value = text;
            showError(err instanceof TypeError ? 'Message not sent: could not reach the server.' : err.message);
        }
    });

    start();
});
