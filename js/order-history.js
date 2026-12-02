// =========================================
// ORDER HISTORY (order-history.html) — the buyer's completed (delivered or collected) orders
// Data comes from /api/my/orders. Layout and filters are from the group's design.
// =========================================
document.addEventListener('DOMContentLoaded', () => {
    const SIGN_IN = 'Agri Connect - Sign In.html';
    let orders = [];

    // ---------- helpers ----------
    const money = n => 'J$' + Number(n).toLocaleString('en-JM');
    const fmtDate = d => new Date(d).toLocaleDateString('en-JM', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'America/Jamaica' });
    const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const subtotal = o => o.items.reduce((sum, i) => sum + i.qty * i.price, 0);
    const total = o => subtotal(o) + o.deliveryFee;
    const spent = o => total(o) - o.refunded;   // what the buyer really paid after refunds

    // ---------- render ----------
    function render() {
        const q = document.getElementById('search').value.trim().toLowerCase();
        const sort = document.getElementById('sort').value;

        let list = orders.filter(o => {
            const haystack = [o.id, o.farm, o.parish, ...o.items.map(i => i.name)].join(' ').toLowerCase();
            return haystack.includes(q);
        });

        list.sort((a, b) => {
            if (sort === 'oldest') return a.date.localeCompare(b.date);
            if (sort === 'highest') return total(b) - total(a);
            return b.date.localeCompare(a.date);
        });

        // summary uses ALL orders, not just the filtered ones
        document.getElementById('statOrders').textContent = orders.length;
        document.getElementById('statSpent').textContent = money(orders.reduce((s, o) => s + spent(o), 0));
        document.getElementById('statFarms').textContent = new Set(orders.flatMap(o => o.farms)).size;

        const container = document.getElementById('orders');
        if (list.length === 0) {
            container.innerHTML = orders.length
                ? '<div class="empty">No completed orders match your search.</div>'
                : '<div class="empty">No completed orders yet. Orders show here once they\'re delivered or collected. <a href="orders.html">See orders in progress</a>.</div>';
            return;
        }

        container.innerHTML = list.map(o => `
            <article class="order">
                <div class="order-head">
                    <div>
                        <div class="id">Order ${esc(o.id)}</div>
                        <div class="meta">${fmtDate(o.date)} &middot; ${esc(o.farm)}${o.parish ? `, ${esc(o.parish)}` : ''}</div>
                    </div>
                    <span class="badge">&#10003; ${o.pickup ? 'Collected' : 'Completed'}</span>
                </div>
                <ul class="items">
                    ${o.items.map(i => `
                        <li>
                            <span><a class="item-link" href="product.html?id=${i.productId}">${esc(i.name)}</a><span class="qty">${i.qty} ${esc(i.unit)} &times; ${money(i.price)}</span></span>
                            <span>${money(i.qty * i.price)}</span>
                        </li>`).join('')}
                </ul>
                <div class="order-foot">
                    <span class="note">${esc(o.method)}${o.deliveryFee ? ' &middot; ' + money(o.deliveryFee) : ' &middot; Free'}${o.payment ? ' &middot; ' + esc(o.payment) : ''}</span>
                    <span class="total">Total ${money(total(o))}${o.refunded ? ` <span class="refund">(${money(o.refunded)} refunded)</span>` : ''}</span>
                    <div class="actions">
                        <a class="btn" href="product.html?id=${o.items[0].productId}#reviews" title="Review ${esc(o.items[0].name)}">Leave a review</a>
                        <button class="btn primary" data-again="${esc(o.id)}">Buy again</button>
                    </div>
                </div>
            </article>`).join('');
    }

    // "Buy again": put the same items in the cart (the cart page checks what's still in stock)
    document.getElementById('orders').addEventListener('click', e => {
        const btn = e.target.closest('[data-again]');
        if (!btn) return;
        const order = orders.find(o => o.id === btn.dataset.again);
        order.items.forEach(i => CartStore.add(i.productId, i.qty));
        window.location.href = 'cart.html';
    });

    document.getElementById('search').addEventListener('input', render);
    document.getElementById('sort').addEventListener('change', render);

    // ---------- load the buyer's delivered orders ----------
    async function load() {
        const errorBox = document.getElementById('page-error');
        try {
            const res = await fetch('/api/my/orders');
            if (res.status === 401) { location.href = `${SIGN_IN}?next=order-history.html`; return; }
            const data = await res.json().catch(() => ({}));
            if (res.status === 403 && data.redirect) { location.href = data.redirect; return; }
            if (!res.ok) throw new Error(data.error || 'Could not load your orders.');
            if (data.role === 'Farmer') { location.href = 'sales-history.html'; return; }
            orders = data.orders.filter(o => o.status === 'Delivered').map(o => ({
                id: o.number,
                date: o.dateIso,
                farm: o.farms.join(', '),
                farms: o.farms,
                parish: o.farmParishes.join(', '),
                pickup: o.method === 'Pickup',
                method: o.method === 'Pickup' ? 'Farm pickup' : 'Home delivery',
                deliveryFee: o.deliveryFee,
                payment: o.payment,
                refunded: o.refunded || 0,
                items: o.items.map(i => ({ productId: i.productId, name: i.name, qty: i.quantity, unit: i.unit, price: i.price }))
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
