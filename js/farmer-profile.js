// =========================================
// MY ACCOUNT (farmer-profile.html)
// Loads the signed-in buyer or farmer from /api/account and saves changes:
// personal details, farm details + photo (farmers), and password.
// =========================================
document.addEventListener('DOMContentLoaded', () => {
    const SIGN_IN = 'Agri Connect - Sign In.html';
    const $ = id => document.getElementById(id);
    const escapeHtml = text => String(text == null ? '' : text).replace(/[&<>"']/g, ch => (
        { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
    let account = null;

    // ---------- Tabs ----------
    const navLinks = document.querySelectorAll('.profile-nav a[data-target]');
    const panes = document.querySelectorAll('.profile-pane');
    function openPane(id) {
        navLinks.forEach(l => l.classList.toggle('active', l.dataset.target === id));
        panes.forEach(p => p.classList.toggle('active-pane', p.id === id));
    }
    navLinks.forEach(link => link.addEventListener('click', e => {
        e.preventDefault();
        openPane(link.dataset.target);
        history.replaceState(null, '', `#${link.dataset.target.replace('pane-', '')}`);
    }));

    // ---------- Helpers ----------
    function status(form, text, ok) {
        const box = form.querySelector('.form-status');
        box.textContent = text;
        box.classList.toggle('ok', !!ok);
    }
    function markInvalid(form, fields) {
        form.querySelectorAll('.invalid').forEach(el => el.classList.remove('invalid'));
        (fields || []).forEach(id => { const el = $(id); if (el) el.classList.add('invalid'); });
    }
    async function send(url, body) {
        const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
        const out = await res.json().catch(() => ({}));
        if (res.status === 401) { location.href = `${SIGN_IN}?next=farmer-profile.html`; throw new Error('Signed out'); }
        if (!res.ok) { const err = new Error(out.error || 'Could not save. Please try again.'); err.fields = out.fields; throw err; }
        return out;
    }
    function fillParishes(select, chosen) {
        select.innerHTML = '<option value="">Choose a parish</option>' +
            account.parishes.map(p => `<option${p === chosen ? ' selected' : ''}>${escapeHtml(p)}</option>`).join('');
    }

    // ---------- Show the account ----------
    function render() {
        const a = account;
        const isFarmer = !!a.farmer;
        $('sum-initials').textContent = `${a.firstName.charAt(0)}${a.lastName.charAt(0)}`.toUpperCase();
        $('sum-name').textContent = `${a.firstName} ${a.lastName}`;
        $('sum-email').textContent = a.email;
        $('sum-role').textContent = isFarmer ? 'Farmer' : 'Buyer';
        $('account-kicker').textContent = isFarmer ? 'MY ACCOUNT / FARMER PROFILE' : 'MY ACCOUNT';
        $('account-intro').textContent = isFarmer
            ? 'Manage your personal details, farm information and password.'
            : 'Manage your personal details and password.';

        $('first-name').value = a.firstName;
        $('last-name').value = a.lastName;
        $('email').value = a.email;
        $('phone').value = a.phone || '';
        fillParishes($('parish'), a.parish);

        $('nav-farm').hidden = !isFarmer;
        $('nav-shopping').textContent = isFarmer ? 'Orders & payouts' : 'Orders, delivery & payment';
        $('shopping-buyer').hidden = isFarmer;
        $('shopping-farmer').hidden = !isFarmer;
        if (isFarmer) {
            const f = a.farmer;
            const farm = a.farm || {};
            $('farm-name').value = f.farmName || '';
            $('farm-location').value = farm.location || '';
            fillParishes($('farm-parish'), f.farmParish || a.parish);
            $('farm-bio').value = farm.bio || '';
            $('farm-photo-preview').hidden = !farm.photo;
            if (farm.photo) $('farm-photo-preview').src = farm.photo;
            const publicUrl = `farmer-profile-view.html?id=${f.farmerId}`;
            $('public-link').href = publicUrl;
            $('public-link-2').href = publicUrl;
            $('public-link').hidden = false;
            $('active-listings-grid').innerHTML = a.listings.length
                ? a.listings.map(p => `
                    <a href="product.html?id=${p.id}" class="card-link">
                        <article class="product-card" style="box-shadow: none; border: 1px solid rgba(0,0,0,0.1); height: 100%;">
                            <img src="${escapeHtml(p.image)}" alt="${escapeHtml(p.title)}" style="height: 120px;">
                            <div style="padding: 15px;">
                                <h4 style="font-size: 1rem; margin-bottom: 5px; color: var(--ink-black);">${escapeHtml(p.title)}</h4>
                                <p style="font-size: 0.85rem; font-weight: bold; color: var(--dark-spruce);">J$${Number(p.price).toLocaleString('en-JM')} / ${escapeHtml(p.unit)}</p>
                            </div>
                        </article>
                    </a>`).join('')
                : `<p style="color:#666;">No active listings yet.${a.pendingListings ? ` ${a.pendingListings} waiting for admin review.` : ''} <a href="create-listing.html" class="action-link">Create a listing &rarr;</a></p>`;

            const st = f.verifStatus;
            $('status-title').textContent = st === 'Verified' ? 'Verified farmer' : st === 'Rejected' ? 'Application declined' : 'Verification pending';
            $('status-text').textContent = st === 'Verified'
                ? 'Your farm has been approved. You can publish listings and receive orders.'
                : st === 'Rejected'
                    ? 'Your application was declined, so you can\'t publish listings. Contact support if you think this is a mistake.'
                    : 'An admin is checking your RADA registration. You can publish listings once you\'re verified.';
            $('status-date').textContent = [farm.radaNumber ? `Registration ${farm.radaNumber}` : '', st === 'Verified' && farm.verifiedOn ? `Approved ${farm.verifiedOn}` : '']
                .filter(Boolean).join(' · ');
            $('status-card').classList.toggle('not-verified', st !== 'Verified');
        } else {
            $('status-title').textContent = 'Buyer account';
            $('status-text').textContent = 'Shop from verified Jamaican farmers, track your orders and message farmers about their produce.';
            $('status-date').innerHTML = '<a href="orders.html" class="action-link">My orders &rarr;</a> &nbsp; <a href="messages.html" class="action-link">Messages &rarr;</a>';
        }

        const hash = location.hash.replace('#', '');
        if (hash && $(`pane-${hash}`) && !(hash === 'farm' && !isFarmer)) openPane(`pane-${hash}`);
        $('account').hidden = false;
    }

    async function load() {
        try {
            const res = await fetch('/api/account');
            if (res.status === 401) { location.href = `${SIGN_IN}?next=farmer-profile.html`; return; }
            const data = await res.json().catch(() => ({}));
            if (res.status === 403 && data.redirect) { location.href = data.redirect; return; }
            if (!res.ok) throw new Error(data.error || 'Could not load your account.');
            account = data.account;
            render();
        } catch (err) {
            $('account-error').textContent = err instanceof TypeError ? 'Could not reach the server. Make sure it is running, then refresh the page.' : err.message;
            $('account-error').hidden = false;
        }
    }

    // ---------- Save forms ----------
    $('personal-form').addEventListener('submit', async e => {
        e.preventDefault();
        const form = e.target;
        markInvalid(form);
        try {
            await send('/api/account', {
                firstName: $('first-name').value, lastName: $('last-name').value, email: $('email').value,
                phone: $('phone').value, parish: $('parish').value
            });
            status(form, 'Saved.', true);
            await load();
        } catch (err) {
            status(form, err.message);
            markInvalid(form, err.fields);
        }
    });

    $('farm-form').addEventListener('submit', async e => {
        e.preventDefault();
        const form = e.target;
        markInvalid(form);
        try {
            await send('/api/account/farm', {
                farmName: $('farm-name').value, farmParish: $('farm-parish').value,
                location: $('farm-location').value, bio: $('farm-bio').value
            });
            status(form, 'Farm details saved. They now show on your farm page.', true);
            await load();
        } catch (err) {
            status(form, err.message);
            markInvalid(form, err.fields);
        }
    });

    $('photo-form').addEventListener('submit', async e => {
        e.preventDefault();
        const form = e.target;
        const file = $('farm-photo').files[0];
        if (!file) return status(form, 'Choose a photo first.');
        const data = new FormData();
        data.append('photo', file);
        try {
            const res = await fetch('/api/account/farm-photo', { method: 'POST', body: data });
            const out = await res.json().catch(() => ({}));
            if (!res.ok) throw new Error(out.error || 'Could not upload the photo.');
            status(form, 'Photo uploaded.', true);
            $('farm-photo').value = '';
            await load();
        } catch (err) {
            status(form, err.message);
        }
    });

    $('password-form').addEventListener('submit', async e => {
        e.preventDefault();
        const form = e.target;
        markInvalid(form);
        if ($('new-password').value !== $('confirm-password').value) {
            markInvalid(form, ['confirm-password']);
            return status(form, 'The two new passwords don\'t match.');
        }
        try {
            await send('/api/account/password', { current: $('current-password').value, password: $('new-password').value });
            form.reset();
            status(form, 'Password changed. Use the new one next time you sign in.', true);
        } catch (err) {
            status(form, err.message);
            markInvalid(form, err.fields);
        }
    });

    // ---------- Sign out ----------
    $('sign-out-btn').addEventListener('click', () => {
        fetch('/api/auth/logout', { method: 'POST' }).finally(() => { location.href = 'index.html'; });
    });

    load();
});
