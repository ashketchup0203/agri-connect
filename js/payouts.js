// =========================================
// FARMER PAYOUTS (payouts.html)
// Shows the farmer's earnings from /api/farmer/payouts:
// available and pending money, payout history and the Stripe payout account.
// Farmers connect their own Stripe account (Stripe Connect) and ask
// for a payout; an admin sends it through Stripe from the admin Orders page.
// =========================================
const SIGN_IN_PAGE = 'Agri Connect - Sign In.html';

document.addEventListener('DOMContentLoaded', () => {
    const $ = id => document.getElementById(id);
    const money = amount => `J$${Number(amount).toLocaleString('en-JM', { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`;
    const escapeHtml = text => String(text == null ? '' : text).replace(/[&<>"']/g, ch => (
        { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
    const plural = (n, word, many = `${word}s`) => `${n} ${n === 1 ? word : many}`;

    let data = null;
    let tab = 'available';

    // ---- Header: sign out (farmers don't have a cart) ----

    $('sign-out').addEventListener('click', event => {
        event.preventDefault();
        fetch('/api/auth/logout', { method: 'POST' })
            .finally(() => { window.location.href = 'index.html'; });
    });

    function showError(message) {
        $('page-error').textContent = message;
        $('page-error').hidden = false;
    }

    function showMessage(text, isError) {
        const box = $('page-msg');
        box.textContent = text;
        box.className = `msg ${isError ? 'err' : 'ok'}`;
        box.hidden = false;
    }

    async function send(url, body) {
        const res = await fetch(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body || {})
        });
        if (res.status === 401) {
            window.location.href = `${SIGN_IN_PAGE}?next=payouts.html`;
            throw new Error('Please sign in again.');
        }
        const out = await res.json().catch(() => ({}));
        if (!res.ok) {
            const err = new Error(out.error || 'Something went wrong. Please try again.');
            err.fields = out.fields || [];
            throw err;
        }
        return out;
    }

    // ---- Load the page ----
    async function load() {
        try {
            const res = await fetch('/api/farmer/payouts');
            if (res.status === 401) {
                window.location.href = `${SIGN_IN_PAGE}?next=payouts.html`;
                return;
            }
            if (res.status === 403) {
                window.location.href = 'index.html';   // only farmers have payouts
                return;
            }
            const body = await res.json().catch(() => ({}));
            if (!res.ok) throw new Error(body.error || 'Something went wrong on our side. Please refresh the page.');
            data = body;
            $('page-error').hidden = true;
            showFarm(data.farm);
            showStats(data);
            showHistory(data.payouts);
            showAccount(data.stripe);
            showEarnings();
        } catch (err) {
            showError(err instanceof TypeError
                ? 'Could not reach the server. Make sure it is running, then refresh the page.'
                : err.message);
        }
    }

    // ---- Sidebar verified box ----
    function showFarm(farm) {
        $('ver-farm').textContent = farm.name || 'Your farm';
        $('ver-parish').textContent = farm.parish ? `${farm.parish}, Jamaica` : 'Jamaica';
        $('ver-title').textContent = farm.verified ? 'Verified farmer' : 'Verification pending';
        $('ver-icon').textContent = farm.verified ? '✓' : '◯';
        $('ver-box').classList.toggle('pending', !farm.verified);
    }

    // ---- Stat cards, alert and request button ----
    function showStats({ stats, stripe: account, openRequest }) {
        $('stat-available').textContent = money(stats.available);
        $('stat-available-sub').textContent = stats.availableOrders
            ? `From ${plural(stats.availableOrders, 'delivered order')}` : 'Nothing ready yet';
        $('stat-pending').textContent = money(stats.pending);
        $('stat-pending-sub').textContent = stats.pendingOrders
            ? `${plural(stats.pendingOrders, 'order')} not delivered yet` : 'No orders on the way';
        $('stat-paid').textContent = money(stats.paidThisMonth);
        $('stat-paid-sub').textContent = stats.paidThisMonthCount
            ? `${plural(stats.paidThisMonthCount, 'payout')} in ${stats.month}` : `No payouts in ${stats.month}`;
        $('stat-next').textContent = account.ready ? 'Stripe ✓' : account.connected ? 'Not finished' : 'Not set up';
        $('stat-next-sub').textContent = account.ready ? 'Payouts go to the bank on your Stripe account'
            : account.connected ? 'Finish Stripe\'s set-up to get paid' : 'Connect with Stripe to get paid';

        const ready = !!account.ready;
        const btn = $('request-btn');
        btn.disabled = !ready || openRequest || stats.available <= 0;
        btn.title = !ready ? 'Connect your Stripe account first'
            : openRequest ? 'You already have a payout request waiting'
            : stats.available <= 0 ? 'Nothing is available to pay out yet' : '';

        let alertText = '';
        let link = '';
        if (!account.available) {
            alertText = 'Payouts aren\'t available right now. Please try again later.';
        } else if (!ready) {
            alertText = account.connected
                ? 'Finish setting up your Stripe account so we can send your payouts.'
                : 'Connect a Stripe account to receive your payouts. You add your bank details on Stripe\'s secure page.';
            link = account.connected ? 'Finish Stripe set-up →' : 'Connect with Stripe →';
        } else if (openRequest) {
            alertText = 'Your payout request is with the Agri Connect team. You\'ll see it marked as paid here once the money is sent.';
        } else if (stats.available > 0) {
            alertText = `${money(stats.available)} is ready to be paid out to your Stripe account.`;
        }
        $('alert').hidden = !alertText;
        $('alert-text').textContent = alertText;
        $('alert-link').hidden = !link;
        $('alert-link').textContent = link;
    }

    // ---- Payout history (click a row to see its orders) ----
    function showHistory(payouts) {
        $('history').innerHTML = payouts.length ? payouts.map(p => `
            <tr data-payout="${p.id}" style="cursor:pointer" title="Show the orders in this payout">
                <td><b>${escapeHtml(p.reference)}</b></td>
                <td>${escapeHtml(p.requested)}${p.paid ? `<br><span style="color:var(--mut)">Paid ${escapeHtml(p.paid)}</span>` : ''}</td>
                <td>${p.orders} <span class="act">▾</span></td>
                <td><b>${money(p.amount)}</b></td>
                <td><span class="pill ${escapeHtml(p.status)}" style="margin-left:0">${escapeHtml(p.status)}</span></td>
            </tr>
            <tr class="items-row" data-items="${p.id}" hidden>
                <td colspan="5"><ul>${p.items.map(i => `<li>${escapeHtml(i.number)} · ${escapeHtml(i.buyer)} — <b>${money(i.amount)}</b></li>`).join('')
                    || '<li>These orders were put back into your balance.</li>'}</ul></td>
            </tr>`).join('')
            : '<tr><td colspan="5" class="empty">No payouts yet. Once an order is delivered, its money shows as available and you can request a payout.</td></tr>';
    }
    $('history').addEventListener('click', event => {
        const row = event.target.closest('[data-payout]');
        if (!row) return;
        const items = document.querySelector(`[data-items="${row.dataset.payout}"]`);
        if (items) items.hidden = !items.hidden;
    });

    // ---- Payout account (Stripe) ----
    function showAccount(account) {
        const view = $('method-view');
        $('method-error').hidden = !account.error;
        $('method-error').textContent = account.error || '';
        $('stripe-connect').hidden = !account.available || account.ready;
        $('stripe-connect').textContent = account.connected ? 'Finish Stripe set-up' : 'Connect with Stripe';
        $('stripe-dashboard').hidden = !account.connected || !account.detailsSubmitted;
        if (!account.available) {
            view.innerHTML = 'Payouts aren\'t available right now. Please try again later.';
        } else if (account.ready) {
            view.innerHTML = `<b>✓ Connected to Stripe</b><br>${account.email ? `${escapeHtml(account.email)} · ` : ''}account ${escapeHtml(account.account)}<br>
                ${account.payoutsEnabled ? 'Stripe sends your money to the bank account you added.' : 'Add a bank account in your Stripe dashboard to receive the money.'}`;
        } else if (account.connected) {
            view.innerHTML = '<b>Almost there</b><br>Your Stripe account isn\'t finished yet. Click below to complete Stripe\'s set-up.';
        } else {
            view.innerHTML = 'Get paid with <b>Stripe</b>. You\'ll create a free Stripe account and add the bank account you want to be paid into. It takes about 5 minutes.';
        }
    }

    async function openStripe(url, button) {
        button.disabled = true;
        $('method-error').hidden = true;
        try {
            const out = await send(url);
            window.location.href = out.url;
        } catch (err) {
            $('method-error').textContent = err.message;
            $('method-error').hidden = false;
            button.disabled = false;
        }
    }
    $('stripe-connect').addEventListener('click', () => openStripe('/api/farmer/stripe/connect', $('stripe-connect')));
    $('stripe-dashboard').addEventListener('click', () => openStripe('/api/farmer/stripe/dashboard', $('stripe-dashboard')));

    // Back from Stripe's set-up page
    const back = new URLSearchParams(location.search).get('stripe');
    if (back) {
        history.replaceState(null, '', 'payouts.html');
        if (back === 'done') showMessage('Welcome back from Stripe. Your payout account is shown below.');
        if (back === 'retry') showMessage('That Stripe link expired. Click "Finish Stripe set-up" to continue.', true);
    }

    // ---- Request a payout ----
    $('request-btn').addEventListener('click', async () => {
        if (!data) return;
        const { stats } = data;
        if (!confirm(`Request a payout of ${money(stats.available)} to your Stripe account?`)) return;
        $('request-btn').disabled = true;
        try {
            const out = await send('/api/farmer/payouts/request');
            showMessage(`Payout ${out.reference || ''} requested. The Agri Connect team will send it to your Stripe account.`);
            load();
        } catch (err) {
            showMessage(err.message, true);
            $('request-btn').disabled = false;
        }
    });

    // ---- Earnings by order ----
    document.querySelectorAll('[data-tab]').forEach(btn => btn.addEventListener('click', () => {
        document.querySelectorAll('[data-tab]').forEach(b => b.classList.toggle('on', b === btn));
        tab = btn.dataset.tab;
        showEarnings();
    }));

    function showEarnings() {
        if (!data) return;
        const list = data[tab];
        $('earnings').innerHTML = list.length ? list.map(o => `
            <tr>
                <td><b>${escapeHtml(o.number)}</b><br>${escapeHtml(o.buyer)}</td>
                <td>${escapeHtml(o.date)}</td>
                <td><span class="pill ${escapeHtml(o.state)}" style="margin-left:0">${escapeHtml(o.state === 'Available' ? 'Ready to pay out' : o.reason)}</span></td>
                <td><b>${money(o.amount)}</b><br><span style="color:var(--mut)">${money(o.sold)} sold − ${money(o.fee)} fee (${Math.round((data.platformFeeRate || 0.1) * 100)}%)${o.refunded ? ` · after ${money(o.refunded)} refund` : ''}</span></td>
            </tr>`).join('')
            : `<tr><td colspan="4" class="empty">${tab === 'available'
                ? 'No delivered orders waiting to be paid out.'
                : 'No orders on the way right now.'}</td></tr>`;
    }

    load();
});
