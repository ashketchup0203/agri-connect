// =========================================
// CART (kept in this browser) + FAVOURITE PRODUCTS (saved to the account)
// Used by the marketplace, product page, cart page and header.
// The cart only becomes an order in the database when "Place order" is clicked.
// =========================================
const CartStore = (() => {
    const CART_KEY = 'agri-cart';
    const SAVED_KEY = 'agri-saved';

    // Browser storage can be blocked (private windows), so every read/write is protected
    function read(key) {
        try {
            const value = JSON.parse(localStorage.getItem(key));
            return Array.isArray(value) ? value : [];
        } catch (err) {
            return [];
        }
    }

    function write(key, value) {
        try {
            localStorage.setItem(key, JSON.stringify(value));
        } catch (err) {
            /* storage blocked: the cart just won't be remembered */
        }
        document.dispatchEvent(new CustomEvent('cart:change'));
    }

    // Favourites of the signed-in account (filled in by loadSaved)
    const favorites = { signedIn: false, ids: [], loading: null };
    function savedChanged() {
        document.dispatchEvent(new CustomEvent('saved:change'));
    }
    function writeSaved(list) {
        try {
            localStorage.setItem(SAVED_KEY, JSON.stringify(list));
        } catch (err) {
            /* storage blocked */
        }
        savedChanged();
    }

    return {
        // [{ productId, quantity }]
        items() {
            return read(CART_KEY).filter(item =>
                Number.isInteger(item.productId) && Number.isInteger(item.quantity) && item.quantity > 0);
        },

        add(productId, quantity) {
            const items = this.items();
            const existing = items.find(item => item.productId === productId);
            if (existing) existing.quantity += quantity;
            else items.push({ productId, quantity });
            write(CART_KEY, items);
        },

        setQuantity(productId, quantity) {
            const items = this.items().map(item =>
                item.productId === productId ? { ...item, quantity } : item);
            write(CART_KEY, items);
        },

        remove(productId) {
            write(CART_KEY, this.items().filter(item => item.productId !== productId));
        },

        clear() {
            write(CART_KEY, []);
        },

        // Number of different products in the cart (shown as "Cart (3)")
        count() {
            return this.items().length;
        },

        // ---- Favourite products (the heart button) ----
        // Signed in: saved to the account in the database (/api/favorites).
        // Signed out: kept in this browser, then added to the account after signing in.
        isSaved(productId) {
            return this.savedIds().includes(productId);
        },

        savedIds() {
            return favorites.signedIn ? favorites.ids : read(SAVED_KEY);
        },

        toggleSaved(productId) {
            const saved = !this.isSaved(productId);
            if (!favorites.signedIn) {
                const list = read(SAVED_KEY);
                writeSaved(saved ? [...list, productId] : list.filter(id => id !== productId));
                return saved;
            }
            const before = favorites.ids;
            favorites.ids = saved ? [productId, ...before] : before.filter(id => id !== productId);
            savedChanged();
            fetch(`/api/favorites/${productId}`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ saved })
            })
                .then(res => (res.ok ? res.json() : Promise.reject(new Error('not saved'))))
                .then(data => { favorites.ids = data.ids; savedChanged(); })
                .catch(() => { favorites.ids = before; savedChanged(); });   // put it back if it didn't save
            return saved;
        },

        // Call once per page: finds out who is signed in and loads their favourites
        loadSaved() {
            if (favorites.loading) return favorites.loading;
            favorites.loading = fetch('/api/favorites')
                .then(res => (res.ok ? res.json() : { signedIn: false, ids: [] }))
                .then(data => {
                    if (!data.signedIn) return;
                    const fromBrowser = read(SAVED_KEY);
                    const merge = fromBrowser.length
                        ? fetch('/api/favorites', {
                            method: 'POST',
                            headers: { 'Content-Type': 'application/json' },
                            body: JSON.stringify({ ids: fromBrowser })
                        }).then(res => (res.ok ? res.json() : data))
                        : Promise.resolve(data);
                    return merge.then(out => {
                        favorites.signedIn = true;
                        favorites.ids = out.ids || [];
                        if (fromBrowser.length) writeSaved([]);
                    });
                })
                .catch(() => { /* server not running: keep the browser list */ })
                .then(() => savedChanged());
            return favorites.loading;
        }
    };
})();
