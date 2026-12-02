// =========================================
// SALES HISTORY (sales-history.html) — the farmer's completed (delivered or collected) orders
// Data comes from /api/my/orders (only this farmer's items). Layout is from the group's design.
// =========================================
document.addEventListener('DOMContentLoaded', () => {
    const SIGN_IN = 'Agri Connect - Sign In.html';
    let orders = [];

    // ---------- helpers ----------
    const money = n => 'J$' + Number(n).toLocaleString('en-JM');
    const fmtDate = d => new Date(d).toLocaleDateString('en-JM', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'America/Jamaica' });
    const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    // The farmer's earnings are the produce total (delivery fees aren't counted here),
    // minus Agri Connect's fee on card orders. Cash pickup orders have no fee.
    let feeRate = 0.1;
    const sold = o => o.items.reduce((sum, i) => sum + i.qty * i.price, 0);
    const fee = o => (o.card ? Math.round(sold(o) * feeRate * 100) / 100 : 0);
    const earned = o => sold(o) - fee(o);

    function bestSeller() {
        const totals = {};
        orders.forEach(o => o.items.forEach(i => { totals[i.name] = (totals[i.name] || 0) + i.qty * i.price; }));
        const top = Object.entries(totals).sort((a, b) => b[1] - a[1])[0];
        return top ? top[0] : '-';
    }

    // ---------- render ----------
    function render() {
        const q = document.getElementById('search').value.trim().toLowerCase();
        const sort = document.getElementById('sort').value;

        let list = orders.filter(o => {
            const haystack = [o.id, o.buyer, o.parish, ...o.items.map(i => i.name)].join(' ').toLowerCase();
            return haystack.includes(q);
        });

        list.sort((a, b) => {
            if (sort === 'oldest') return a.date.localeCompare(b.date);
            if (sort === 'highest') return earned(b) - earned(a);
            return b.date.localeCompare(a.date);
        });

        // summary uses ALL orders, not just the filtered ones
        document.getElementById('statOrders').textContent = orders.length;
        document.getElementById('statEarned').textContent = money(orders.reduce((s, o) => s + earned(o), 0));
        document.getElementById('statTop').textContent = bestSeller();

        const container = document.getElementById('orders');
        if (list.length === 0) {
            container.innerHTML = orders.length
                ? '<div class="empty">No completed sales match your search.</div>'
                : '<div class="empty">No completed sales yet. Orders show here once they\'re delivered or collected. <a href="orders.html">See orders in progress</a>.</div>';
            return;
        }

        container.innerHTML = list.map(o => `
            <article class="order">
                <div class="order-head">
                    <div>
                        <div class="id">Order ${esc(o.id)}</div>
                        <div class="meta">${fmtDate(o.date)} &middot; Sold to ${esc(o.buyer)}${o.parish ? `, ${esc(o.parish)}` : ''}</div>
                    </div>
                    <span class="badge">&#10003; ${o.method === 'Farm pickup' ? 'Collected' : 'Completed'}</span>
                </div>
                <ul class="items">
                    ${o.items.map(i => `
                        <li>
                            <span>${esc(i.name)}<span class="qty">${i.qty} ${esc(i.unit)} &times; ${money(i.price)}</span></span>
                            <span>${money(i.qty * i.price)}</span>
                        </li>`).join('')}
                </ul>
                <div class="order-foot">
                    <span class="note">${esc(o.method)}${o.payment ? ' &middot; ' + esc(o.payment) : ''}${fee(o) ? ` &middot; ${money(fee(o))} Agri Connect fee (${Math.round(feeRate * 100)}%)` : ''}${o.refund ? ' &middot; a refund was given on this order' : ''}</span>
                    <span class="total">You earned ${money(earned(o))}</span>
                </div>
            </article>`).join('');
    }

    document.getElementById('search').addEventListener('input', render);
    document.getElementById('sort').addEventListener('change', render);

    // ---------- load the farmer's delivered orders ----------
    async function load() {
        const errorBox = document.getElementById('page-error');
        try {
            const res = await fetch('/api/my/orders');
            if (res.status === 401) { location.href = `${SIGN_IN}?next=sales-history.html`; return; }
            const data = await res.json().catch(() => ({}));
            if (res.status === 403 && data.redirect) { location.href = data.redirect; return; }
            if (!res.ok) throw new Error(data.error || 'Could not load your sales.');
            if (data.role !== 'Farmer') { location.href = 'order-history.html'; return; }
            feeRate = data.platformFeeRate || feeRate;
            orders = data.orders.filter(o => o.status === 'Delivered').map(o => ({
                id: o.number,
                date: o.dateIso,
                buyer: o.buyer,
                parish: o.buyerParish,
                method: o.method === 'Pickup' ? 'Farm pickup' : 'Home delivery',
                payment: o.payment,
                card: o.paymentMethod === 'Card',
                refund: !!(o.dispute && o.dispute.refundAmount),
                items: o.items.map(i => ({ name: i.name, qty: i.quantity, unit: i.unit, price: i.price }))
            }));
            errorBox.hidden = true;
            render();
        } catch (err) {
            errorBox.textContent = err instanceof TypeError ? 'Could not reach the server. Make sure it is running, then refresh the page.' : err.message;
            errorBox.hidden = false;
            document.getElementById('orders').innerHTML = '';
        }
    }
    load();
});
