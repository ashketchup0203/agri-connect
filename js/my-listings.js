// =========================================
// MY LISTINGS (my-listings.html)
// The farmer's listings from /api/farmer/listings:
// - Current: on the marketplace, waiting for review, or paused
// - Previous: sold out, not approved, or deleted
// Farmers can edit (price, stock, delivery, photo...), pause, put back on sale and delete.
// "Create listing" goes to create-listing.html.
// =========================================
const SIGN_IN_PAGE = 'Agri Connect - Sign In.html';

document.addEventListener('DOMContentLoaded', () => {
    const $ = id => document.getElementById(id);
    const money = amount => `J$${Number(amount).toLocaleString('en-JM', { maximumFractionDigits: 2 })}`;
    const escapeHtml = text => String(text == null ? '' : text).replace(/[&<>"']/g, ch => (
        { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
    const plural = (n, word, many = `${word}s`) => `${n} ${n === 1 ? word : many}`;

    let data = null;
    let tab = 'current';
    let editing = null;

    // ---- Header: sign out ----
    $('sign-out').addEventListener('click', event => {
        event.preventDefault();
        fetch('/api/auth/logout', { method: 'POST' }).finally(() => { window.location.href = 'index.html'; });
    });

    function showMessage(text, isError) {
        const box = $('page-msg');
        box.textContent = text;
        box.className = `msg ${isError ? 'err' : 'ok'}`;
        box.hidden = false;
        box.scrollIntoView({ block: 'nearest' });
    }

    async function send(url, body, isForm) {
        const res = await fetch(url, isForm
            ? { method: 'POST', body }
            : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) });
        if (res.status === 401) {
            window.location.href = `${SIGN_IN_PAGE}?next=my-listings.html`;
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

    // ---- Load ----
    async function load() {
        try {
            const res = await fetch('/api/farmer/listings');
            if (res.status === 401) { window.location.href = `${SIGN_IN_PAGE}?next=my-listings.html`; return; }
            if (res.status === 403) { window.location.href = 'index.html'; return; }   // only farmers have listings
            const body = await res.json().catch(() => ({}));
            if (!res.ok) throw new Error(body.error || 'Something went wrong on our side. Please refresh the page.');
            data = body;
            $('page-error').hidden = true;
            showFarm(data.farm);
            showStats(data.listings);
            render();
            // Opened from "Edit" on the Farmer hub: my-listings.html?edit=12
            const editId = Number(new URLSearchParams(location.search).get('edit'));
            if (editId) {
                history.replaceState(null, '', 'my-listings.html');
                const item = data.listings.find(l => l.id === editId);
                if (item && item.status !== 'Removed') openEdit(item);
            }
        } catch (err) {
            $('page-error').textContent = err instanceof TypeError
                ? 'Could not reach the server. Make sure it is running, then refresh the page.'
                : err.message;
            $('page-error').hidden = false;
        }
    }

    function showFarm(farm) {
        $('ver-farm').textContent = farm.name || 'Your farm';
        $('ver-parish').textContent = farm.parish ? `${farm.parish}, Jamaica` : 'Jamaica';
        $('ver-title').textContent = farm.verified ? 'Verified farmer' : 'Verification pending';
        $('ver-icon').textContent = farm.verified ? '✓' : '◯';
        $('ver-box').classList.toggle('pending', !farm.verified);
    }

    function showStats(list) {
        const live = list.filter(l => l.state === 'Active' || l.state === 'Low stock');
        $('stat-live').textContent = live.length;
        $('stat-live-sub').textContent = `${plural(list.filter(l => l.current).length, 'current listing')} in total`;
        $('stat-review').textContent = list.filter(l => l.state === 'Pending review').length;
        $('stat-low').textContent = list.filter(l => l.state === 'Low stock' || l.state === 'Sold out').length;
        $('stat-sold').textContent = list.reduce((t, l) => t + l.sold, 0).toLocaleString('en-JM');
        const current = list.filter(l => l.current).length;
        $('tab-current').textContent = `Current (${current})`;
        $('tab-previous').textContent = `Previous (${list.length - current})`;
    }

    // ---- Table ----
    function actionsFor(l) {
        const a = [];
        if (l.status === 'Approved' && l.quantity > 0) a.push(`<a href="product.html?id=${l.id}">View</a>`);
        if (l.status !== 'Removed') a.push(`<button type="button" data-edit="${l.id}">${l.state === 'Sold out' ? 'Restock / edit' : 'Edit'}</button>`);
        if (l.status === 'Approved') a.push(`<button type="button" data-pause="${l.id}">Pause</button>`);
        if (l.status === 'Paused') a.push(`<button type="button" data-resume="${l.id}">Put back on sale</button>`);
        if (l.status === 'Removed') a.push(`<button type="button" data-resume="${l.id}">Relist</button>`);
        if (l.status !== 'Removed') a.push(`<button type="button" class="danger" data-delete="${l.id}">Delete</button>`);
        return a.join('');
    }

    function noteFor(l) {
        if (l.state === 'Pending review') return 'Shown on the marketplace once the Agri Connect team approves it.';
        if (l.state === 'Paused') return 'Hidden from buyers until you put it back on sale.';
        if (l.state === 'Not approved') return 'The Agri Connect team didn\'t approve this listing. Edit it and it\'s checked again.';
        if (l.state === 'Deleted') return 'Kept for your order records. Buyers can\'t see it.';
        if (l.state === 'Sold out') return 'Add stock with "Restock / edit" to sell it again.';
        if (l.openOrders) return `${plural(l.openOrders, 'open order')} for this listing.`;
        return '';
    }

    function render() {
        if (!data) return;
        const list = data.listings.filter(l => (tab === 'current') === l.current);
        $('list-title').textContent = tab === 'current' ? 'Current listings' : 'Previous listings';
        $('listings').innerHTML = list.length ? list.map(l => `
            <tr id="listing-${l.id}">
                <td>
                    <div class="lst-name">
                        <img src="${escapeHtml(l.image)}" alt="">
                        <div><b>${escapeHtml(l.name)}</b><span>${escapeHtml(l.subcategory || l.category)} · added ${escapeHtml(l.created)}</span>
                        ${noteFor(l) ? `<div class="lst-note">${escapeHtml(noteFor(l))}</div>` : ''}</div>
                    </div>
                </td>
                <td><b>${money(l.price)}</b> / ${escapeHtml(l.unit)}</td>
                <td>${l.quantity} ${escapeHtml(l.unit)}</td>
                <td>${l.sold} ${escapeHtml(l.unit)}</td>
                <td><span class="pill ${l.state.replace(/\s+/g, '-')}" style="margin-left:0">${escapeHtml(l.state)}</span></td>
                <td><div class="lst-actions">${actionsFor(l)}</div></td>
            </tr>`).join('')
            : `<tr><td colspan="6" class="empty">${tab === 'current'
                ? 'You have no listings on sale right now. <a class="link" href="create-listing.html">Create a listing →</a>'
                : 'No previous listings. Sold-out, not approved and deleted listings show here.'}</td></tr>`;
    }

    document.querySelectorAll('[data-tab]').forEach(btn => btn.addEventListener('click', () => {
        document.querySelectorAll('[data-tab]').forEach(b => b.classList.toggle('on', b === btn));
        tab = btn.dataset.tab;
        render();
    }));

    $('listings').addEventListener('click', async e => {
        const find = attr => {
            const el = e.target.closest(`[${attr}]`);
            return el ? data.listings.find(l => l.id === Number(el.getAttribute(attr))) : null;
        };
        const edit = find('data-edit');
        const pause = find('data-pause');
        const resume = find('data-resume');
        const del = find('data-delete');
        try {
            if (edit) openEdit(edit);
            if (pause) {
                if (!confirm(`Pause "${pause.name}"? Buyers won't see it until you put it back on sale.`)) return;
                await send(`/api/farmer/listings/${pause.id}/pause`);
                showMessage(`"${pause.name}" is paused.`);
                await load();
            }
            if (resume) {
                const out = await send(`/api/farmer/listings/${resume.id}/resume`);
                showMessage(out.status === 'Pending'
                    ? `"${resume.name}" was sent for review. It goes back on the marketplace once it's approved.`
                    : `"${resume.name}" is back on the marketplace.`);
                await load();
            }
            if (del) {
                const warning = del.hasOrders
                    ? `Delete "${del.name}"?\n\nIt has orders, so it's kept in "Previous listings" for your records, but buyers won't see it any more.${del.openOrders ? `\n\nYou still have ${plural(del.openOrders, 'open order')} for it: those orders aren't cancelled.` : ''}`
                    : `Delete "${del.name}"?\n\nIt has never been ordered, so it's removed completely. This can't be undone.`;
                if (!confirm(warning)) return;
                const out = await send(`/api/farmer/listings/${del.id}/delete`);
                showMessage(out.kept ? `"${del.name}" was deleted. It's kept in Previous listings for your records.` : `"${del.name}" was deleted.`);
                await load();
            }
        } catch (err) {
            showMessage(err.message, true);
        }
    });

    // ---- Edit window ----
    function openEdit(l) {
        editing = l;
        $('edit-title').textContent = `Edit "${l.name}"`;
        $('edit-sub').textContent = data.reviewEdits && l.status === 'Approved'
            ? 'Price, stock and delivery changes go live straight away. A new name, description or photo is checked by the Agri Connect team first.'
            : 'Your changes are saved straight away.';
        $('e-name').value = l.name;
        $('e-description').value = l.description;
        $('e-price').value = l.price;
        $('e-unit').innerHTML = (data.units[l.category] || [l.unit]).map(u => `<option${u === l.unit ? ' selected' : ''}>${escapeHtml(u)}</option>`).join('');
        $('e-quantity').value = l.quantity;
        $('e-min').value = l.minOrder || '';
        $('e-min-wrap').hidden = l.category !== 'Crops';
        $('e-pickup').value = l.pickupLocation;
        $('e-delivery').checked = l.delivery;
        $('e-photo-now').src = l.image;
        $('e-photo').value = '';
        $('edit-error').hidden = true;
        document.querySelectorAll('#edit-form .bad').forEach(el => el.classList.remove('bad'));
        $('edit-modal').hidden = false;
        $('e-name').focus();
    }
    function closeEdit() {
        $('edit-modal').hidden = true;
        editing = null;
    }
    $('edit-cancel').addEventListener('click', closeEdit);
    $('edit-modal').addEventListener('click', e => { if (e.target === $('edit-modal')) closeEdit(); });
    document.addEventListener('keydown', e => { if (e.key === 'Escape' && !$('edit-modal').hidden) closeEdit(); });

    $('edit-form').addEventListener('submit', async e => {
        e.preventDefault();
        if (!editing) return;
        const form = new FormData();
        form.append('name', $('e-name').value);
        form.append('description', $('e-description').value);
        form.append('price', $('e-price').value);
        form.append('unit', $('e-unit').value);
        form.append('quantity', $('e-quantity').value);
        form.append('minOrder', editing.category === 'Crops' ? $('e-min').value : '');
        form.append('pickupLocation', $('e-pickup').value);
        form.append('delivery', $('e-delivery').checked ? 'true' : 'false');
        if ($('e-photo').files[0]) form.append('Image', $('e-photo').files[0]);
        const ids = { name: 'e-name', description: 'e-description', price: 'e-price', unit: 'e-unit', quantity: 'e-quantity', minOrder: 'e-min', pickupLocation: 'e-pickup' };
        document.querySelectorAll('#edit-form .bad').forEach(el => el.classList.remove('bad'));
        $('edit-save').disabled = true;
        try {
            const out = await send(`/api/farmer/listings/${editing.id}`, form, true);
            const name = $('e-name').value.trim();
            closeEdit();
            showMessage(out.sentForReview
                ? `"${name}" was saved and sent for review. It's off the marketplace until it's approved.`
                : `"${name}" was saved.`);
            await load();
        } catch (err) {
            $('edit-error').textContent = err.message;
            $('edit-error').hidden = false;
            (err.fields || []).forEach(f => ids[f] && $(ids[f]).classList.add('bad'));
        } finally {
            $('edit-save').disabled = false;
        }
    });

    load();
});
