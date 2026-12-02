// =========================================
// SETTINGS (settings.html)
// Works for buyers, farmers and admins. Loads /api/settings and saves:
// password (also used after a temporary password), bell notification
// choices, the farmer's public farm page switch, and download my data.
// =========================================
document.addEventListener('DOMContentLoaded', () => {
    const SIGN_IN = 'Agri Connect - Sign In.html';
    const $ = id => document.getElementById(id);
    let info = null;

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
        if (res.status === 401) { location.href = `${SIGN_IN}?next=settings.html`; throw new Error('Signed out'); }
        if (!res.ok) { const err = new Error(out.error || 'Could not save. Please try again.'); err.fields = out.fields; throw err; }
        return out;
    }

    // ---------- Show the settings ----------
    function render() {
        const { user, settings } = info;
        const isFarmer = !!user.farmerId;
        const isAdmin = user.role === 'Admin';
        $('sum-initials').textContent = `${user.firstName.charAt(0)}${user.lastName.charAt(0)}`.toUpperCase();
        $('sum-name').textContent = `${user.firstName} ${user.lastName}`;
        $('sum-email').textContent = user.email;
        $('sum-role').textContent = isAdmin ? 'Admin' : isFarmer ? 'Farmer' : 'Buyer';

        // Admins don't have the buyer/farmer account page
        $('nav-account').hidden = isAdmin;
        if (isAdmin) document.querySelectorAll('header nav a').forEach(a => {
            if (a.getAttribute('href') === 'overview.html') { a.textContent = 'Admin dashboard'; a.href = 'admin-pages/admin.html'; }
        });

        $('must-change').hidden = !info.mustChangePassword;
        $('current-label').textContent = info.mustChangePassword ? 'Temporary password' : 'Current password';

        $('orders-help').textContent = isFarmer
            ? 'New orders for your farm, and updates on orders you placed.'
            : 'Updates when your orders are confirmed, shipped or delivered.';
        $('notify-orders').checked = settings.notifyOrders;
        $('notify-messages').checked = settings.notifyMessages;
        $('notify-cases').checked = settings.notifyCases;
        $('notify-listings').checked = settings.notifyListings;
        $('row-listings').hidden = !isFarmer;

        $('privacy-form').hidden = !isFarmer;
        $('show-farm-page').checked = settings.showFarmPage;

        const email = info.supportEmail || '';
        $('support-line').textContent = email ? `Questions? Email ${email}` : '';
        $('close-link').href = email
            ? `mailto:${email}?subject=${encodeURIComponent('Close my Agri Connect account')}&body=${encodeURIComponent(`Please close the account for ${user.email}.`)}`
            : 'Agri Connect - Help Center.html';
        $('close-link').innerHTML = email ? `Email ${email} &rarr;` : 'Contact the team from the Help centre &rarr;';

        $('settings').hidden = false;
    }

    async function load() {
        try {
            const res = await fetch('/api/settings');
            if (res.status === 401) { location.href = `${SIGN_IN}?next=settings.html`; return; }
            const out = await res.json().catch(() => ({}));
            if (!res.ok) throw new Error(out.error || 'Could not load your settings.');
            info = out;
            $('settings-error').hidden = true;
            render();
            const hash = location.hash.replace('#', '');
            if (info.mustChangePassword) openPane('pane-security');
            else if (hash && $(`pane-${hash}`)) openPane(`pane-${hash}`);
        } catch (err) {
            $('settings-error').textContent = err instanceof TypeError
                ? 'Could not reach the server. Make sure it is running, then refresh the page.'
                : err.message;
            $('settings-error').hidden = false;
        }
    }

    // ---------- Save ----------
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
            const bar = document.querySelector('.must-change-bar');
            if (bar) bar.remove();
            await load();
        } catch (err) {
            status(form, err.message);
            markInvalid(form, err.fields);
        }
    });

    function currentChoices() {
        return {
            notifyOrders: $('notify-orders').checked,
            notifyMessages: $('notify-messages').checked,
            notifyCases: $('notify-cases').checked,
            notifyListings: $('notify-listings').checked,
            showFarmPage: $('show-farm-page').checked
        };
    }
    async function saveChoices(form, okText) {
        try {
            const out = await send('/api/settings', currentChoices());
            info.settings = out.settings;
            status(form, okText, true);
        } catch (err) {
            status(form, err.message);
        }
    }
    $('notify-form').addEventListener('submit', e => {
        e.preventDefault();
        saveChoices(e.target, 'Saved. Your 🔔 bell now shows only what you chose.');
    });
    $('privacy-form').addEventListener('submit', e => {
        e.preventDefault();
        saveChoices(e.target, $('show-farm-page').checked
            ? 'Saved. Buyers can see your farm page.'
            : 'Saved. Your farm page is now private.');
    });

    // ---------- Sign out ----------
    $('sign-out-btn').addEventListener('click', () => {
        fetch('/api/auth/logout', { method: 'POST' }).finally(() => { location.href = 'index.html'; });
    });

    // Links like settings.html#security from the reminder bar
    window.addEventListener('hashchange', () => {
        const hash = location.hash.replace('#', '');
        if (hash && $(`pane-${hash}`)) openPane(`pane-${hash}`);
    });

    load();
});
