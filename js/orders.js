// =========================================
// MY ORDERS (orders.html)
// Buyers: their orders, "Report a problem", and the case history with replies.
// Farmers: orders that include their products, Confirm, and replies to cases.
// =========================================
document.addEventListener('DOMContentLoaded', () => {
    const SIGN_IN = 'Agri Connect - Sign In.html';
    const list = document.getElementById('orders-list');
    const errorBox = document.getElementById('orders-error');
    let data = null;
    let filter = 'all';
    const openForms = new Set();   // orders whose "Report a problem" form is open

    const escapeHtml = text => String(text == null ? '' : text).replace(/[&<>"']/g, ch => (
        { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
    const money = n => `J$${Number(n || 0).toLocaleString('en-JM', { maximumFractionDigits: 2 })}`;

    function showError(text) {
        errorBox.textContent = text;
        errorBox.hidden = !text;
    }

    async function send(url, body) {
        const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) });
        const out = await res.json().catch(() => ({}));
        if (!res.ok) {
            const err = new Error(out.error || 'Something went wrong. Please try again.');
            err.fields = out.fields || [];
            throw err;
        }
        return out;
    }

    const STATUS = {
        Pending: ['waiting', 'Waiting for the farmer'],
        Confirmed: ['', 'Confirmed'],
        Shipped: ['', 'On its way'],
        Delivered: ['', 'Delivered'],
        Cancelled: ['cancelled', 'Cancelled'],
        'Awaiting payment': ['cancelled', 'Not paid yet']
    };
    function statusLabel(o) {
        if (o.status === 'Confirmed' && o.method === 'Pickup') return ['', 'Ready for pickup'];
        if (o.status === 'Shipped' && o.method === 'Pickup') return ['', 'Ready for pickup'];
        if (o.status === 'Delivered' && o.method === 'Pickup') return ['', 'Collected'];
        return STATUS[o.status] || ['', o.status];
    }

    function caseHtml(o) {
        const d = o.dispute;
        const isBuyer = data.role === 'Customer';
        if (!d) {
            if (!isBuyer || o.status === 'Cancelled') return '';
            if (!openForms.has(o.id)) return '';
            return `
                <form class="problem-box" data-report="${o.id}" novalidate>
                    <h3>Report a problem with ${escapeHtml(o.number)}</h3>
                    <p>Our team will look at what happened, hear from the farmer, and decide a fair outcome (for example a refund or replacement).</p>
                    <label for="reason-${o.id}">What went wrong?</label>
                    <select id="reason-${o.id}" name="reason">
                        <option value="">Choose one</option>
                        ${data.reasons.map(r => `<option>${escapeHtml(r)}</option>`).join('')}
                    </select>
                    <label for="desc-${o.id}">Tell us what happened</label>
                    <textarea id="desc-${o.id}" name="description" maxlength="1000" placeholder="What did you receive, and what did you expect?"></textarea>
                    <p class="form-message" hidden></p>
                    <div class="order-actions">
                        <button type="submit" class="order-btn primary">Send report</button>
                        <button type="button" class="order-btn" data-cancel-report="${o.id}">Cancel</button>
                    </div>
                </form>`;
        }

        const resolved = d.status === 'Resolved';
        const lastAdminAsk = [...d.events].reverse().find(e => e.actor === 'Admin' && e.note.startsWith('Asked'));
        const askedMe = d.status === 'Awaiting response' && lastAdminAsk &&
            (lastAdminAsk.note.includes(isBuyer ? 'the buyer' : 'the farmer'));
        const outcome = resolved
            ? `<p><strong>Decision: ${escapeHtml(d.outcome)}${d.refundAmount ? ` · ${money(d.refundAmount)}` : ''}.</strong> ${escapeHtml(d.resolutionNote)}</p>`
            : '';
        return `
            <div class="problem-box">
                <h3>${isBuyer ? 'Your report' : 'Problem reported by the buyer'} · ${escapeHtml(d.number)}
                    <span class="case-status${resolved ? ' resolved' : ''}">${resolved ? 'Resolved' : d.status === 'Awaiting response' ? 'Waiting for a reply' : 'Being reviewed'}</span></h3>
                ${outcome}
                ${askedMe ? `<div class="case-ask">Our team needs more information from you. Reply below.</div>` : ''}
                <ul class="case-history">
                    ${d.events.map(e => `<li><strong>${escapeHtml(e.actor === 'Admin' ? 'Agri Connect team' : e.name)}</strong><span class="when">${escapeHtml(e.when)}</span><br>${escapeHtml(e.note)}</li>`).join('')}
                </ul>
                ${resolved ? `<p>Not happy with the decision? Email <a href="mailto:${escapeHtml(data.supportEmail)}">${escapeHtml(data.supportEmail)}</a>.</p>` : `
                <form data-reply="${d.id}" novalidate>
                    <label for="reply-${d.id}">Add a reply or more details</label>
                    <textarea id="reply-${d.id}" name="note" maxlength="1000"></textarea>
                    <p class="form-message" hidden></p>
                    <div class="order-actions"><button type="submit" class="order-btn primary">Send reply</button></div>
                </form>`}
            </div>`;
    }

    function orderHtml(o) {
        const feeRate = data.platformFeeRate || 0.1;   // Agri Connect's cut on card orders
        const [cls, label] = statusLabel(o);
        const isBuyer = data.role === 'Customer';
        const lines = o.items.map(i => `
            <div class="order-line"><span><a href="product.html?id=${i.productId}">${escapeHtml(i.name)}</a> · ${i.quantity} ${escapeHtml(i.unit)} × ${money(i.price)}</span><span>${money(i.quantity * i.price)}</span></div>`).join('');
        const fee = isBuyer && o.deliveryFee ? `<div class="order-line"><span>Delivery</span><span>${money(o.deliveryFee)}</span></div>` : '';
        const where = o.method === 'Pickup'
            ? `Farm pickup${isBuyer ? '' : ` · ${escapeHtml(o.recipient)} · ${escapeHtml(o.phone)}`}`
            : `Home delivery to ${escapeHtml(o.address || 'the address given')}${isBuyer ? '' : ` · ${escapeHtml(o.recipient)} · ${escapeHtml(o.phone)}`}`;

        const actions = [];
        const unpaid = o.status === 'Awaiting payment';
        if (isBuyer && unpaid) {
            actions.push(`<button type="button" class="order-btn primary" data-pay="${o.id}">Pay now</button>`);
            actions.push(`<button type="button" class="order-btn" data-cancel-pay="${o.id}">Cancel order</button>`);
        }
        if (isBuyer && !unpaid && !o.dispute && o.status !== 'Cancelled' && !openForms.has(o.id)) {
            actions.push(`<button type="button" class="order-btn" data-open-report="${o.id}">Report a problem</button>`);
        }
        if (!isBuyer && o.status === 'Pending') {
            actions.push(`<button type="button" class="order-btn primary" data-confirm="${o.id}">Confirm order</button>`);
        }
        // Farmer: the next step after confirming
        const pickup = o.method === 'Pickup';
        if (!isBuyer && o.status === 'Confirmed' && !pickup) {
            actions.push(`<button type="button" class="order-btn primary" data-step="${o.id}" data-to="Shipped">Mark as out for delivery</button>`);
        }
        if (!isBuyer && ((o.status === 'Confirmed' && pickup) || o.status === 'Shipped') && o.farms.length === 1) {
            actions.push(`<button type="button" class="order-btn primary" data-step="${o.id}" data-to="Delivered">${pickup ? 'Mark as collected' : 'Mark as delivered'}</button>`);
        }
        // Buyer: confirm the order arrived
        if (isBuyer && (o.status === 'Shipped' || (o.status === 'Confirmed' && pickup))) {
            actions.push(`<button type="button" class="order-btn primary" data-received="${o.id}">${pickup ? 'I collected my order' : 'I received my order'}</button>`);
        }

        return `
            <article class="order-card" id="order-${o.id}">
                <div class="order-card-head">
                    <div>
                        <h2>Order ${escapeHtml(o.number)}</h2>
                        <p class="order-meta">${escapeHtml(o.date)} · ${isBuyer ? escapeHtml(o.farms.join(', ')) : `Buyer: ${escapeHtml(o.buyer)}`}</p>
                    </div>
                    <span class="order-status ${cls}">${escapeHtml(label)}</span>
                </div>
                <div class="order-lines">
                    ${lines}${fee}
                    <div class="order-line total"><span>${isBuyer ? 'Total' : 'Your total'}</span><span>${money(o.total)}</span></div>
                    ${!isBuyer && o.paymentMethod === 'Card' && o.status !== 'Cancelled' ? `
                    <div class="order-line fee"><span>Agri Connect fee (${Math.round(feeRate * 100)}%, card orders)</span><span>−${money(o.total * feeRate)}</span></div>
                    <div class="order-line"><span>You receive</span><span>${money(o.total * (1 - feeRate))}</span></div>` : ''}
                </div>
                <p class="order-delivery">${where}${o.payment ? ` · ${escapeHtml(o.payment)}` : ''}</p>
                ${isBuyer && unpaid ? '<p class="order-unpaid">This order isn\'t paid yet, so the farmer can\'t see it. Pay within 30 minutes of ordering, or it is cancelled automatically and nothing is charged.</p>' : ''}
                ${actions.length ? `<div class="order-actions">${actions.join('')}</div>` : ''}
                ${caseHtml(o)}
            </article>`;
    }

    function render() {
        const shown = data.orders.filter(o =>
            filter === 'all' ||
            (filter === 'active' && ['Pending', 'Confirmed', 'Shipped'].includes(o.status)) ||
            (filter === 'problems' && o.dispute) ||
            o.status === filter);
        if (!data.orders.length) {
            list.innerHTML = data.role === 'Customer'
                ? '<p class="orders-empty">You haven\'t placed any orders yet. <a href="index.html">Browse the marketplace</a>.</p>'
                : '<p class="orders-empty">No orders for your products yet.</p>';
            return;
        }
        list.innerHTML = shown.length ? shown.map(orderHtml).join('') : '<p class="orders-empty">No orders here.</p>';
    }

    async function load() {
        try {
            const res = await fetch('/api/my/orders');
            if (res.status === 401) { window.location.href = `${SIGN_IN}?next=orders.html`; return; }
            const body = await res.json().catch(() => ({}));
            if (res.status === 403 && body.redirect) { window.location.href = body.redirect; return; }
            if (!res.ok) throw new Error(body.error || 'Could not load your orders.');
            data = body;
            if (data.role === 'Farmer') {
                document.getElementById('orders-kicker').textContent = 'FARMER HUB / ORDERS';
                document.getElementById('orders-title').textContent = 'Orders for your farm';
                document.getElementById('orders-subtitle').textContent = 'Confirm new orders, and reply if a buyer reports a problem.';
                document.querySelector('[data-filter="problems"]').textContent = 'Reported problems';
                document.getElementById('history-link').href = 'sales-history.html';
                document.getElementById('history-link').innerHTML = 'Sales history &rarr;';
            }
            showError('');
            render();
            // Opened from a notification or link like orders.html#order-12
            if (location.hash) {
                const target = document.querySelector(location.hash);
                if (target) target.scrollIntoView({ block: 'start' });
            }
        } catch (err) {
            showError(err instanceof TypeError ? 'Could not reach the server. Make sure it is running, then refresh the page.' : err.message);
            list.innerHTML = '';
        }
    }

    document.querySelectorAll('.orders-filter').forEach(btn => btn.addEventListener('click', () => {
        document.querySelectorAll('.orders-filter').forEach(b => b.classList.toggle('active', b === btn));
        filter = btn.dataset.filter;
        render();
    }));

    list.addEventListener('click', async e => {
        const open = e.target.closest('[data-open-report]');
        const cancel = e.target.closest('[data-cancel-report]');
        const confirmBtn = e.target.closest('[data-confirm]');
        const stepBtn = e.target.closest('[data-step]');
        const receivedBtn = e.target.closest('[data-received]');
        if (stepBtn) {
            stepBtn.disabled = true;
            try {
                await send(`/api/farmer/orders/${stepBtn.dataset.step}/status`, { status: stepBtn.dataset.to });
                document.dispatchEvent(new CustomEvent('notifications:refresh'));
                await load();
            } catch (err) {
                showError(err.message);
                stepBtn.disabled = false;
            }
        }
        if (receivedBtn && confirm('Has your whole order arrived? This tells the farmer it\'s complete.')) {
            receivedBtn.disabled = true;
            try {
                await send(`/api/orders/${receivedBtn.dataset.received}/received`);
                await load();
            } catch (err) {
                showError(err.message);
                receivedBtn.disabled = false;
            }
        }
        const payBtn = e.target.closest('[data-pay]');
        const cancelPay = e.target.closest('[data-cancel-pay]');
        if (payBtn) {
            payBtn.disabled = true;
            try {
                const out = await send(`/api/orders/${payBtn.dataset.pay}/pay`);
                if (out.checkoutUrl) { window.location.href = out.checkoutUrl; return; }
                await load();
            } catch (err) {
                showError(err.message);
                await load();
            }
        }
        if (cancelPay && confirm('Cancel this order? Nothing has been charged, and the items go back on the marketplace.')) {
            cancelPay.disabled = true;
            try {
                await send(`/api/orders/${cancelPay.dataset.cancelPay}/cancel-payment`);
                await load();
            } catch (err) {
                showError(err.message);
                cancelPay.disabled = false;
            }
        }
        if (open) { openForms.add(Number(open.dataset.openReport)); render(); document.getElementById(`reason-${open.dataset.openReport}`).focus(); }
        if (cancel) { openForms.delete(Number(cancel.dataset.cancelReport)); render(); }
        if (confirmBtn) {
            confirmBtn.disabled = true;
            try {
                await send(`/api/farmer/orders/${confirmBtn.dataset.confirm}/confirm`);
                await load();
            } catch (err) {
                showError(err.message);
                confirmBtn.disabled = false;
            }
        }
    });

    list.addEventListener('submit', async e => {
        const form = e.target;
        e.preventDefault();
        const msg = form.querySelector('.form-message');
        const button = form.querySelector('button[type="submit"]');
        form.querySelectorAll('.invalid').forEach(el => el.classList.remove('invalid'));
        msg.hidden = true;
        button.disabled = true;
        try {
            if (form.dataset.report) {
                const orderId = Number(form.dataset.report);
                await send(`/api/orders/${orderId}/dispute`, {
                    reason: form.elements.reason.value,
                    description: form.elements.description.value
                });
                openForms.delete(orderId);
            } else {
                await send(`/api/disputes/${form.dataset.reply}/reply`, { note: form.elements.note.value });
            }
            await load();
        } catch (err) {
            msg.textContent = err.message;
            msg.hidden = false;
            (err.fields || []).forEach(name => { if (form.elements[name]) form.elements[name].classList.add('invalid'); });
            button.disabled = false;
        }
    });

    load();
});
