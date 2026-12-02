// =========================================
// PUBLIC FARM PAGE (farmer-profile-view.html?id=<farm id>)
// Shows one farm from the database: details, rating and live listings,
// and lets buyers message the farmer (js/chat.js).
// =========================================
document.addEventListener('DOMContentLoaded', async () => {
    const $ = id => document.getElementById(id);
    const escapeHtml = text => String(text == null ? '' : text).replace(/[&<>"']/g, ch => (
        { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
    const price = n => `J$${Number(n).toLocaleString('en-JM')}`;
    const farmId = Number(new URLSearchParams(location.search).get('id'));

    function showMessage(html) {
        $('farm-message').innerHTML = html;
        $('farm-message').hidden = false;
    }

    if (!Number.isInteger(farmId) || farmId <= 0) {
        showMessage('No farm was chosen. <a href="index.html">Browse the marketplace</a> and click a farm name.');
        return;
    }

    try {
        const res = await fetch(`/api/farms/${farmId}`);
        if (res.status === 404) { showMessage('We couldn\'t find that farm. <a href="index.html">Back to the marketplace</a>.'); return; }
        const data = await res.json();
        if (res.status === 403 && data.private) {
            showMessage('This farmer keeps their farm page private. You can still buy their produce on the <a href="index.html">marketplace</a>.');
            return;
        }
        if (!res.ok) throw new Error(data.error || 'Server error');
        const f = data.farm;

        document.title = `${f.name} | Agri Connect`;
        $('farm-name').textContent = f.name;
        $('farm-badge').textContent = f.verified ? '✔ Verified Farmer' : 'Verification pending';
        $('farm-badge').classList.toggle('pending', !f.verified);
        $('farm-location').textContent = `📍 ${[f.location, f.parish].filter(Boolean).join(', ') || 'Jamaica'}`;
        $('farm-bio').textContent = f.bio || `${f.name} sells fresh produce on Agri Connect.`;
        $('farmer-initials').textContent = f.initials;
        $('farmer-name').textContent = f.farmer;
        $('farm-rating').textContent = f.reviews
            ? `★ ${f.rating.toFixed(1)} from ${f.reviews} review${f.reviews === 1 ? '' : 's'}`
            : (f.verified && f.verifiedOn ? `Verified ${f.verifiedOn}` : 'No reviews yet');
        if (f.photo) $('farm-photo').src = f.photo;
        else if (data.products.length) $('farm-photo').src = data.products[0].image;
        $('farm-photo').alt = f.name;

        // Message button: buyers chat; the farm's own farmer gets an edit link instead
        $('message-farmer').hidden = data.isOwner;
        $('edit-farm').hidden = !data.isOwner;
        $('message-farmer').addEventListener('click', () => AgriChat.open({
            farmerId: f.id, farmName: f.name, farmerName: f.farmer, initials: f.initials
        }));

        const heart = (id, title) => {
            const saved = typeof CartStore !== 'undefined' && CartStore.isSaved(id);
            return `<button class="favorite-btn${saved ? ' is-saved' : ''}" data-id="${id}" title="${saved ? 'Remove from' : 'Add to'} favourites" aria-label="Favourite ${escapeHtml(title)}">${saved ? '♥' : '♡'}</button>`;
        };
        $('listings-title').textContent = `Produce from ${f.name}`;
        $('listing-count').textContent = `${data.products.length} active listing${data.products.length === 1 ? '' : 's'}`;
        $('farm-products').innerHTML = data.products.length
            ? data.products.map(p => `
                <a href="product.html?id=${p.id}" class="card-link">
                    <article class="product-card">
                        ${heart(p.id, p.title)}
                        <img src="${escapeHtml(p.image)}" alt="${escapeHtml(p.title)}">
                        <p class="tag">${escapeHtml(p.tag)}</p>
                        <h3>${escapeHtml(p.title)}</h3>
                        <p class="farmer">${escapeHtml(p.farmerFarm)}</p>
                        <p class="price">${price(p.price)}/${escapeHtml(p.unit)}</p>
                        <p class="parish">${escapeHtml(p.parish)}</p>
                    </article>
                </a>`).join('')
            : '<p style="color:#666;">This farm has no listings on the marketplace right now.</p>';

        // Save (heart) buttons, same as the marketplace
        $('farm-products').addEventListener('click', e => {
            const heart = e.target.closest('.favorite-btn');
            if (!heart || typeof CartStore === 'undefined') return;
            e.preventDefault();
            CartStore.toggleSaved(Number(heart.dataset.id));
        });
        document.addEventListener('saved:change', () => {
            $('farm-products').querySelectorAll('.favorite-btn').forEach(btn => {
                const saved = CartStore.isSaved(Number(btn.dataset.id));
                btn.classList.toggle('is-saved', saved);
                btn.textContent = saved ? '♥' : '♡';
                btn.title = saved ? 'Remove from favourites' : 'Add to favourites';
            });
        });
        if (typeof CartStore !== 'undefined') CartStore.loadSaved();

        $('farm-hero').hidden = false;
        $('farm-listings').hidden = false;
    } catch (err) {
        showMessage('Could not reach the server. Make sure it is running, then refresh the page.');
    }
});
