/**
 * Square Payment Integration for Adria Cross
 *
 * Prices are decided by the server. The catalog below is a display-only copy
 * so the UI can show names and prices; the server only receives a serviceId.
 */

const SERVICE_CATALOG = Object.freeze({
    'closet-edit': { name: 'The Closet Edit - 2 Hours', price: 395 },
    'wardrobe-overhaul': { name: 'Complete Wardrobe Overhaul', price: 1200 },
    'one-event': { name: 'One-Event Styling', price: 250 },
    'color-analysis': { name: 'Color Analysis', price: 200 },
    'personal-shopping': { name: 'Personal Shopping Experience (3-hour minimum)', price: 450 }
});

window.SERVICE_CATALOG = SERVICE_CATALOG;

const escapePaymentText = (value) => String(value == null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

const formatPrice = (amount) => `$${Number(amount).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/**
 * Make a .payment-modal behave like an accessible dialog:
 * role=dialog, aria-modal, Escape to close, focus trap and focus return.
 * Returns a close() function.
 */
function setupPaymentDialog(modal, { labelledBy, onClose } = {}) {
    const previouslyFocused = document.activeElement;
    const content = modal.querySelector('.payment-modal-content');
    const target = content || modal;

    target.setAttribute('role', 'dialog');
    target.setAttribute('aria-modal', 'true');
    if (labelledBy) target.setAttribute('aria-labelledby', labelledBy);

    const focusableSelector = 'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), iframe, [tabindex]:not([tabindex="-1"])';
    let closed = false;

    const onKeydown = (e) => {
        if (!document.body.contains(modal)) return;
        if (e.key === 'Escape') {
            e.preventDefault();
            close('escape');
            return;
        }
        if (e.key === 'Tab') {
            const focusable = Array.from(modal.querySelectorAll(focusableSelector))
                .filter(el => el.offsetParent !== null);
            if (focusable.length === 0) return;
            const first = focusable[0];
            const last = focusable[focusable.length - 1];
            if (e.shiftKey && document.activeElement === first) {
                e.preventDefault();
                last.focus();
            } else if (!e.shiftKey && document.activeElement === last) {
                e.preventDefault();
                first.focus();
            }
        }
    };

    function close(reason) {
        if (closed) return;
        closed = true;
        document.removeEventListener('keydown', onKeydown, true);
        modal.remove();
        document.body.style.overflow = '';
        if (previouslyFocused && typeof previouslyFocused.focus === 'function') {
            previouslyFocused.focus();
        }
        if (typeof onClose === 'function') onClose(reason);
    }

    document.addEventListener('keydown', onKeydown, true);
    document.body.style.overflow = 'hidden';

    const closeBtn = modal.querySelector('.payment-close');
    if (closeBtn) closeBtn.addEventListener('click', () => close('button'));
    modal.addEventListener('click', (e) => {
        if (e.target === modal) close('backdrop');
    });

    return close;
}

class SquarePayment {
    constructor() {
        this.payments = null;
        this.card = null;
        this.initialized = false;
    }

    /**
     * Initialize the Square Web Payments SDK
     */
    async init() {
        try {
            const configRes = await fetch('/api/square/config');
            if (!configRes.ok) {
                console.warn('Square not configured');
                return false;
            }

            const config = await configRes.json();

            if (!window.Square) {
                await this.loadSquareScript(config.environment);
            }

            this.payments = window.Square.payments(config.applicationId, config.locationId);
            this.initialized = true;

            return true;
        } catch (err) {
            console.error('Failed to initialize Square:', err);
            return false;
        }
    }

    /**
     * Dynamically load the Square Web Payments SDK
     */
    loadSquareScript(environment) {
        return new Promise((resolve, reject) => {
            const script = document.createElement('script');
            script.src = environment === 'production'
                ? 'https://web.squarecdn.com/v1/square.js'
                : 'https://sandbox.web.squarecdn.com/v1/square.js';
            script.onload = resolve;
            script.onerror = reject;
            document.head.appendChild(script);
        });
    }

    /**
     * Attach card input to a container element
     * @param {string} containerId - The ID of the container element
     */
    async attachCard(containerId) {
        if (!this.initialized) {
            const success = await this.init();
            if (!success) return null;
        }

        try {
            this.card = await this.payments.card();
            await this.card.attach(`#${containerId}`);
            return this.card;
        } catch (err) {
            console.error('Failed to attach card:', err);
            return null;
        }
    }

    /**
     * Process a card payment. The server decides the amount from serviceId.
     * @param {string} serviceId - Catalog id (e.g. 'closet-edit')
     * @param {string} customerEmail - Customer's email
     */
    async processPayment(serviceId, customerEmail) {
        if (!this.card) {
            throw new Error('Card not attached');
        }

        const tokenResult = await this.card.tokenize();

        if (tokenResult.status !== 'OK') {
            throw new Error(tokenResult.errors?.[0]?.message || 'Card tokenization failed');
        }

        const response = await fetch('/api/payments/create', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                sourceId: tokenResult.token,
                serviceId: serviceId,
                customerEmail: customerEmail
            })
        });

        let result = {};
        try {
            result = await response.json();
        } catch (err) {
            // non-JSON response
        }

        if (!response.ok) {
            throw new Error(result.error || 'Payment failed');
        }

        return result;
    }

    /**
     * Card checkout modal (Square Web Payments SDK).
     * @param {Object} options - { serviceId, onSuccess, onError }
     */
    createPaymentModal(options = {}) {
        const {
            serviceId,
            onSuccess = () => { },
            onError = () => { }
        } = options;

        const service = SERVICE_CATALOG[serviceId];
        if (!service) {
            throw new Error(`Unknown service: ${serviceId}`);
        }
        const priceLabel = formatPrice(service.price);
        const name = escapePaymentText(service.name);

        const modal = document.createElement('div');
        modal.id = 'payment-modal';
        modal.className = 'payment-modal';
        modal.innerHTML = `
            <div class="payment-modal-content">
                <button type="button" class="payment-close" aria-label="Close checkout">&times;</button>
                <div class="payment-header">
                    <h2 id="payment-modal-title">Secure Checkout</h2>
                </div>

                <form id="payment-form" novalidate>
                    <div class="payment-section">
                        <h3>Order Summary</h3>
                        <div class="order-items">
                            <div class="order-item">
                                <span class="item-name">${name}</span>
                                <span class="item-price">${priceLabel}</span>
                            </div>
                        </div>
                        <div class="order-total">
                            <span>Total</span>
                            <span class="total-amount">${priceLabel}</span>
                        </div>
                    </div>

                    <div class="payment-section">
                        <h3>Your Information</h3>
                        <div class="payment-field">
                            <label for="payment-email">Email Address *</label>
                            <input type="email" id="payment-email" name="email" required autocomplete="email" placeholder="you@example.com">
                        </div>
                        <div class="payment-field">
                            <span id="card-label" style="display:block; font-weight:600; color:#333; margin-bottom:0.6rem;">Card Details *</span>
                            <div id="card-container" role="group" aria-labelledby="card-label"></div>
                        </div>
                        <div class="payment-security">
                            <span class="security-icon" aria-hidden="true">🔒</span>
                            <span>Your payment information is secure and encrypted</span>
                        </div>
                    </div>

                    <div class="payment-actions">
                        <button type="submit" id="payment-submit" class="payment-btn-primary">Pay ${priceLabel}</button>
                    </div>

                    <div id="payment-status" class="payment-status" role="status" aria-live="polite"></div>
                </form>
            </div>
        `;

        document.body.appendChild(modal);
        this.addPaymentStyles();
        setupPaymentDialog(modal, { labelledBy: 'payment-modal-title' });

        const form = modal.querySelector('#payment-form');
        const submitBtn = modal.querySelector('#payment-submit');
        const statusEl = modal.querySelector('#payment-status');
        const emailInput = modal.querySelector('#payment-email');

        this.attachCard('card-container');
        setTimeout(() => emailInput.focus(), 50);

        form.addEventListener('submit', async (e) => {
            e.preventDefault();
            const email = emailInput.value.trim();

            statusEl.textContent = '';
            statusEl.className = 'payment-status';

            if (!email || (window.validateEmail && !window.validateEmail(email))) {
                statusEl.textContent = 'Please enter a valid email address.';
                statusEl.className = 'payment-status error';
                statusEl.style.display = 'block';
                emailInput.focus();
                return;
            }

            submitBtn.disabled = true;
            submitBtn.textContent = 'Processing...';

            try {
                const result = await this.processPayment(serviceId, email);
                statusEl.textContent = result.message || 'Payment successful.';
                statusEl.className = 'payment-status success';
                statusEl.style.display = 'block';
                onSuccess(result);
            } catch (err) {
                statusEl.textContent = err.message || 'Payment failed. Please try again.';
                statusEl.className = 'payment-status error';
                statusEl.style.display = 'block';
                onError(err);
            } finally {
                submitBtn.disabled = false;
                submitBtn.textContent = `Pay ${priceLabel}`;
            }
        });

        return modal;
    }

    /**
     * Add payment modal styles with professional design
     */
    addPaymentStyles() {
        if (document.getElementById('payment-styles')) return;

        const styles = document.createElement('style');
        styles.id = 'payment-styles';
        styles.textContent = `
            .payment-modal {
                display: block;
                position: fixed;
                top: 0;
                left: 0;
                width: 100%;
                height: 100%;
                background: rgba(0, 0, 0, 0.5);
                z-index: 10000;
                animation: fadeIn 0.3s ease;
                overflow-y: auto;
            }

            @keyframes fadeIn {
                from { opacity: 0; }
                to { opacity: 1; }
            }

            .payment-modal-content {
                position: relative;
                max-width: 650px;
                margin: 40px auto;
                background: white;
                border-radius: 16px;
                padding: 2.5rem;
                box-shadow: 0 20px 60px rgba(0, 0, 0, 0.3);
                animation: slideUp 0.3s ease;
            }

            @keyframes slideUp {
                from { transform: translateY(20px); opacity: 0; }
                to { transform: translateY(0); opacity: 1; }
            }

            .payment-close {
                position: absolute;
                top: 1.5rem;
                right: 1.5rem;
                font-size: 1.8rem;
                line-height: 1;
                cursor: pointer;
                color: #555;
                transition: color 0.3s;
                border: none;
                background: none;
                padding: 0;
            }

            .payment-close:hover {
                color: #333;
            }

            .payment-close:focus-visible,
            .payment-modal button:focus-visible,
            .payment-modal input:focus-visible {
                outline: 2px solid #8a6a2f;
                outline-offset: 2px;
            }

            .payment-header {
                margin-bottom: 2rem;
                border-bottom: 1px solid #eee;
                padding-bottom: 1.5rem;
            }

            .payment-header h2 {
                color: #8a6a2f;
                margin: 0 0 1.5rem 0;
                font-family: 'Montserrat', sans-serif;
                font-size: 1.8rem;
            }

            .payment-steps {
                display: flex;
                align-items: center;
                justify-content: space-between;
                max-width: 400px;
            }

            .payment-step {
                display: flex;
                flex-direction: column;
                align-items: center;
                flex: 0 0 auto;
            }

            .step-number {
                width: 40px;
                height: 40px;
                background: #f0f0f0;
                border: 2px solid #ddd;
                border-radius: 50%;
                display: flex;
                align-items: center;
                justify-content: center;
                font-weight: 700;
                color: #999;
                margin-bottom: 0.5rem;
                transition: all 0.3s;
            }

            .payment-step.active .step-number {
                background: #8a6a2f;
                color: white;
                border-color: #8a6a2f;
                box-shadow: 0 4px 12px rgba(193, 154, 93, 0.3);
            }

            .payment-step.completed .step-number {
                background: #4caf50;
                color: white;
                border-color: #4caf50;
            }

            .step-label {
                font-size: 0.75rem;
                color: #6b6b6b;
                font-weight: 600;
                text-transform: uppercase;
                transition: color 0.3s;
            }

            .payment-step.active .step-label {
                color: #8a6a2f;
            }

            .payment-step.completed .step-label {
                color: #4caf50;
            }

            .payment-step-line {
                flex: 1;
                height: 2px;
                background: #ddd;
                margin: 0 1rem;
                margin-bottom: 2.5rem;
            }

            .payment-step-content {
                display: none;
                animation: fadeIn 0.3s ease;
            }

            .payment-step-content.active {
                display: block;
            }

            .payment-section {
                margin-bottom: 2rem;
            }

            .payment-section h3 {
                font-size: 1.1rem;
                color: #333;
                margin: 0 0 1.5rem 0;
                font-weight: 600;
            }

            .order-items {
                background: #f9f9f9;
                border-radius: 12px;
                padding: 1.5rem;
                margin-bottom: 1.5rem;
            }

            .order-item {
                display: flex;
                justify-content: space-between;
                align-items: center;
                padding-bottom: 1rem;
                border-bottom: 1px solid #eee;
            }

            .order-item:last-child {
                border-bottom: none;
                padding-bottom: 0;
            }

            .item-name {
                font-weight: 500;
                color: #333;
            }

            .item-price {
                font-weight: 600;
                color: #8a6a2f;
            }

            .order-total {
                display: flex;
                justify-content: space-between;
                align-items: center;
                padding: 1rem 1.5rem;
                background: linear-gradient(135deg, #f5f0e8 0%, #faf8f5 100%);
                border-radius: 12px;
                font-weight: 600;
            }

            .total-amount {
                color: #8a6a2f;
                font-size: 1.3rem;
            }

            .payment-field {
                margin-bottom: 1.5rem;
            }

            .payment-field label {
                display: block;
                font-weight: 600;
                color: #333;
                margin-bottom: 0.6rem;
                font-size: 0.95rem;
            }

            .payment-field input {
                width: 100%;
                padding: 0.9rem 1rem;
                border: 1.5px solid #ddd;
                border-radius: 8px;
                font-size: 1rem;
                font-family: inherit;
                transition: all 0.3s;
                box-sizing: border-box;
            }

            .payment-field input:focus {
                outline: none;
                border-color: #8a6a2f;
                box-shadow: 0 0 0 3px rgba(193, 154, 93, 0.1);
                background: #fafafa;
            }

            .payment-field input::placeholder {
                color: #bbb;
            }

            .payment-row {
                display: grid;
                grid-template-columns: 1fr 1fr;
                gap: 1rem;
            }

            #card-container {
                min-height: 56px;
                padding: 0.9rem 1rem;
                border: 1.5px solid #ddd;
                border-radius: 8px;
                background: white;
                transition: all 0.3s;
            }

            #card-container:focus-within {
                border-color: #8a6a2f;
                box-shadow: 0 0 0 3px rgba(193, 154, 93, 0.1);
            }

            .payment-security {
                display: flex;
                align-items: center;
                gap: 0.8rem;
                padding: 1rem;
                background: #f0f9ff;
                border-radius: 8px;
                margin-top: 1rem;
                font-size: 0.9rem;
                color: #0066cc;
            }

            .security-icon {
                font-size: 1.2rem;
            }

            .payment-actions {
                display: flex;
                gap: 1rem;
                margin-top: 2.5rem;
                padding-top: 1.5rem;
                border-top: 1px solid #eee;
            }

            .payment-btn-primary,
            .payment-btn-secondary {
                padding: 1rem 2rem;
                border-radius: 8px;
                font-weight: 700;
                font-size: 1rem;
                cursor: pointer;
                transition: all 0.3s ease;
                border: none;
                font-family: inherit;
            }

            .payment-btn-primary {
                background: linear-gradient(135deg, #8a6a2f 0%, #7a5c28 100%);
                color: white;
                flex: 1;
            }

            .payment-btn-primary:hover:not(:disabled) {
                transform: translateY(-2px);
                box-shadow: 0 8px 20px rgba(193, 154, 93, 0.3);
            }

            .payment-btn-primary:disabled {
                opacity: 0.6;
                cursor: not-allowed;
            }

            .payment-btn-secondary {
                background: white;
                color: #666;
                border: 1.5px solid #ddd;
                flex: 0 0 auto;
            }

            .payment-btn-secondary:hover {
                background: #f5f5f5;
                border-color: #999;
            }

            .payment-status:empty {
                display: none !important;
            }

            .payment-status {
                margin-top: 1.5rem;
                padding: 1rem;
                border-radius: 8px;
                text-align: center;
                font-weight: 600;
                display: none;
            }

            .payment-status.success {
                background: #d4edda;
                color: #155724;
                border: 1px solid #c3e6cb;
            }

            .payment-status.error {
                background: #f8d7da;
                color: #721c24;
                border: 1px solid #f5c6cb;
            }

            @media (max-width: 600px) {
                .payment-modal-content {
                    margin: 20px 1rem;
                    padding: 1.5rem;
                }

                .payment-header h2 {
                    font-size: 1.5rem;
                }

                .payment-steps {
                    max-width: 100%;
                }

                .payment-step-line {
                    height: 1px;
                    margin: 0 0.5rem;
                    margin-bottom: 2.5rem;
                }

                .step-number {
                    width: 32px;
                    height: 32px;
                    font-size: 0.9rem;
                }

                .step-label {
                    font-size: 0.65rem;
                }

                .payment-row {
                    grid-template-columns: 1fr;
                }

                .payment-actions {
                    flex-direction: column-reverse;
                }

                .payment-btn-primary,
                .payment-btn-secondary {
                    width: 100%;
                }
            }
        `;
        document.head.appendChild(styles);
    }

    /**
     * Checkout entry point: collect name + email, then either create a
     * hosted checkout link (existing account) and redirect the browser to it,
     * or send the visitor to registration first.
     */
    showCheckoutModal(serviceId, prefill = {}) {
        const service = SERVICE_CATALOG[serviceId];
        if (!service) {
            console.error('Unknown service:', serviceId);
            return;
        }

        const existing = document.getElementById('email-check-modal');
        if (existing) existing.remove();

        const priceLabel = formatPrice(service.price);
        const modal = document.createElement('div');
        modal.id = 'email-check-modal';
        modal.className = 'payment-modal';
        modal.innerHTML = `
            <div class="payment-modal-content" style="max-width: 500px;">
                <button type="button" class="payment-close" aria-label="Close checkout">&times;</button>
                <div class="payment-header">
                    <h2 id="email-check-title">Before We Continue</h2>
                </div>
                <form id="email-check-form" novalidate>
                    <div class="payment-section">
                        <div class="order-items" style="margin-bottom: 1.25rem;">
                            <div class="order-item">
                                <span class="item-name">${escapePaymentText(service.name)}</span>
                                <span class="item-price">${priceLabel}</span>
                            </div>
                        </div>
                        <p style="margin-bottom: 1rem;">Enter your details to continue to secure checkout.</p>
                        <div class="payment-field">
                            <label for="check-name">Full Name *</label>
                            <input type="text" id="check-name" name="name" required autocomplete="name" placeholder="Your name">
                        </div>
                        <div class="payment-field">
                            <label for="check-email">Email Address *</label>
                            <input type="email" id="check-email" name="email" required
                                   placeholder="you@example.com" autocomplete="email">
                        </div>
                    </div>
                    <div class="payment-actions">
                        <button type="submit" class="payment-btn-primary">Continue to Checkout</button>
                    </div>
                    <div id="email-check-status" class="payment-status" role="status" aria-live="polite"></div>
                </form>
            </div>
        `;

        document.body.appendChild(modal);
        this.addPaymentStyles();
        const close = setupPaymentDialog(modal, { labelledBy: 'email-check-title' });

        const form = modal.querySelector('#email-check-form');
        const statusEl = modal.querySelector('#email-check-status');
        const nameInput = modal.querySelector('#check-name');
        const emailInput = modal.querySelector('#check-email');
        const btn = form.querySelector('button[type="submit"]');

        if (prefill.email) emailInput.value = prefill.email;
        if (prefill.name) nameInput.value = prefill.name;

        const showError = (message) => {
            statusEl.textContent = message;
            statusEl.className = 'payment-status error';
            statusEl.style.display = 'block';
        };

        form.addEventListener('submit', async (e) => {
            e.preventDefault();
            const name = nameInput.value.trim();
            const email = emailInput.value.trim();

            if (!name) {
                showError('Please enter your name.');
                nameInput.focus();
                return;
            }
            if (!email || (window.validateEmail && !window.validateEmail(email))) {
                showError('Please enter a valid email address.');
                emailInput.focus();
                return;
            }

            btn.disabled = true;
            btn.textContent = 'Checking...';
            statusEl.textContent = '';
            statusEl.style.display = 'none';

            try {
                const response = await fetch('/api/check-email-exists', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ email })
                });
                const data = await response.json().catch(() => ({}));

                if (!response.ok) {
                    throw new Error(data.error || 'Could not verify your email. Please try again.');
                }

                if (!data.exists) {
                    // No account yet - register first, then come back to checkout.
                    // URLSearchParams handles the encoding (no manual encodeURIComponent).
                    const params = new URLSearchParams({
                        tab: 'register',
                        redirect: '/services.html',
                        purchase: JSON.stringify({ serviceId, email, name })
                    });
                    window.location.href = `/login.html?${params.toString()}`;
                    return;
                }

                btn.textContent = 'Creating secure checkout...';
                const checkoutResponse = await fetch('/api/payments/checkout', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        serviceId,
                        customerEmail: email,
                        customerName: name
                    })
                });
                const checkout = await checkoutResponse.json().catch(() => ({}));

                if (checkoutResponse.ok && checkout.success && checkout.checkoutUrl) {
                    let url = null;
                    try {
                        url = new URL(checkout.checkoutUrl, window.location.origin);
                    } catch (err) {
                        url = null;
                    }
                    if (!url || (url.protocol !== 'https:' && url.origin !== window.location.origin)) {
                        throw new Error('Received an invalid checkout link. Please contact adria@adriacrossedit.com.');
                    }
                    btn.textContent = 'Redirecting to checkout...';
                    window.location.href = url.href;
                    return;
                }

                throw new Error(checkout.error || 'We could not start checkout. Please try again or email adria@adriacrossedit.com.');
            } catch (err) {
                showError(err.message || 'Something went wrong. Please try again.');
                btn.disabled = false;
                btn.textContent = 'Continue to Checkout';
            }
        });

        setTimeout(() => (prefill.name ? emailInput : nameInput).focus(), 50);
        return close;
    }
}

// Create global instance
window.squarePayment = new SquarePayment();

/**
 * Open checkout for a service from the catalog, e.g. openPaymentModal('closet-edit').
 */
function openPaymentModal(serviceId, prefill) {
    if (!SERVICE_CATALOG[serviceId]) {
        console.error('Unknown service id:', serviceId);
        return;
    }
    window.squarePayment.showCheckoutModal(serviceId, prefill || {});
}

window.openPaymentModal = openPaymentModal;

// Resume checkout after registration: /services.html?checkout=<serviceId>
document.addEventListener('DOMContentLoaded', () => {
    const params = new URLSearchParams(window.location.search);
    const serviceId = params.get('checkout');
    if (!serviceId || !SERVICE_CATALOG[serviceId]) return;

    let prefill = {};
    try {
        const pending = JSON.parse(sessionStorage.getItem('pendingPurchase') || 'null');
        if (pending && pending.serviceId === serviceId) {
            prefill = { email: pending.email, name: pending.name };
        }
        sessionStorage.removeItem('pendingPurchase');
    } catch (err) {
        // ignore malformed storage
    }
    window.history.replaceState({}, document.title, window.location.pathname);
    openPaymentModal(serviceId, prefill);
});
