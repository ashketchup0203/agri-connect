// =========================================
// ADMIN PAGES (admin-pages/*.html)
// Header (admin's name + Sign out) on every admin page, and the live data and
// buttons for: Overview, Farmer verification, Listings, Orders.
// The server only sends these pages to signed-in admins, and every /api/admin
// route checks again, so nothing here is reachable by buyers or farmers.
// =========================================
(() => {
    const SIGN_IN = '../Agri Connect - Sign In.html';
    const main = document.querySelector('[data-admin-page]');
    const page = main ? main.dataset.adminPage : null;

    // ---------- Small helpers ----------
    const $ = id => document.getElementById(id);
    const escapeHtml = text => String(text == null ? '' : text).replace(/[&<>"']/g, ch => (
        { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
    const money = n => `J$${Number(n || 0).toLocaleString('en-JM', { maximumFractionDigits: 2 })}`;
    const shortMoney = n => (n >= 1e6 ? `J$${(n / 1e6).toFixed(2)}M` : money(n));
    const setText = (id, text) => { const el = $(id); if (el) el.textContent = text; };
    const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
    // Photos are saved as "img/…" or "uploads/…" from the main folder; these pages are one folder down
    const asset = src => (/^(https?:|\/|data:)/.test(src || '') ? src : `../${src || 'img/png_ver/logo2.png'}`);

    async function api(url, options) {
        const res = await fetch(url, options);
        if (res.status === 401) { window.location.href = `${SIGN_IN}?next=admin-pages/${location.pathname.split('/').pop()}`; throw new Error('Signed out'); }
        const body = await res.json().catch(() => ({}));
        if (!res.ok) {
            const err = new Error(body.error || 'Something went wrong. Please try again.');
            err.fields = body.fields || [];
            throw err;
        }
        return body;
    }
    const post = (url, data) => api(url, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data)
    });

    function message(text, isError) {
        const box = $('admin-message');
        if (!box) return;
        box.textContent = text;
        box.classList.toggle('error', !!isError);
        box.hidden = !text;
        if (text && !isError) setTimeout(() => { if (box.textContent === text) box.hidden = true; }, 5000);
    }

    function emptyRow(tbody, cols, text) {
        tbody.innerHTML = `<tr><td colspan="${cols}" class="empty-row">${escapeHtml(text)}</td></tr>`;
    }

    const STATUS_BADGE = {
        Pending: ['review', 'Awaiting review'],
        Verified: ['ready', 'Verified'],
        Rejected: ['missing', 'Declined'],
        Approved: ['ready', 'Active'],
        Confirmed: ['ready', 'Confirmed'],
        Shipped: ['ready', 'Out for delivery'],
        Delivered: ['ready', 'Delivered'],
        Cancelled: ['missing', 'Cancelled']
    };
    function badge(status, overrides) {
        const [cls, label] = (overrides && overrides[status]) || STATUS_BADGE[status] || ['review', status];
        return `<span class="badge ${cls}">${escapeHtml(label)}</span>`;
    }
    const ORDER_BADGE = { Pending: ['review', 'Needs confirmation'], 'Awaiting payment': ['missing', 'Not paid yet'] };
    const LISTING_BADGE = { Rejected: ['missing', 'Rejected'] };

    // Tabs: one active button at a time
    function setUpTabs(attr, onChange) {
        const buttons = Array.from(document.querySelectorAll(`.tab-btn[data-${attr}]`));
        buttons.forEach(btn => btn.addEventListener('click', () => {
            buttons.forEach(b => b.classList.toggle('active', b === btn));
            onChange(btn.dataset[attr]);
        }));
        return value => buttons.forEach(b => b.classList.toggle('active', b.dataset[attr] === value));
    }

    // Clicking a row selects it and fills the detail panel
    function selectRow(tbody, id) {
        tbody.querySelectorAll('tr[data-id]').forEach(tr => tr.classList.toggle('selected-row', tr.dataset.id === String(id)));
    }

    // ---------- Header: who is signed in + Sign out ----------
    const PAGE_AREAS = {
        'admin.html': 'overview', 'admin-farmer-verification.html': 'farmers', 'admin-listings.html': 'listings',
        'admin-orders.html': 'orders', 'admin-disputes.html': 'disputes', 'admin-community.html': 'community',
        'admin-reports.html': 'reports', 'admin-settings.html': 'settings'
    };
    api('/api/me').then(data => {
        if (!data.user || data.user.role !== 'Admin') { window.location.href = SIGN_IN; return; }
        const access = data.user.admin || { accessLevel: 'Full', areas: Object.values(PAGE_AREAS) };
        setText('admin-name', `${data.user.firstName} ${data.user.lastName} · ${access.accessLevel}`);
        // Only show the pages this admin's access level includes
        document.querySelectorAll('.sidebar-menu a').forEach(link => {
            const area = PAGE_AREAS[link.getAttribute('href')];
            if (area && !access.areas.includes(area)) link.closest('li').classList.add('no-access');
        });
        if (data.user.mustChangePassword) {
            message('You signed in with a temporary password. Choose a new one in Settings → Security.', true);
            const box = $('admin-message');
            if (box) box.innerHTML += ' <a href="../settings.html#security" class="action-link">Change it now &rarr;</a>';
        }
        const here = PAGE_AREAS[location.pathname.split('/').pop()];
        if (here && !access.areas.includes(here)) {
            message(`Your admin access (${access.accessLevel}) doesn't include this page. Ask a Full admin to change it.`, true);
        }
    }).catch(() => {});
    const signOut = $('admin-signout');
    if (signOut) {
        signOut.addEventListener('click', () => {
            fetch('/api/auth/logout', { method: 'POST' }).finally(() => { window.location.href = '../index.html'; });
        });
    }

    // =========================================
    // OVERVIEW (admin.html)
    // =========================================
    async function loadOverview() {
        try {
            const data = await api('/api/admin/overview');
            const s = data.stats;
            setText('m-farmers', s.farmersPending);
            setText('m-farmers-sub', `${s.farmersVerified} verified so far`);
            setText('m-listings-pending', s.listingsPending);
            setText('m-listings', s.listingsActive);
            setText('m-listings-sub', `${s.listingsActive - s.listingsLivestock} crops · ${s.listingsLivestock} livestock`);
            setText('m-disputes', s.disputesOpen);
            setText('m-disputes-sub', s.disputesOverdue ? `${s.disputesOverdue} overdue (older than 3 days)` : 'None overdue');
            setText('m-orders', s.ordersThisMonth);
            setText('m-orders-sub', `${shortMoney(s.orderValueThisMonth)} in ${s.month}`);
            setText('last-updated', `Last updated ${new Date().toLocaleTimeString('en-JM', { hour: 'numeric', minute: '2-digit' })}`);
            const pendingBadge = $('farmers-pending-badge');
            pendingBadge.hidden = !s.farmersPending;
            pendingBadge.textContent = `${s.farmersPending} pending`;
            setText('orders-waiting-text', s.ordersWaiting
                ? `${plural(s.ordersWaiting, 'order')} placed but not confirmed by the farmer yet. Farmers are asked to confirm within 24 hours.`
                : 'Every order has been confirmed by its farmer.');

            const disputes = $('overview-disputes');
            disputes.innerHTML = data.disputes.length
                ? data.disputes.map(d => `
                    <div class="dispute-card">
                        <h4>${escapeHtml(d.number)} · Order ${escapeHtml(d.orderNumber)} ${d.overdue ? '<span class="badge due">Overdue</span>' : d.status === 'Awaiting response' ? '<span class="badge review">Awaiting response</span>' : ''}</h4>
                        <p>${escapeHtml(d.reason)}<br>${escapeHtml(d.buyer)} · opened ${escapeHtml(d.opened)}</p>
                        <div class="dispute-actions"><a class="btn-primary" style="text-decoration:none;" href="admin-disputes.html?id=${d.id}">Review case</a></div>
                    </div>`).join('')
                : '<p style="font-size: 0.85rem; color: #555;">No open disputes. Buyers report problems from their orders page.</p>';

            const farmers = $('overview-farmers');
            if (!data.farmers.length) emptyRow(farmers, 6, 'No farmers are waiting for verification.');
            else farmers.innerHTML = data.farmers.map(f => `
                <tr>
                    <td><strong>${escapeHtml(f.name)}</strong><br><span class="subtext">${escapeHtml(f.farmName)}</span></td>
                    <td>${escapeHtml(f.parish)}</td>
                    <td>${escapeHtml(f.radaNumber || '—')}</td>
                    <td>${escapeHtml(f.email)}</td>
                    <td>${badge(f.status)}</td>
                    <td><a href="admin-farmer-verification.html?id=${f.id}" class="action-link">Review &rarr;</a></td>
                </tr>`).join('');

            const listings = $('overview-listings');
            if (!data.listings.length) emptyRow(listings, 3, 'No listings are waiting for review.');
            else listings.innerHTML = data.listings.map(l => `
                <tr>
                    <td><strong>${escapeHtml(l.title)}</strong><br><span class="subtext">${escapeHtml(l.farm)}${l.farmerVerified ? '' : ' · farmer not verified'}</span></td>
                    <td>${money(l.price)} / ${escapeHtml(l.unit)}</td>
                    <td><a href="admin-listings.html?id=${l.id}" class="action-link">Review &rarr;</a></td>
                </tr>`).join('');

            const orders = $('overview-orders');
            if (!data.orders.length) emptyRow(orders, 6, 'No orders yet.');
            else orders.innerHTML = data.orders.map(o => `
                <tr>
                    <td><strong>${escapeHtml(o.number)}</strong><br><span class="subtext">${escapeHtml(o.date)}</span></td>
                    <td>${escapeHtml(o.buyer)}<br><span class="subtext">${escapeHtml(o.farms.join(', '))}</span></td>
                    <td>${money(o.total)}</td>
                    <td>${escapeHtml(o.payment || o.paymentStatus)}</td>
                    <td>${badge(o.status, ORDER_BADGE)}</td>
                    <td><a href="admin-orders.html?id=${o.id}" class="action-link">View &rarr;</a></td>
                </tr>`).join('');
        } catch (err) {
            message(err.message, true);
        }
    }

    // Export report: all orders as a spreadsheet file (CSV)
    const exportBtn = $('export-orders');
    if (exportBtn) {
        const download = async () => {
            try {
                const data = await api('/api/admin/orders?filter=all');
                const cell = v => `"${String(v == null ? '' : v).replace(/"/g, '""')}"`;
                const lines = [['Order', 'Date', 'Status', 'Buyer', 'Farms', 'Items', 'Method', 'Delivery fee (JMD)', 'Total (JMD)', 'Payment']]
                    .concat(data.orders.map(o => [o.number, o.date, o.status, o.buyer, o.farms.join('; '),
                        o.items.map(i => `${i.name} ${i.quantity} ${i.unit}`).join('; '), o.method, o.deliveryFee, o.total,
                        o.payment || `${o.paymentStatus} ${o.paymentMethod}`.trim()]));
                const blob = new Blob([lines.map(r => r.map(cell).join(',')).join('\r\n')], { type: 'text/csv' });
                const link = document.createElement('a');
                link.href = URL.createObjectURL(blob);
                link.download = `agri-connect-orders-${new Date().toISOString().slice(0, 10)}.csv`;
                link.click();
                URL.revokeObjectURL(link.href);
            } catch (err) {
                message(err.message, true);
            }
        };
        exportBtn.addEventListener('click', download);
        exportBtn.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); download(); } });
    }

    // =========================================
    // FARMER VERIFICATION (admin-farmer-verification.html)
    // =========================================
    function farmersPage() {
        let status = 'Pending';
        let farmers = [];
        let selected = null;
        const tbody = $('rows');
        const wantedId = Number(new URLSearchParams(location.search).get('id')) || null;
        let firstLoad = true;

        const showTab = setUpTabs('status', value => { status = value; selected = null; load(); });

        function render() {
            const q = $('search').value.trim().toLowerCase();
            const parish = $('parish-filter').value;
            const shown = farmers.filter(f =>
                (!parish || f.parish === parish) &&
                (!q || [f.name, f.farmName, f.email, f.radaNumber].join(' ').toLowerCase().includes(q)));
            if (!shown.length) {
                emptyRow(tbody, 6, farmers.length ? 'No farmers match your search.' : {
                    Pending: 'No farmers are waiting for verification.',
                    Verified: 'No verified farmers yet.',
                    Rejected: 'No declined applications.'
                }[status]);
            } else {
                tbody.innerHTML = shown.map(f => `
                    <tr data-id="${f.id}" class="clickable">
                        <td><strong>${escapeHtml(f.name)}</strong><br><span class="subtext">${escapeHtml(f.farmName)}</span></td>
                        <td>${escapeHtml(f.parish)}</td>
                        <td>${escapeHtml(f.radaNumber || '—')}</td>
                        <td>${f.listings}</td>
                        <td>${badge(f.status)}</td>
                        <td><a href="#" class="action-link" data-open="${f.id}">Review &rarr;</a></td>
                    </tr>`).join('');
            }
            if (selected) selectRow(tbody, selected.id);
        }

        function showDetail(f) {
            selected = f;
            $('detail').hidden = !f;
            if (!f) return;
            selectRow(tbody, f.id);
            setText('d-label', `FARMER #${f.id}`);
            setText('d-name', f.name);
            setText('d-farm', `${f.farmName}${f.parish ? ` · ${f.parish}` : ''}`);
            setText('d-rada', f.radaNumber || 'Not given');
            setText('d-rada-2', f.radaNumber || 'Not given');
            setText('d-contact', [f.email, f.phone].filter(Boolean).join(' · '));
            setText('d-listings', f.listings ? plural(f.listings, 'listing') : 'No listings yet');
            setText('d-status', f.status === 'Pending' ? 'Awaiting review'
                : `${f.status === 'Verified' ? 'Verified' : 'Declined'}${f.decided ? ` on ${f.decided}` : ''}`);
            $('btn-approve').hidden = f.status === 'Verified';
            $('btn-pending').hidden = f.status === 'Pending';
            $('btn-decline').hidden = f.status === 'Rejected';
        }

        async function load() {
            try {
                const data = await api(`/api/admin/farmers?status=${status}`);
                farmers = data.farmers;
                setText('m-pending', data.counts.Pending);
                setText('m-verified', data.counts.Verified);
                setText('m-rejected', data.counts.Rejected);
                document.querySelector('.tab-btn[data-status="Pending"]').textContent = `Pending (${data.counts.Pending})`;
                const parishes = [...new Set(farmers.map(f => f.parish).filter(Boolean))].sort();
                const select = $('parish-filter');
                const keep = select.value;
                select.innerHTML = '<option value="">All parishes</option>' +
                    parishes.map(p => `<option${p === keep ? ' selected' : ''}>${escapeHtml(p)}</option>`).join('');
                render();
                showDetail(farmers.find(f => selected && f.id === selected.id) || null);

                // Arrived from the overview's "Review →": open that farmer, on whichever tab they're in
                if (firstLoad && wantedId) {
                    firstLoad = false;
                    const here = farmers.find(f => f.id === wantedId);
                    if (here) showDetail(here);
                    else for (const other of ['Verified', 'Rejected']) {
                        const more = await api(`/api/admin/farmers?status=${other}`);
                        const found = more.farmers.find(f => f.id === wantedId);
                        if (found) { status = other; showTab(other); farmers = more.farmers; render(); showDetail(found); break; }
                    }
                }
                firstLoad = false;
            } catch (err) {
                message(err.message, true);
            }
        }

        async function decide(newStatus, doneText) {
            if (!selected) return;
            const f = selected;
            try {
                await post(`/api/admin/farmers/${f.id}/status`, { status: newStatus });
                message(doneText.replace('{name}', f.name));
                selected = null;
                $('detail').hidden = true;
                load();
            } catch (err) {
                message(err.message, true);
            }
        }

        tbody.addEventListener('click', e => {
            const row = e.target.closest('tr[data-id]');
            if (!row) return;
            e.preventDefault();
            showDetail(farmers.find(f => String(f.id) === row.dataset.id));
            $('detail').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        });
        $('search').addEventListener('input', render);
        $('parish-filter').addEventListener('change', render);
        $('btn-approve').addEventListener('click', () => decide('Verified', '{name} is now a verified farmer and can publish listings.'));
        $('btn-pending').addEventListener('click', () => decide('Pending', '{name} is back in the review queue.'));
        $('btn-decline').addEventListener('click', e => {
            e.preventDefault();
            if (confirm(`Decline ${selected.name}'s application? They won't be able to publish listings.`)) {
                decide('Rejected', "{name}'s application was declined.");
            }
        });
        load();
    }

    // =========================================
    // LISTINGS (admin-listings.html)
    // =========================================
    function listingsPage() {
        let status = 'Pending';
        let listings = [];
        let selected = null;
        const tbody = $('rows');
        const wantedId = Number(new URLSearchParams(location.search).get('id')) || null;
        let firstLoad = true;
        const TITLES = { Pending: 'Listings awaiting review', Approved: 'Active listings', Rejected: 'Rejected and suspended listings' };

        const showTab = setUpTabs('status', value => { status = value; selected = null; load(); });

        function render() {
            const q = $('search').value.trim().toLowerCase();
            const cat = $('category-filter').value;
            const shown = listings.filter(l =>
                (!cat || l.categoryGroup === cat) &&
                (!q || [l.title, l.farm, l.farmer].join(' ').toLowerCase().includes(q)));
            setText('table-title', TITLES[status]);
            if (!shown.length) {
                emptyRow(tbody, 6, listings.length ? 'No listings match your search.' : {
                    Pending: 'No listings are waiting for review.',
                    Approved: 'No active listings.',
                    Rejected: 'No rejected or suspended listings.'
                }[status]);
            } else {
                tbody.innerHTML = shown.map(l => `
                    <tr data-id="${l.id}" class="clickable">
                        <td><strong>${escapeHtml(l.title)}</strong><br><span class="subtext">${escapeHtml(l.farm)}${l.farmerVerified ? '' : ' · farmer not verified'}</span></td>
                        <td>${escapeHtml(l.category)}</td>
                        <td>${money(l.price)} / ${escapeHtml(l.unit)}</td>
                        <td>${l.stock} ${escapeHtml(l.unit)}</td>
                        <td>${escapeHtml(l.submitted || '—')}</td>
                        <td><a href="#" class="action-link">${status === 'Pending' ? 'Review' : 'View'} &rarr;</a></td>
                    </tr>`).join('');
            }
            if (selected) selectRow(tbody, selected.id);
        }

        function showDetail(l) {
            selected = l;
            $('detail').hidden = !l;
            if (!l) return;
            selectRow(tbody, l.id);
            setText('d-label', `LISTING #${l.id} · ${l.status === 'Pending' ? 'AWAITING REVIEW' : l.status === 'Approved' ? 'ACTIVE' : 'REJECTED'}`);
            $('d-img').src = asset(l.image);
            $('d-img').alt = l.title;
            setText('d-title', l.title);
            setText('d-farm', `${l.farm} · ${l.parish || 'Jamaica'}`);
            setText('d-price', `${money(l.price)} / ${l.unit} · ${l.stock} ${l.unit} available`);
            setText('d-desc', l.description);
            setText('d-heading', l.status === 'Pending' ? 'Review before publishing' : 'Listing details');
            $('d-farmer').innerHTML = l.farmerVerified
                ? `✔ ${escapeHtml(l.farmer)} is a verified farmer`
                : `✖ ${escapeHtml(l.farmer)} isn't verified yet. <a href="admin-farmer-verification.html" class="action-link">Verify the farmer first &rarr;</a>`;
            $('d-details').innerHTML = escapeHtml(l.category) + '<br>' +
                l.detailLabels.map((label, i) => `${escapeHtml(label.charAt(0) + label.slice(1).toLowerCase())}: ${escapeHtml(l.details[i])}`).join('<br>');
            setText('d-delivery', [
                l.farmPickup ? `Farm pickup at ${l.pickupLocation || l.farm}` : 'No farm pickup',
                l.delivery ? 'Delivery available' : 'No delivery'
            ].join(' · '));
            $('d-doc-row').hidden = !l.document;
            if (l.document) $('d-doc').innerHTML = `<a href="${escapeHtml(l.document)}" target="_blank" class="action-link">Open the uploaded certificate / vet record &rarr;</a>`;
            $('btn-approve').hidden = l.status === 'Approved';
            $('btn-approve').disabled = !l.farmerVerified;
            $('btn-approve').title = l.farmerVerified ? '' : 'Verify the farmer first';
            $('btn-pending').hidden = l.status === 'Pending';
            $('btn-view').hidden = l.status !== 'Approved';
            $('btn-view').href = `../product.html?id=${l.id}`;
            $('btn-reject').hidden = l.status === 'Rejected';
            $('btn-reject').innerHTML = l.status === 'Approved' ? 'Suspend listing (remove from the marketplace) &rarr;' : 'Reject listing &rarr;';
        }

        async function load() {
            try {
                const data = await api(`/api/admin/listings?status=${status}`);
                listings = data.listings;
                setText('m-pending', data.counts.Pending);
                setText('m-approved', data.counts.Approved);
                setText('m-rejected', data.counts.Rejected);
                document.querySelector('.tab-btn[data-status="Pending"]').textContent = `Needs review (${data.counts.Pending})`;
                document.querySelector('.tab-btn[data-status="Approved"]').textContent = `Active (${data.counts.Approved})`;
                render();
                showDetail(listings.find(l => selected && l.id === selected.id) || null);

                if (firstLoad && wantedId) {
                    firstLoad = false;
                    const here = listings.find(l => l.id === wantedId);
                    if (here) showDetail(here);
                    else for (const other of ['Approved', 'Rejected']) {
                        const more = await api(`/api/admin/listings?status=${other}`);
                        const found = more.listings.find(l => l.id === wantedId);
                        if (found) { status = other; showTab(other); listings = more.listings; render(); showDetail(found); break; }
                    }
                }
                firstLoad = false;
            } catch (err) {
                message(err.message, true);
            }
        }

        async function decide(newStatus, doneText) {
            if (!selected) return;
            const l = selected;
            try {
                await post(`/api/admin/listings/${l.id}/status`, { status: newStatus });
                message(doneText.replace('{name}', l.title));
                selected = null;
                $('detail').hidden = true;
                load();
            } catch (err) {
                message(err.message, true);
            }
        }

        tbody.addEventListener('click', e => {
            const row = e.target.closest('tr[data-id]');
            if (!row) return;
            e.preventDefault();
            showDetail(listings.find(l => String(l.id) === row.dataset.id));
            $('detail').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        });
        $('search').addEventListener('input', render);
        $('category-filter').addEventListener('change', render);
        $('btn-approve').addEventListener('click', () => decide('Approved', '{name} is now live on the marketplace.'));
        $('btn-pending').addEventListener('click', () => decide('Pending', '{name} is back in the review queue and hidden from buyers.'));
        $('btn-reject').addEventListener('click', e => {
            e.preventDefault();
            const suspending = selected.status === 'Approved';
            if (confirm(`${suspending ? 'Suspend' : 'Reject'} "${selected.title}"? Buyers won't see it on the marketplace.`)) {
                decide('Rejected', suspending ? '{name} was suspended and removed from the marketplace.' : '{name} was rejected.');
            }
        });
        load();
    }

    // =========================================
    // ORDERS (admin-orders.html)
    // =========================================
    function ordersPage() {
        const params = new URLSearchParams(location.search);
        let filter = ['all', 'waiting', 'active', 'delivered', 'cancelled'].includes(params.get('filter')) ? params.get('filter') : 'all';
        let orders = [];
        let selected = null;
        let wantedId = Number(params.get('id')) || null;
        const tbody = $('rows');

        const showTab = setUpTabs('filter', value => { filter = value; selected = null; load(); });
        showTab(filter);

        function render() {
            const q = $('search').value.trim().toLowerCase();
            const shown = orders.filter(o => !q || [o.number, o.buyer, o.buyerEmail, o.farms.join(' ')].join(' ').toLowerCase().includes(q));
            if (!shown.length) emptyRow(tbody, 6, orders.length ? 'No orders match your search.' : 'No orders here.');
            else tbody.innerHTML = shown.map(o => `
                <tr data-id="${o.id}" class="clickable">
                    <td><strong>${escapeHtml(o.number)}</strong><br><span class="subtext">${escapeHtml(o.date)}</span></td>
                    <td>${escapeHtml(o.buyer)}<br><span class="subtext">${escapeHtml(o.farms.join(', '))}</span></td>
                    <td>${money(o.total)}</td>
                    <td>${escapeHtml(o.payment || o.paymentStatus)}</td>
                    <td>${badge(o.status, ORDER_BADGE)}${o.dispute && o.dispute.status !== 'Resolved' ? ' <span class="badge due">Dispute</span>' : ''}</td>
                    <td><a href="#" class="action-link">View &rarr;</a></td>
                </tr>`).join('');
            if (selected) selectRow(tbody, selected.id);
        }

        const STEPS = ['Pending', 'Confirmed', 'Shipped', 'Delivered'];
        function showDetail(o) {
            selected = o;
            $('detail').hidden = !o;
            if (!o) return;
            selectRow(tbody, o.id);
            setText('d-label', `ORDER ${o.number} · ${o.date}`);
            setText('d-buyer', `${o.buyer} · ${o.farms.join(', ')}`);
            const subtotal = o.items.reduce((sum, i) => sum + i.quantity * i.price, 0);
            $('d-items').innerHTML = o.items.map(i =>
                `<div class="order-item"><span>${escapeHtml(i.name)} · ${i.quantity} ${escapeHtml(i.unit)} × ${money(i.price)}</span><span>${money(i.quantity * i.price)}</span></div>`).join('') +
                (o.deliveryFee ? `<div class="order-item"><span>Delivery</span><span>${money(o.deliveryFee)}</span></div>` : '') +
                `<div class="order-item total"><span>Order total</span><span>${money(o.total || subtotal + o.deliveryFee)}</span></div>`;
            setText('d-delivery', o.method === 'Pickup'
                ? `Farm pickup · ${o.recipient} · ${o.phone}`
                : `Home delivery to ${o.address || 'address not given'} · ${o.recipient} · ${o.phone}`);
            $('d-payment').innerHTML = escapeHtml(o.payment || o.paymentStatus) + (o.stripeId ? `<br><span class="subtext">Stripe: ${escapeHtml(o.stripeId)}</span>` : '') +
                (o.dispute ? `<br><a class="action-link" href="admin-disputes.html?id=${o.dispute.id}">Case ${escapeHtml(o.dispute.number)} · ${escapeHtml(o.dispute.reason)} (${escapeHtml(o.dispute.status)}) &rarr;</a>` : '');

            const cancelled = o.status === 'Cancelled';
            setText('d-status-title', cancelled ? 'This order was cancelled' : {
                'Awaiting payment': 'The buyer hasn\'t paid yet (farmers can\'t see it)',
                Pending: 'Awaiting farmer confirmation', Confirmed: 'Confirmed by the farmer',
                Shipped: 'Out for delivery / ready for pickup', Delivered: 'Delivered'
            }[o.status]);
            const reached = STEPS.indexOf(o.status);
            const labels = ['Order placed', 'Farmer confirmation', o.method === 'Pickup' ? 'Ready for pickup' : 'Out for delivery', o.method === 'Pickup' ? 'Collected by the buyer' : 'Delivered'];
            $('d-steps').innerHTML = cancelled
                ? '<li class="pending">Cancelled · the items were put back in stock</li>'
                : labels.map((label, i) => `<li class="${i <= reached ? 'completed' : 'pending'}">${label}</li>`).join('');
            const unpaid = o.status === 'Awaiting payment';
            $('d-status').value = unpaid ? 'Pending' : o.status;
            $('d-status').disabled = cancelled || unpaid;
            $('btn-status').hidden = cancelled || unpaid;
            $('btn-cancel').hidden = cancelled || o.status === 'Delivered';
        }

        async function load() {
            try {
                const data = await api(`/api/admin/orders?filter=${filter}`);
                orders = data.orders;
                const c = data.counts;
                setText('m-all', c.all);
                setText('m-all-sub', `${c.active} in progress · ${c.delivered} delivered · ${c.cancelled} cancelled`);
                setText('m-value', shortMoney(c.value));
                setText('m-waiting', c.waiting);
                document.querySelector('.tab-btn[data-filter="waiting"]').textContent = `Needs confirmation (${c.waiting})`;
                render();
                let pick = orders.find(o => selected && o.id === selected.id) || null;
                if (wantedId) {
                    pick = orders.find(o => o.id === wantedId) || pick;
                    if (!pick && filter !== 'all') { filter = 'all'; showTab('all'); return load(); }
                    wantedId = null;
                }
                showDetail(pick);
            } catch (err) {
                message(err.message, true);
            }
        }

        async function setStatus(newStatus, doneText) {
            if (!selected) return;
            const o = selected;
            try {
                await post(`/api/admin/orders/${o.id}/status`, { status: newStatus });
                message(doneText.replace('{order}', o.number));
                load();
            } catch (err) {
                message(err.message, true);
            }
        }

        tbody.addEventListener('click', e => {
            const row = e.target.closest('tr[data-id]');
            if (!row) return;
            e.preventDefault();
            showDetail(orders.find(o => String(o.id) === row.dataset.id));
            $('detail').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        });
        $('search').addEventListener('input', render);
        $('btn-status').addEventListener('click', () => {
            const value = $('d-status').value;
            if (value === selected.status) return message(`${selected.number} is already set to that status.`);
            setStatus(value, '{order} was updated.');
        });
        $('btn-cancel').addEventListener('click', e => {
            e.preventDefault();
            const paidByCard = /card/i.test(selected.payment || '') && selected.status !== 'Awaiting payment' && !/^Refunded/.test(selected.payment || '');
            const extra = paidByCard ? ' The buyer\'s card payment will be refunded through Stripe.' : '';
            if (confirm(`Cancel order ${selected.number}? The items go back in stock, and this can't be undone.${extra}`)) {
                setStatus('Cancelled', paidByCard
                    ? '{order} was cancelled, its items were put back in stock, and the card payment was refunded.'
                    : '{order} was cancelled and its items were put back in stock.');
            }
        });
        load();
    }

    // =========================================
    // DISPUTES (admin-disputes.html)
    // =========================================
    function disputesPage() {
        let status = 'Open';
        let cases = [];
        let selected = null;
        let wantedId = Number(new URLSearchParams(location.search).get('id')) || null;
        const listBox = $('case-list');
        const TITLES = { Open: 'Open cases', 'Awaiting response': 'Waiting for a reply', Resolved: 'Resolved cases' };

        const showTab = setUpTabs('status', value => { status = value; selected = null; load(); });

        function render() {
            const q = $('search').value.trim().toLowerCase();
            const shown = cases.filter(d => !q || [d.number, d.orderNumber, d.buyer, d.farms, d.reason].join(' ').toLowerCase().includes(q));
            setText('list-title', TITLES[status]);
            listBox.innerHTML = shown.length ? shown.map(d => `
                <div class="case-list-item${selected && selected.id === d.id ? ' active' : ''}" data-id="${d.id}" tabindex="0">
                    <div class="case-header">
                        <span>${escapeHtml(d.number)} · Order ${escapeHtml(d.orderNumber)}</span>
                        ${d.due === 'Overdue' ? '<span class="badge due">Overdue</span>' : d.due === 'Due today' ? '<span class="badge review">Due today</span>' : ''}
                    </div>
                    <h4>${escapeHtml(d.reason)}</h4>
                    <p>${escapeHtml(d.buyer)} · ${escapeHtml(d.farms)}<br>${status === 'Resolved' ? escapeHtml(d.outcome) : `Opened ${escapeHtml(d.opened)}`}</p>
                </div>`).join('')
                : `<p class="subtext">${cases.length ? 'No cases match your search.' : status === 'Open' ? 'No open cases. Buyers report problems from their orders page.' : 'No cases here.'}</p>`;
        }

        function showDetail(d) {
            selected = d;
            $('detail').hidden = !d;
            $('history-section').hidden = !d;
            render();
            if (!d) return;
            const resolved = d.status === 'Resolved';
            setText('d-label', `${d.number} · ORDER ${d.orderNumber} · ${d.status.toUpperCase()}`);
            setText('d-reason', d.reason);
            setText('d-due', resolved ? `Resolved${d.resolvedBy ? ` by ${d.resolvedBy}` : ''}` : d.due);
            setText('d-value', `Order value: ${money(d.orderTotal)} · ${d.orderStatus}`);
            setText('d-report', d.description);
            setText('d-buyer', `${d.buyer} · ${d.buyerContact}`);
            setText('d-farm', `${d.farms}${d.farmContact ? ` · ${d.farmContact}` : ''}`);
            $('d-outcome-row').hidden = !resolved;
            setText('d-outcome', resolved ? `${d.outcome}${d.refundAmount ? ` · ${money(d.refundAmount)}` : ''}. ${d.resolutionNote}` : '');
            $('resolve-form').hidden = resolved;
            $('ask-form').hidden = true;
            $('reopen-row').hidden = !resolved;
            $('d-outcome-select').value = '';
            $('d-refund').hidden = true;
            $('d-refund').value = '';
            $('d-refund').max = d.orderTotal;
            $('d-note').value = '';
            setText('d-contact', 'Contact details are shown so you can call or email the buyer and farmer if needed.');
            $('d-history').innerHTML = d.events.map(e =>
                `<li><strong>${escapeHtml(e.when)}</strong> · ${escapeHtml(e.actor === 'Admin' ? e.name : `${e.name} (${e.actor.toLowerCase()})`)}: ${escapeHtml(e.note)}</li>`).join('');
        }

        async function load() {
            try {
                const data = await api(`/api/admin/disputes?status=${encodeURIComponent(status)}`);
                cases = data.disputes;
                const c = data.counts;
                setText('m-open', c.Open);
                setText('m-open-sub', c.overdue ? `${c.overdue} overdue (older than 3 days)` : 'None overdue');
                setText('m-awaiting', c['Awaiting response']);
                setText('m-resolved', c.resolvedThisMonth);
                document.querySelector('.tab-btn[data-status="Open"]').textContent = `Open (${c.Open})`;
                document.querySelector('.tab-btn[data-status="Awaiting response"]').textContent = `Awaiting response (${c['Awaiting response']})`;
                let pick = cases.find(d => selected && d.id === selected.id) || null;
                if (wantedId) {
                    pick = cases.find(d => d.id === wantedId) || null;
                    if (!pick) {
                        for (const other of ['Open', 'Awaiting response', 'Resolved'].filter(x => x !== status)) {
                            const more = await api(`/api/admin/disputes?status=${encodeURIComponent(other)}`);
                            const found = more.disputes.find(d => d.id === wantedId);
                            if (found) { status = other; showTab(other); cases = more.disputes; pick = found; break; }
                        }
                    }
                    wantedId = null;
                }
                if (!pick && cases.length) pick = cases[0];
                showDetail(pick);
            } catch (err) {
                message(err.message, true);
            }
        }

        async function act(url, body, doneText) {
            try {
                await post(url, body);
                message(doneText);
                await load();
            } catch (err) {
                message(err.message, true);
                (err.fields || []).forEach(id => { const el = $(id === 'refund' ? 'd-refund' : id === 'note' ? 'd-note' : 'd-outcome-select'); if (el) el.classList.add('invalid'); });
            }
        }

        listBox.addEventListener('click', e => {
            const item = e.target.closest('[data-id]');
            if (item) showDetail(cases.find(d => String(d.id) === item.dataset.id));
        });
        listBox.addEventListener('keydown', e => {
            const item = e.target.closest('[data-id]');
            if (item && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); showDetail(cases.find(d => String(d.id) === item.dataset.id)); }
        });
        $('search').addEventListener('input', render);
        $('d-outcome-select').addEventListener('change', () => {
            $('d-refund').hidden = $('d-outcome-select').value !== 'Partial refund';
            $('d-outcome-select').classList.remove('invalid');
        });
        $('resolve-form').addEventListener('submit', e => {
            e.preventDefault();
            ['d-outcome-select', 'd-refund', 'd-note'].forEach(id => $(id).classList.remove('invalid'));
            const outcome = $('d-outcome-select').value;
            if (!outcome) { $('d-outcome-select').classList.add('invalid'); return message('Choose an outcome first.', true); }
            const moneyBack = /refund/i.test(outcome) && outcome !== 'No refund';
            if (!confirm(`Save "${outcome}" for ${selected.number}? This closes the case and both parties will see your decision.` +
                (moneyBack ? '\n\nIf the buyer paid by card, the refund is sent back to their card through Stripe straight away and can\'t be undone.' : ''))) return;
            act(`/api/admin/disputes/${selected.id}/resolve`,
                { outcome, refundAmount: $('d-refund').value, note: $('d-note').value },
                `${selected.number} was resolved: ${outcome}.`);
        });
        $('btn-ask').addEventListener('click', () => { $('resolve-form').hidden = true; $('ask-form').hidden = false; $('ask-note').focus(); });
        $('btn-ask-cancel').addEventListener('click', () => { $('ask-form').hidden = true; $('resolve-form').hidden = false; });
        $('ask-form').addEventListener('submit', e => {
            e.preventDefault();
            act(`/api/admin/disputes/${selected.id}/request-info`, { who: $('ask-who').value, note: $('ask-note').value },
                `Request sent. ${selected.number} is now waiting for a reply.`).then(() => { $('ask-note').value = ''; });
        });
        $('btn-reopen').addEventListener('click', () => {
            if (confirm(`Reopen ${selected.number}? The decision will be cleared.`)) act(`/api/admin/disputes/${selected.id}/reopen`, {}, `${selected.number} was reopened.`);
        });
        $('note-form').addEventListener('submit', e => {
            e.preventDefault();
            act(`/api/admin/disputes/${selected.id}/note`, { note: $('note-text').value }, 'Note added.').then(() => { $('note-text').value = ''; });
        });
        load();
    }

    // =========================================
    // REPORTS (admin-reports.html)
    // =========================================
    function reportsPage() {
        let period = null;
        const isoDay = d => new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
        function presetDates(preset) {
            const today = new Date();
            const y = today.getFullYear();
            const m = today.getMonth();
            if (preset === 'month') return [isoDay(new Date(y, m, 1)), isoDay(today)];
            if (preset === 'lastmonth') return [isoDay(new Date(y, m - 1, 1)), isoDay(new Date(y, m, 0))];
            if (preset === 'year') return [isoDay(new Date(y, 0, 1)), isoDay(today)];
            const days = Number(preset) || 30;
            return [isoDay(new Date(today.getTime() - (days - 1) * 86400000)), isoDay(today)];
        }
        function applyPreset() {
            const preset = $('period-preset').value;
            const custom = preset === 'custom';
            $('period-from').hidden = !custom;
            $('period-to').hidden = !custom;
            if (!custom) {
                const [from, to] = presetDates(preset);
                $('period-from').value = from;
                $('period-to').value = to;
                load();
            }
        }

        async function load() {
            try {
                const q = `from=${$('period-from').value}&to=${$('period-to').value}`;
                const data = await api(`/api/admin/reports?${q}`);
                period = data.period;
                const t = data.totals;
                setText('m-value', shortMoney(t.value));
                setText('m-value-sub', data.period.label);
                setText('m-orders', t.orders);
                setText('m-orders-sub', t.orders ? `Average order: ${money(Math.round(t.average))} · ${plural(t.buyers, 'buyer')}` : 'No orders in this period');
                setText('m-listings', data.listings.crops + data.listings.livestock);
                setText('m-listings-sub', `${data.listings.crops} crops · ${data.listings.livestock} livestock · ${data.listings.pending} awaiting review`);
                setText('chart-note', `${money(t.value)} across ${plural(t.orders, 'order')} · ${data.period.label}`);

                // Bar chart: one bar per day (or month), labels thinned out so they don't overlap
                const max = Math.max(...data.chart.map(c => c.value), 1);
                const every = Math.ceil(data.chart.length / 10);
                const short = v => (v >= 1e6 ? `${(v / 1e6).toFixed(1)}M` : v >= 1000 ? `${Math.round(v / 1000)}k` : v ? String(Math.round(v)) : '');
                $('chart').innerHTML = data.chart.map((c, i) => `
                    <div class="bar-col" title="${escapeHtml(c.label)}: ${money(c.value)} · ${plural(c.orders, 'order')}">
                        <div class="bar${c.value ? '' : ' empty'}" style="height: ${Math.max(1, Math.round(c.value / max * 100))}%;"></div>
                        <p class="bar-val">${data.chart.length <= 14 ? short(c.value) : ''}</p>
                        <p class="bar-label${i % every === 0 ? '' : ' hidden-label'}">${escapeHtml(c.label)}</p>
                    </div>`).join('');
                setText('chart-foot', `${data.period.days > 62 ? 'Monthly' : 'Daily'} values in JMD. Hover a bar for its total. Order value includes delivery charges; cancelled orders are left out.`);

                $('parishes').innerHTML = data.parishes.length
                    ? data.parishes.map(p => `<tr><td><strong>${escapeHtml(p.parish)}</strong></td><td>${p.orders}</td><td>${money(p.value)}</td></tr>`).join('')
                    : '<tr><td colspan="3" class="empty-row">No orders in this period.</td></tr>';
                $('products').innerHTML = data.topProducts.length
                    ? data.topProducts.map(p => `<tr><td><strong>${escapeHtml(p.name)}</strong><br><span class="subtext">${escapeHtml(p.farm)}</span></td><td>${p.quantity} ${escapeHtml(p.unit)}</td><td>${money(p.value)}</td></tr>`).join('')
                    : '<tr><td colspan="3" class="empty-row">No sales in this period.</td></tr>';

                const f = data.fulfilment;
                const row = (label, n) => `<li style="display:flex; justify-content:space-between;">${label} <strong>${n}</strong></li>`;
                $('fulfilment').innerHTML = row('Waiting for the farmer', f.waiting) + row('Confirmed / on the way', f.confirmed) +
                    row('Delivered / collected', f.delivered) + row('Cancelled', f.cancelled) + row('Problems reported', f.disputes);
                const total = data.listings.crops + data.listings.livestock;
                const pct = total ? Math.round(data.listings.crops / total * 100) : 0;
                setText('split-text', `${data.listings.crops} crops · ${data.listings.livestock} livestock`);
                $('split-bar').style.width = `${pct}%`;
                setText('split-pct', total ? `${pct}% crops / ${100 - pct}% livestock` : 'No active listings');
                setText('farmers-text', `${data.farmers.verified} verified · ${data.farmers.pending} waiting for verification`);

                $('exports').innerHTML = data.exports.length
                    ? data.exports.map(x => `<li><strong>${escapeHtml(x.type)}</strong> · ${x.rows} rows · ${escapeHtml(x.period)}<br><span class="subtext">${escapeHtml(x.when)}${x.by ? ` by ${escapeHtml(x.by)}` : ''}</span></li>`).join('')
                    : '<li class="subtext">No reports downloaded yet.</li>';
                setText('report-foot', `Reporting period: ${data.period.label} · Last updated ${new Date().toLocaleTimeString('en-JM', { hour: 'numeric', minute: '2-digit' })} · All monetary values in JMD.`);
            } catch (err) {
                message(err.message, true);
            }
        }

        $('period-preset').addEventListener('change', applyPreset);
        $('period-apply').addEventListener('click', () => {
            if (!$('period-from').value || !$('period-to').value) return message('Choose both dates first.', true);
            load();
        });
        document.querySelectorAll('[data-export]').forEach(link => link.addEventListener('click', e => {
            e.preventDefault();
            const a = document.createElement('a');
            a.href = `/api/admin/reports/export?type=${link.dataset.export}&from=${$('period-from').value}&to=${$('period-to').value}`;
            a.click();
            setTimeout(load, 1500);   // show it under "Recent downloads"
        }));
        applyPreset();
    }

    // =========================================
    // SETTINGS (admin-settings.html)
    // =========================================
    function settingsPage() {
        let saved = null;
        let me = null;
        let levels = [];

        function fill(settings) {
            $('set-verification').checked = settings.requireFarmerVerification;
            $('set-review').checked = settings.reviewNewListings;
            $('set-maintenance').checked = settings.maintenanceMode;
            $('support-email').value = settings.supportEmail;
            setText('m-status', settings.maintenanceMode ? 'Paused' : 'Open');
            setText('m-status-sub', settings.maintenanceMode ? 'New orders are paused' : 'Taking orders');
        }

        function renderTeam(admins) {
            const full = admins.filter(a => a.accessLevel === 'Full').length;
            setText('m-admins', admins.length);
            setText('m-admins-sub', `${full} with Full access`);
            $('team').innerHTML = admins.map(a => `
                <tr>
                    <td><strong>${escapeHtml(a.name)}</strong>${a.id === me ? ' <span class="subtext">(you)</span>' : ''}</td>
                    <td>${escapeHtml(a.email)}</td>
                    <td>${a.id === me ? escapeHtml(a.accessLevel)
                        : `<select class="team-level" data-level="${a.id}" aria-label="Access level for ${escapeHtml(a.name)}">${levels.map(l => `<option${l === a.accessLevel ? ' selected' : ''}>${l}</option>`).join('')}</select>`}</td>
                    <td>${a.id === me ? '' : `<button type="button" class="danger-btn" data-remove="${a.id}" data-name="${escapeHtml(a.name)}">Remove</button>`}</td>
                </tr>`).join('');
        }

        async function load() {
            try {
                const data = await api('/api/admin/settings');
                saved = data.settings;
                me = data.me;
                levels = data.levels;
                fill(saved);
                renderTeam(data.admins);
                setText('updated-text', data.updated ? `Last changed ${data.updated.when} by ${data.updated.by}.` : 'Changes are saved to the database and apply straight away.');
            } catch (err) {
                message(err.message, true);
            }
        }

        $('settings-form').addEventListener('submit', async e => {
            e.preventDefault();
            $('support-email').classList.remove('invalid');
            const next = {
                requireFarmerVerification: $('set-verification').checked,
                reviewNewListings: $('set-review').checked,
                maintenanceMode: $('set-maintenance').checked,
                supportEmail: $('support-email').value.trim()
            };
            if (next.maintenanceMode && !saved.maintenanceMode &&
                !confirm('Turn on maintenance mode? Buyers won\'t be able to place new orders until you turn it off.')) return;
            try {
                await post('/api/admin/settings', next);
                message('Settings saved. They apply to the whole marketplace now.');
                load();
            } catch (err) {
                message(err.message, true);
                if ((err.fields || []).includes('support-email')) $('support-email').classList.add('invalid');
            }
        });
        $('btn-reset').addEventListener('click', () => { if (saved) fill(saved); message(''); });

        $('team').addEventListener('change', async e => {
            const select = e.target.closest('[data-level]');
            if (!select) return;
            try {
                await post(`/api/admin/team/${select.dataset.level}`, { accessLevel: select.value });
                message('Access level updated.');
            } catch (err) {
                message(err.message, true);
            }
            load();
        });
        $('team').addEventListener('click', async e => {
            const btn = e.target.closest('[data-remove]');
            if (!btn || !confirm(`Remove ${btn.dataset.name}'s admin account? They won't be able to sign in any more.`)) return;
            try {
                await api(`/api/admin/team/${btn.dataset.remove}`, { method: 'DELETE' });
                message(`${btn.dataset.name} was removed.`);
            } catch (err) {
                message(err.message, true);
            }
            load();
        });

        $('team-form').addEventListener('submit', async e => {
            e.preventDefault();
            const ids = ['team-first', 'team-last', 'team-email', 'team-password', 'team-level'];
            ids.forEach(id => $(id).classList.remove('invalid'));
            try {
                await post('/api/admin/team', {
                    firstName: $('team-first').value, lastName: $('team-last').value, email: $('team-email').value,
                    password: $('team-password').value, accessLevel: $('team-level').value
                });
                message(`${$('team-first').value} can now sign in as an admin. Give them their temporary password privately.`);
                ['team-first', 'team-last', 'team-email', 'team-password'].forEach(id => { $(id).value = ''; });
                load();
            } catch (err) {
                message(err.message, true);
                (err.fields || []).forEach(id => { if ($(id)) $(id).classList.add('invalid'); });
            }
        });
        load();
    }

    // =========================================
    // PASSWORD RESET REQUESTS (Overview)
    // =========================================
    async function loadResets() {
        const tbody = $('resets');
        if (!tbody) return;
        try {
            const data = await api('/api/admin/password-resets');
            $('resets-badge').hidden = !data.requests.length;
            $('resets-badge').textContent = `${data.requests.length} waiting`;
            tbody.innerHTML = data.requests.length ? data.requests.map(r => `
                <tr>
                    <td><strong>${escapeHtml(r.name)}</strong><br><span class="subtext">${escapeHtml(r.email)}</span></td>
                    <td>${escapeHtml(r.role)}</td>
                    <td>${escapeHtml(r.phoneOnFile)}</td>
                    <td>${escapeHtml(r.phoneGiven)} ${r.phoneMatches ? '<span class="badge ready">Matches</span>' : '<span class="badge missing">Doesn\'t match</span>'}</td>
                    <td>${escapeHtml(r.requested)}</td>
                    <td>
                        <a href="#" class="action-link" data-reset="${r.id}" data-name="${escapeHtml(r.name)}" data-phone="${escapeHtml(r.phoneOnFile)}">Set temporary password &rarr;</a><br>
                        <a href="#" class="danger-link" style="font-size:0.8rem;" data-dismiss="${r.id}" data-name="${escapeHtml(r.name)}">Dismiss</a>
                    </td>
                </tr>`).join('')
                : '<tr><td colspan="6" class="empty-row">No password reset requests.</td></tr>';
        } catch (err) {
            emptyRow(tbody, 6, err.message);
        }
    }
    if ($('resets')) {
        $('resets').addEventListener('click', async e => {
            const reset = e.target.closest('[data-reset]');
            const dismiss = e.target.closest('[data-dismiss]');
            if (!reset && !dismiss) return;
            e.preventDefault();
            try {
                if (reset) {
                    if (!confirm(`Have you called ${reset.dataset.name} on ${reset.dataset.phone} and checked it's really them?\n\nOK sets a new temporary password and their old password stops working.`)) return;
                    const out = await post(`/api/admin/password-resets/${reset.dataset.reset}/reset`, {});
                    const box = $('temp-password');
                    box.innerHTML = `Temporary password for <strong>${escapeHtml(out.name)}</strong>: <code>${escapeHtml(out.temporaryPassword)}</code><br>
                        Read it to them on the phone${out.phone ? ` (${escapeHtml(out.phone)})` : ''}. It is only shown once. They'll be asked to choose a new password when they sign in.
                        <button type="button" class="btn-secondary" id="temp-done" style="margin-top:10px;">Done, hide it</button>`;
                    box.hidden = false;
                    $('temp-done').addEventListener('click', () => { box.hidden = true; box.innerHTML = ''; });
                } else {
                    if (!confirm(`Dismiss ${dismiss.dataset.name}'s request? Use this if you couldn't confirm who they are.`)) return;
                    await post(`/api/admin/password-resets/${dismiss.dataset.dismiss}/dismiss`, {});
                    message('Request dismissed.');
                }
                loadResets();
            } catch (err) {
                message(err.message, true);
            }
        });
    }

    // =========================================
    // FARMER PAYOUTS (Orders page)
    // =========================================
    let payoutStatus = 'Requested';
    async function loadPayouts() {
        const tbody = $('payout-rows');
        if (!tbody) return;
        try {
            const data = await api(`/api/admin/payouts?status=${payoutStatus}`);
            tbody.innerHTML = data.payouts.length ? data.payouts.map(p => `
                <tr>
                    <td><strong>${escapeHtml(p.reference)}</strong><br><span class="subtext">${escapeHtml(p.farm)} · ${escapeHtml(p.farmer)}</span></td>
                    <td><strong>${money(p.amount)}</strong></td>
                    <td>${p.orders}</td>
                    <td>${escapeHtml(p.bank)}<br><span class="subtext">${escapeHtml(p.phone)}</span></td>
                    <td>${escapeHtml(p.requested)}${p.paid ? `<br><span class="subtext">Paid ${escapeHtml(p.paid)}${p.note ? ` · ${escapeHtml(p.note)}` : ''}</span>` : ''}</td>
                    <td>${p.status === 'Requested'
                        ? `<a href="#" class="action-link" data-send="${p.id}" data-ref="${escapeHtml(p.reference)}" data-amount="${money(p.amount)}">Send with Stripe &rarr;</a><br>
                           <a href="#" class="action-link" style="font-size:0.8rem;" data-pay="${p.id}" data-ref="${escapeHtml(p.reference)}" data-amount="${money(p.amount)}">Mark as paid by hand</a> ·
                           <a href="#" class="danger-link" style="font-size:0.8rem;" data-cancel-payout="${p.id}" data-ref="${escapeHtml(p.reference)}">Cancel</a>`
                        : badge(p.status === 'Paid' ? 'Delivered' : 'Cancelled', { Delivered: ['ready', 'Paid'] })}</td>
                </tr>`).join('')
                : `<tr><td colspan="6" class="empty-row">${payoutStatus === 'Requested' ? 'No payout requests waiting.' : 'No paid payouts yet.'}</td></tr>`;
        } catch (err) {
            emptyRow(tbody, 6, err.message);
        }
    }
    if ($('payout-rows')) {
        document.querySelectorAll('[data-payouts]').forEach(btn => btn.addEventListener('click', () => {
            document.querySelectorAll('[data-payouts]').forEach(b => b.classList.toggle('active', b === btn));
            payoutStatus = btn.dataset.payouts;
            loadPayouts();
        }));
        $('payout-rows').addEventListener('click', async e => {
            const sendBtn = e.target.closest('[data-send]');
            const pay = e.target.closest('[data-pay]');
            const cancel = e.target.closest('[data-cancel-payout]');
            if (!sendBtn && !pay && !cancel) return;
            e.preventDefault();
            try {
                if (sendBtn) {
                    if (!confirm(`Send ${sendBtn.dataset.amount} for ${sendBtn.dataset.ref} to the farmer's Stripe account?`)) return;
                    sendBtn.textContent = 'Sending…';
                    await post(`/api/admin/payouts/${sendBtn.dataset.send}/send`, {});
                    message(`${sendBtn.dataset.ref} was sent through Stripe and marked as paid.`);
                } else if (pay) {
                    if (!confirm(`Only use this if you paid the farmer outside Stripe.\n\nHave you sent ${pay.dataset.amount} for ${pay.dataset.ref}? The farmer will see it as paid.`)) return;
                    await post(`/api/admin/payouts/${pay.dataset.pay}/paid`, {});
                    message(`${pay.dataset.ref} marked as paid.`);
                } else {
                    if (!confirm(`Cancel ${cancel.dataset.ref}? Its orders go back to the farmer's available balance.`)) return;
                    await post(`/api/admin/payouts/${cancel.dataset.cancelPayout}/cancel`, {});
                    message(`${cancel.dataset.ref} was cancelled.`);
                }
                loadPayouts();
            } catch (err) {
                message(err.message, true);
                loadPayouts();
            }
        });
        loadPayouts();
    }

    // =========================================
    // COMMUNITY (admin-community.html): reported messages, suspensions and bans
    // =========================================
    function communityPage() {
        let reportStatus = 'Open';
        let reports = [];
        let accountStatus = '';
        let accounts = [];
        let counts = {};

        const STATUS_BADGES = { Active: ['ready', 'Active'], Suspended: ['review', 'Suspended'], Banned: ['banned', 'Banned'] };
        const statusBadge = st => badge(st, STATUS_BADGES);

        // The warn / suspend / ban / reinstate form for one account
        function accountForm(person, onDone) {
            const restricted = person.status !== 'Active';
            const wrap = document.createElement('form');
            wrap.className = 'account-form';
            wrap.noValidate = true;
            wrap.innerHTML = `
                <div class="row">
                    <select name="action">
                        ${restricted ? '<option value="reinstate">Reinstate (let them use the site again)</option>' : ''}
                        <option value="warn">Warn (they see it under the bell)</option>
                        <option value="suspend">Suspend for a number of days</option>
                        <option value="ban">Ban permanently</option>
                    </select>
                    <select name="days" hidden>
                        <option value="1">1 day</option><option value="3">3 days</option><option value="7" selected>7 days</option>
                        <option value="14">14 days</option><option value="30">30 days</option><option value="90">90 days</option>
                    </select>
                </div>
                <textarea name="reason" maxlength="500" placeholder="Reason (the person sees this). For example: Rude messages to a buyer."></textarea>
                <div><button type="submit" class="btn-primary">Save</button></div>`;
            const action = wrap.elements.action;
            const days = wrap.elements.days;
            action.addEventListener('change', () => { days.hidden = action.value !== 'suspend'; });
            wrap.addEventListener('submit', async e => {
                e.preventDefault();
                wrap.elements.reason.classList.remove('invalid');
                const label = { warn: 'warn', suspend: `suspend for ${days.value} day(s)`, ban: 'permanently ban', reinstate: 'reinstate' }[action.value];
                if (!confirm(`${label.charAt(0).toUpperCase() + label.slice(1)} ${person.name}?`)) return;
                try {
                    const out = await post(`/api/admin/users/${person.id}/restrict`, {
                        action: action.value, days: Number(days.value), reason: wrap.elements.reason.value
                    });
                    message(out.message);
                    if (onDone) onDone();
                } catch (err) {
                    message(err.message, true);
                    if ((err.fields || []).includes('reason')) wrap.elements.reason.classList.add('invalid');
                }
            });
            return wrap;
        }

        // ---- Reported messages ----
        async function loadReports() {
            const tbody = $('report-rows');
            try {
                const data = await api(`/api/admin/moderation?status=${encodeURIComponent(reportStatus)}`);
                reports = data.reports;
                counts = { ...counts, ...data.counts };
                setText('m-open', data.counts.Open);
                setText('m-removed', data.counts.Removed);
                tbody.innerHTML = reports.length ? reports.map(r => `
                    <tr data-id="${r.id}">
                        <td><div class="msg-excerpt">“${escapeHtml(r.message.body.length > 140 ? `${r.message.body.slice(0, 140)}…` : r.message.body)}”</div>
                            <span class="subtext">to ${escapeHtml(r.receiver.name)} · ${escapeHtml(r.message.sent)}</span></td>
                        <td><strong>${escapeHtml(r.sender.name)}</strong><br><span class="subtext">${escapeHtml(r.sender.role)}${r.sender.farm ? ` · ${escapeHtml(r.sender.farm)}` : ''}</span>
                            ${r.sender.reports > 1 ? `<br><span class="badge missing">${r.sender.reports} reported messages</span>` : ''}
                            ${r.sender.status !== 'Active' ? `<br>${statusBadge(r.sender.status)}` : ''}</td>
                        <td>${escapeHtml(r.reason)}${r.note ? `<br><span class="subtext">“${escapeHtml(r.note)}”</span>` : ''}<br><span class="subtext">${escapeHtml(r.reporter)}</span></td>
                        <td>${escapeHtml(r.reported)}</td>
                        <td><a href="#" class="action-link" data-review="${r.id}">Review &rarr;</a></td>
                    </tr>`).join('')
                    : `<tr><td colspan="5" class="empty-row">${reportStatus === 'Open' ? 'No messages waiting for review. 🎉' : 'Nothing here yet.'}</td></tr>`;
            } catch (err) {
                emptyRow(tbody, 5, err.message);
            }
        }

        async function openReview(id) {
            const r = reports.find(x => x.id === Number(id));
            if (!r) return;
            selectRow($('report-rows'), r.id);
            const panel = $('review');
            panel.hidden = false;
            setText('r-label', `REPORT · ${r.reason.toUpperCase()} · ${r.reporter.toUpperCase()}`);
            setText('r-title', `Chat between ${r.receiver.role === 'Buyer' ? r.receiver.name : r.sender.name} (buyer) and ${r.receiver.role === 'Farmer' ? r.receiver.name : r.sender.name} (farmer)`);
            $('r-thread').innerHTML = '<p class="subtext">Loading the conversation…</p>';
            try {
                const chat = await api(`/api/admin/conversations/${r.message.conversationId}`);
                $('r-thread').innerHTML = chat.messages.map(m => `
                    <div class="cr-msg ${m.from === 'Farmer' ? 'farmer' : ''}${m.id === r.message.id ? ' target' : ''}${m.removed ? ' removed' : ''}" id="cr-${m.id}">
                        ${escapeHtml(m.body)}
                        <small>${escapeHtml(m.from === 'Farmer' ? chat.farmer : chat.buyer)} · ${escapeHtml(m.when)}${m.removed ? ' · removed' : ''}${m.reports ? ` · reported` : ''}</small>
                    </div>`).join('');
                const target = $(`cr-${r.message.id}`);
                if (target) target.scrollIntoView({ block: 'center' });
            } catch (err) {
                $('r-thread').innerHTML = `<p class="subtext">${escapeHtml(err.message)}</p>`;
            }
            const actions = $('r-message-actions');
            actions.innerHTML = r.status === 'Open'
                ? '<button type="button" class="btn-primary" data-act="remove">Remove message</button><button type="button" class="btn-secondary" data-act="dismiss">Dismiss report (message is fine)</button>'
                : r.status === 'Removed' ? '<button type="button" class="btn-secondary" data-act="restore">Put the message back</button>' : '';
            actions.onclick = async e => {
                const btn = e.target.closest('[data-act]');
                if (!btn) return;
                const act = btn.dataset.act;
                if (act === 'remove' && !confirm('Remove this message? Both people will see "This message was removed by Agri Connect".')) return;
                try {
                    await post(`/api/admin/moderation/${r.id}/${act}`, {});
                    message(act === 'remove' ? 'Message removed.' : act === 'dismiss' ? 'Report dismissed.' : 'Message put back.');
                    panel.hidden = true;
                    loadReports();
                } catch (err) {
                    message(err.message, true);
                }
            };
            setText('r-account-title', `Action on ${r.sender.name}'s account (${r.sender.role.toLowerCase()})`);
            const box = $('r-account');
            box.innerHTML = r.sender.status !== 'Active' ? `<p>${statusBadge(r.sender.status)} This account is already ${r.sender.status.toLowerCase()}.</p>` : '';
            box.appendChild(accountForm(r.sender, () => { loadReports(); loadAccounts(); }));
            panel.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }

        // ---- Accounts ----
        let searchTimer;
        async function loadAccounts() {
            const tbody = $('account-rows');
            const q = $('account-search').value.trim();
            try {
                const data = await api(`/api/admin/users?status=${encodeURIComponent(accountStatus)}&q=${encodeURIComponent(q)}`);
                accounts = data.users;
                setText('m-suspended', data.counts.suspended);
                setText('m-banned', data.counts.banned);
                tbody.innerHTML = accounts.length ? accounts.map(u => `
                    <tr data-id="${u.id}">
                        <td><strong>${escapeHtml(u.name)}</strong><br><span class="subtext">${escapeHtml(u.email)}${u.phone ? ` · ${escapeHtml(u.phone)}` : ''}</span></td>
                        <td>${escapeHtml(u.role)}${u.farm ? `<br><span class="subtext">${escapeHtml(u.farm)}</span>` : ''}</td>
                        <td>${statusBadge(u.status)}${u.until ? `<br><span class="subtext">until ${escapeHtml(u.until)}</span>` : ''}</td>
                        <td>${u.reports ? `<span class="badge ${u.reports > 2 ? 'missing' : 'review'}">${u.reports}</span>` : '0'}</td>
                        <td><a href="#" class="action-link" data-manage="${u.id}">Manage &rarr;</a></td>
                    </tr>`).join('')
                    : '<tr><td colspan="5" class="empty-row">No accounts found.</td></tr>';
            } catch (err) {
                emptyRow(tbody, 5, err.message);
            }
        }

        function openAccount(id) {
            const u = accounts.find(x => x.id === Number(id));
            if (!u) return;
            selectRow($('account-rows'), u.id);
            const panel = $('account-panel');
            panel.hidden = false;
            setText('a-label', `${u.role.toUpperCase()} ACCOUNT${u.farm ? ` · ${u.farm.toUpperCase()}` : ''}`);
            setText('a-name', `${u.name} · ${u.email}`);
            $('a-status').innerHTML = `${statusBadge(u.status)} ${u.status === 'Suspended' ? `until ${escapeHtml(u.until)}. ` : ''}${u.reason ? `Reason: ${escapeHtml(u.reason)}` : ''}
                ${u.reports ? ` · ${u.reports} reported message${u.reports === 1 ? '' : 's'}` : ''}`;
            const form = $('a-form');
            form.innerHTML = '';
            form.appendChild(accountForm(u, () => { loadAccounts(); panel.hidden = true; }));
            $('a-history').innerHTML = u.history.length ? u.history.map(h => `
                <li><strong>${escapeHtml(h.action)}</strong>${h.until ? ` until ${escapeHtml(h.until)}` : ''} · ${escapeHtml(h.when)} by ${escapeHtml(h.by)}${h.reason ? `<br>${escapeHtml(h.reason)}` : ''}</li>`).join('')
                : '<li>No warnings, suspensions or bans.</li>';
            panel.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }

        setUpTabs('reports', value => { reportStatus = value; $('review').hidden = true; loadReports(); });
        setUpTabs('accounts', value => { accountStatus = value; $('account-panel').hidden = true; loadAccounts(); });
        $('account-search').addEventListener('input', () => { clearTimeout(searchTimer); searchTimer = setTimeout(loadAccounts, 300); });
        $('report-rows').addEventListener('click', e => {
            const link = e.target.closest('[data-review]');
            if (!link) return;
            e.preventDefault();
            openReview(link.dataset.review);
        });
        $('account-rows').addEventListener('click', e => {
            const link = e.target.closest('[data-manage]');
            if (!link) return;
            e.preventDefault();
            openAccount(link.dataset.manage);
        });
        loadReports();
        loadAccounts();
    }

    if (page === 'overview') { loadOverview(); loadResets(); }
    if (page === 'disputes') disputesPage();
    if (page === 'community') communityPage();
    if (page === 'reports') reportsPage();
    if (page === 'settings') settingsPage();
    if (page === 'farmers') farmersPage();
    if (page === 'listings') listingsPage();
    if (page === 'orders') ordersPage();
})();
