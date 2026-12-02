// =========================================
// REPORT A MESSAGE (used by messages.html and the chat window)
// AgriReport.open(messageId, onDone) shows a small form; the report goes to the
// admins' Community page (admin-pages/admin-community.html).
// =========================================
const AgriReport = (() => {
    let reasons = null;
    const escapeHtml = text => String(text == null ? '' : text).replace(/[&<>"']/g, ch => (
        { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));

    async function loadReasons() {
        if (reasons) return reasons;
        const res = await fetch('/api/messages/report-reasons');
        reasons = (await res.json()).reasons;
        return reasons;
    }

    async function open(messageId, onDone) {
        const list = await loadReasons().catch(() => ['Rude or abusive', 'Something else']);
        const box = document.createElement('div');
        box.className = 'report-modal';
        box.innerHTML = `
            <form class="report-box" novalidate>
                <h3>Report this message</h3>
                <p>The Agri Connect team will look at it and can remove it or suspend the account. The other person isn't told who reported it.</p>
                <label for="report-reason">What's wrong?</label>
                <select id="report-reason" required>
                    <option value="">Choose one</option>
                    ${list.map(r => `<option>${escapeHtml(r)}</option>`).join('')}
                </select>
                <label for="report-note">Anything else we should know? (optional)</label>
                <textarea id="report-note" rows="3" maxlength="500"></textarea>
                <p class="report-error" hidden></p>
                <div class="report-actions">
                    <button type="submit" class="report-send">Send report</button>
                    <button type="button" class="report-cancel">Cancel</button>
                </div>
            </form>`;
        document.body.appendChild(box);
        const form = box.querySelector('form');
        const error = box.querySelector('.report-error');
        const close = () => box.remove();
        box.querySelector('.report-cancel').addEventListener('click', close);
        box.addEventListener('click', e => { if (e.target === box) close(); });
        box.querySelector('select').focus();
        form.addEventListener('submit', async e => {
            e.preventDefault();
            const reason = form.querySelector('select').value;
            if (!reason) {
                error.textContent = 'Choose what\'s wrong first.';
                error.hidden = false;
                return;
            }
            try {
                const res = await fetch(`/api/messages/${messageId}/report`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ reason, note: form.querySelector('textarea').value })
                });
                const out = await res.json().catch(() => ({}));
                if (!res.ok) throw new Error(out.error || 'Could not send the report.');
                form.innerHTML = '<h3>Thanks for telling us</h3><p>Our team will review this message. If someone makes you feel unsafe, you don\'t have to keep chatting.</p><div class="report-actions"><button type="button" class="report-send">Close</button></div>';
                form.querySelector('button').addEventListener('click', close);
                if (onDone) onDone();
            } catch (err) {
                error.textContent = err.message;
                error.hidden = false;
            }
        });
    }

    return { open };
})();
