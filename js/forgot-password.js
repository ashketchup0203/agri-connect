// =========================================
// FORGOT PASSWORD (forgot-password.html)
// Sends a reset request. An admin checks who it is by phone and sets a
// temporary password (admin dashboard → Password reset requests).
// =========================================
document.addEventListener('DOMContentLoaded', () => {
    const form = document.getElementById('forgot-form');
    const errorBox = document.getElementById('forgot-error');

    form.addEventListener('submit', async e => {
        e.preventDefault();
        const email = form.elements.email.value.trim();
        const phone = form.elements.phone.value.trim();
        form.querySelectorAll('input').forEach(i => i.classList.remove('auth-invalid'));
        errorBox.hidden = true;

        // Quick checks before asking the server
        const problems = [];
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) problems.push('email');
        if (phone.replace(/\D/g, '').length < 7) problems.push('phone');
        if (problems.length) {
            problems.forEach(name => form.elements[name].classList.add('auth-invalid'));
            errorBox.textContent = 'Enter the email address and phone number on your account.';
            errorBox.hidden = false;
            return;
        }

        const button = form.querySelector('button[type="submit"]');
        button.disabled = true;
        try {
            const res = await fetch('/api/auth/forgot', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ email, phone })
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) throw new Error(data.error || 'Something went wrong. Please try again.');
            document.getElementById('step-request').hidden = true;
            document.getElementById('step-sent').hidden = false;
        } catch (err) {
            errorBox.textContent = err instanceof TypeError ? 'Could not reach the server. Make sure it is running, then try again.' : err.message;
            errorBox.hidden = false;
            button.disabled = false;
        }
    });
});
