// =========================================
// PAYMENT RESULT (payment-complete.html)
// Stripe sends the buyer back here after paying: payment-complete.html?session_id=cs_test_...
// The server asks Stripe whether the payment really went through before the order
// is sent to the farmer, so this page can't be faked by typing the address.
// =========================================
document.addEventListener('DOMContentLoaded', () => {
    const $ = id => document.getElementById(id);
    const money = n => `J$${Number(n).toLocaleString('en-JM')}`;
    const sessionId = new URLSearchParams(location.search).get('session_id');

    function show({ icon, title, text, ok }) {
        $('pay-icon').textContent = icon;
        $('pay-title').textContent = title;
        $('pay-text').textContent = text;
        $('pay-card').classList.toggle('is-paid', !!ok);
        $('pay-actions').hidden = false;
    }

    let tries = 0;
    async function check() {
        if (!sessionId) {
            show({ icon: '⚠️', title: 'No payment to check', text: 'This page opens after paying for an order. See your orders for their payment status.' });
            return;
        }
        try {
            const res = await fetch(`/api/payments/confirm?session_id=${encodeURIComponent(sessionId)}`);
            const data = await res.json().catch(() => ({}));
            if (res.status === 401) {
                location.href = `Agri Connect - Sign In.html?next=${encodeURIComponent(`payment-complete.html?session_id=${sessionId}`)}`;
                return;
            }
            if (!res.ok) throw new Error(data.error || 'Could not check the payment.');

            if (data.state === 'paid') {
                CartStore.clear();   // the order is paid, so the basket is done
                $('pay-order').textContent = data.number;
                $('pay-total').textContent = money(data.total);
                $('pay-email').textContent = data.email || 'your email';
                $('pay-email').parentElement.hidden = !data.email;
                $('pay-summary').hidden = false;
                $('pay-kicker').textContent = 'PAYMENT RECEIVED';
                show({
                    icon: '✔', ok: true,
                    title: `Order ${data.number} placed!`,
                    text: 'Thank you! Your payment went through and your farmer will confirm the order within 24 hours. The money is held by Agri Connect until your order is delivered.'
                });
            } else if (data.state === 'open' && tries < 5) {
                tries += 1;               // Stripe can take a few seconds to finish
                setTimeout(check, 2000);
            } else if (data.state === 'open') {
                show({ icon: '⏳', title: 'Your payment is still being processed', text: 'We\'ll update your order as soon as Stripe confirms it. You can check its status on My orders.' });
            } else {
                show({ icon: '✖', title: 'This payment didn\'t go through', text: 'Nothing was charged and the order was removed. Your basket still has your items, so you can try again.' });
                $('pay-actions').innerHTML = '<a href="cart.html" class="add-to-cart-btn">Back to my basket</a>';
            }
        } catch (err) {
            show({ icon: '⚠️', title: 'Couldn\'t check your payment', text: err instanceof TypeError ? 'Could not reach the server. Refresh the page to try again.' : err.message });
        }
    }
    check();
});
