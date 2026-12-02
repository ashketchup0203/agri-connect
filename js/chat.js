// =========================================
// CHAT WIDGET (product page and farm page)
// A buyer clicks "Message" and talks to that farmer. Messages are saved in the
// database (Conversation + Message tables), so the farmer sees them on the
// Messages page and can reply. While the widget is open it checks for new
// messages every 4 seconds.
//
// Use: AgriChat.open({ farmerId, productId, farmName, farmerName, initials })
// =========================================
const AgriChat = (() => {
    const SIGN_IN = 'Agri Connect - Sign In.html';
    const CHECK_EVERY_MS = 4000;
    let widget = null;
    let conversationId = null;
    let lastId = 0;
    let timer = null;

    const escapeHtml = text => String(text == null ? '' : text).replace(/[&<>"']/g, ch => (
        { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));

    function build() {
        if (widget) return widget;
        widget = document.createElement('div');
        widget.className = 'chat-widget';
        widget.setAttribute('role', 'dialog');
        widget.setAttribute('aria-label', 'Message the farmer');
        widget.innerHTML = `
            <div class="chat-header">
                <div class="chat-user-info">
                    <div class="avatar-small chat-avatar" style="background:var(--card-bg); color:var(--ink-black); font-weight:bold;"></div>
                    <div>
                        <h4 class="chat-title" style="margin:0; font-size:0.95rem;"></h4>
                        <p class="chat-subtitle" style="margin:0; font-size:0.75rem; color:#ddd;"></p>
                    </div>
                </div>
                <button type="button" class="close-chat-btn" aria-label="Close chat">&times;</button>
            </div>
            <div class="chat-messages" aria-live="polite"></div>
            <form class="chat-input-area">
                <input type="text" maxlength="2000" placeholder="Type a message..." aria-label="Message">
                <button type="submit" aria-label="Send">
                    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="22" y1="2" x2="11" y2="13"></line><polygon points="22 2 15 22 11 13 2 9 22 2"></polygon></svg>
                </button>
            </form>`;
        document.body.appendChild(widget);
        widget.querySelector('.close-chat-btn').addEventListener('click', close);
        widget.querySelector('form').addEventListener('submit', send);
        document.addEventListener('keydown', e => { if (e.key === 'Escape' && widget.classList.contains('open')) close(); });
        return widget;
    }

    const box = () => widget.querySelector('.chat-messages');
    function notice(text) {
        box().innerHTML = `<p class="chat-notice">${text}</p>`;
    }

    function addMessages(messages) {
        if (!messages.length) return;
        const list = box();
        if (list.querySelector('.chat-notice')) list.innerHTML = '';
        for (const m of messages) {
            const el = document.createElement('div');
            el.className = `message ${m.mine ? 'sent' : 'received'}${m.removed ? ' removed' : ''}`;
            el.dataset.id = m.id;
            const report = m.mine || m.removed || typeof AgriReport === 'undefined' ? ''
                : m.reported ? '<span class="reported-tag">Reported</span>'
                    : `<button type="button" class="report-link" data-report="${m.id}">Report</button>`;
            el.innerHTML = `<p>${escapeHtml(m.body)}</p><span class="message-time">${escapeHtml(m.when)}${report}</span>`;
            const btn = el.querySelector('[data-report]');
            if (btn) btn.addEventListener('click', () => AgriReport.open(m.id, () => { btn.outerHTML = '<span class="reported-tag">Reported</span>'; }));
            list.appendChild(el);
            lastId = Math.max(lastId, m.id);
        }
        list.scrollTop = list.scrollHeight;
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
        if (!conversationId) return;
        try {
            const res = await fetch(`/api/conversations/${conversationId}/messages?after=${lastId}`);
            if (!res.ok) return;
            const data = await res.json();
            addMessages(data.messages);
            hideRemoved(box(), data);
        } catch (err) { /* offline for a moment: try again next time */ }
    }

    async function open(farm) {
        build();
        widget.querySelector('.chat-avatar').textContent = farm.initials || '';
        widget.querySelector('.chat-title').textContent = farm.farmName || 'Farmer';
        widget.querySelector('.chat-subtitle').textContent = farm.farmerName ? `${farm.farmerName} · replies here and on Messages` : '';
        widget.classList.add('open');
        conversationId = null;
        lastId = 0;
        notice('Connecting…');
        widget.querySelector('input').disabled = true;

        try {
            const res = await fetch('/api/conversations', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ farmerId: farm.farmerId, productId: farm.productId || null })
            });
            const data = await res.json().catch(() => ({}));
            if (res.status === 401) {
                const here = location.pathname.split('/').pop() + location.search;
                notice(`<a href="${SIGN_IN}?next=${encodeURIComponent(here)}">Sign in</a> with a buyer account to message this farmer.`);
                return;
            }
            if (!res.ok) { notice(escapeHtml(data.error || 'Could not open the chat.')); return; }
            conversationId = data.conversationId;
            const first = await fetch(`/api/conversations/${conversationId}/messages`);
            const history = first.ok ? (await first.json()).messages : [];
            box().innerHTML = '';
            if (!history.length) notice(`Ask ${escapeHtml(farm.farmName || 'the farmer')} about their produce, pickup or delivery. They'll reply here.`);
            addMessages(history);
            widget.querySelector('input').disabled = false;
            widget.querySelector('input').focus();
            clearInterval(timer);
            timer = setInterval(check, CHECK_EVERY_MS);
        } catch (err) {
            notice('Could not reach the server. Make sure it is running, then try again.');
        }
    }

    async function send(e) {
        e.preventDefault();
        const input = widget.querySelector('input');
        const text = input.value.trim();
        if (!text || !conversationId) return;
        input.value = '';
        try {
            const res = await fetch(`/api/conversations/${conversationId}/messages`, {
                method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ body: text })
            });
            const out = await res.json().catch(() => ({}));
            if (!res.ok) throw new Error(out.error || 'Not sent');
            await check();
            if (out.flagged) {
                const warn = document.createElement('p');
                warn.className = 'chat-warning';
                warn.textContent = 'Please keep messages respectful. Messages with rude language are checked by the Agri Connect team.';
                box().appendChild(warn);
            }
        } catch (err) {
            input.value = text;
            const warn = document.createElement('p');
            warn.className = 'chat-notice';
            warn.textContent = `Message not sent: ${err.message}`;
            box().appendChild(warn);
        }
    }

    function close() {
        if (widget) widget.classList.remove('open');
        clearInterval(timer);
        timer = null;
    }

    return { open, close };
})();
