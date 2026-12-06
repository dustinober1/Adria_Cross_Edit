// Frontend Authentication Handler

(function () {
    'use strict';

    // Google sign-in users who have not accepted the Terms of Service get
    // 403 {error: 'tos_required'} from the API. Send them to the acceptance page.
    const TOS_URL = '/auth/tos-acceptance';

    const redirectToTos = () => {
        if (window.location.pathname.indexOf('/auth/') === 0) return;
        window.location.href = TOS_URL;
    };

    const checkTosRequired = async (response) => {
        if (!response || response.status !== 403) return false;
        try {
            const data = await response.clone().json();
            if (data && data.error === 'tos_required') {
                redirectToTos();
                return true;
            }
        } catch (err) {
            // Not JSON - ignore
        }
        return false;
    };

    window.checkTosRequired = checkTosRequired;

    // Wrap fetch once so every same-origin API call honours tos_required.
    if (window.fetch && !window.fetch.__tosWrapped) {
        const originalFetch = window.fetch.bind(window);
        const wrapped = function (input, init) {
            return originalFetch(input, init).then((response) => {
                try {
                    const url = typeof input === 'string' ? input : (input && input.url) || '';
                    const isApi = url.indexOf('/api/') === 0 || url.indexOf(window.location.origin + '/api/') === 0;
                    if (isApi && response.status === 403) {
                        checkTosRequired(response);
                    }
                } catch (err) {
                    // never break the caller
                }
                return response;
            });
        };
        wrapped.__tosWrapped = true;
        window.fetch = wrapped;
    }
})();

const Auth = {
    state: {
        isAuthenticated: false,
        user: null,
        loading: true
    },

    init: async function () {
        await this.checkStatus();
        this.updateUI();
        this.setupListeners();
    },

    checkStatus: async function () {
        try {
            const response = await fetch('/api/auth/status');
            if (await window.checkTosRequired(response)) {
                this.state.loading = false;
                return this.state;
            }
            const data = await response.json();

            this.state.isAuthenticated = !!data.authenticated;
            this.state.user = data.user || null;
            this.state.loading = false;

            return this.state;
        } catch (error) {
            console.error('Auth check failed:', error);
            this.state.loading = false;
            return this.state;
        }
    },

    updateUI: function () {
        const body = document.body;
        const authLinks = document.querySelectorAll('.auth-link'); // Login/Logout nav items
        const userDisplays = document.querySelectorAll('.auth-user-display'); // "Hi, Adria"
        const loginSections = document.querySelectorAll('.login-required-section');
        const adminElements = document.querySelectorAll('.admin-only');

        if (this.state.isAuthenticated && this.state.user) {
            body.classList.add('is-authenticated');
            body.classList.remove('not-authenticated');

            // Update user display (built with textContent - names are user supplied)
            userDisplays.forEach(el => {
                const name = String(this.state.user.displayName || this.state.user.username || 'Client');
                const link = document.createElement('a');
                link.href = '/member-portal.html';
                link.style.textDecoration = 'none';
                link.style.color = 'inherit';
                link.textContent = `Hi, ${name.split(' ')[0]}`;
                el.replaceChildren(link);
                el.style.display = 'block';
            });

            // Update Auth Links (Change Login to Logout)
            authLinks.forEach(link => {
                if (link.dataset.type === 'login') {
                    link.textContent = 'Logout';
                    link.href = '#logout';
                    link.dataset.action = 'logout';
                }
            });

            loginSections.forEach(el => el.style.display = 'none');

            if (this.state.user.role === 'admin') {
                adminElements.forEach(el => el.style.display = 'block');
            }

        } else {
            body.classList.remove('is-authenticated');
            body.classList.add('not-authenticated');

            userDisplays.forEach(el => el.style.display = 'none');

            authLinks.forEach(link => {
                if (link.dataset.action === 'logout') {
                    link.textContent = 'Login';
                    link.href = '/login.html';
                    link.dataset.type = 'login';
                    delete link.dataset.action;
                }
            });

            loginSections.forEach(el => el.style.display = 'block');
            adminElements.forEach(el => el.style.display = 'none');
        }
    },

    setupListeners: function () {
        document.addEventListener('click', async (e) => {
            if (e.target.closest('[data-action="logout"]')) {
                e.preventDefault();
                await this.logout();
            }
        });

        // Check for login query param (e.g. /?login=failed)
        const urlParams = new URLSearchParams(window.location.search);
        if (urlParams.get('login') === 'failed') {
            this.showToast('Login failed. Please try again.', 'error');
            window.history.replaceState({}, document.title, window.location.pathname);
        } else if (urlParams.get('login') === 'required') {
            this.showToast('Please log in to access that page.', 'info');
        }
    },

    logout: async function () {
        try {
            const response = await fetch('/api/auth/logout', { method: 'POST' });
            if (!response.ok) {
                console.error('Logout request failed:', response.status);
            }
        } catch (error) {
            console.error('Logout failed:', error);
        }
        window.location.href = '/';
    },

    showToast: function (message, type = 'info') {
        const toast = document.createElement('div');
        toast.className = `toast toast-${type}`;
        toast.setAttribute('role', type === 'error' ? 'alert' : 'status');
        toast.style.position = 'fixed';
        toast.style.bottom = '20px';
        toast.style.right = '20px';
        toast.style.padding = '12px 24px';
        toast.style.background = type === 'error' ? '#b91c1c' : '#333';
        toast.style.color = 'white';
        toast.style.borderRadius = '8px';
        toast.style.zIndex = '9999';
        toast.textContent = message;

        document.body.appendChild(toast);
        setTimeout(() => toast.remove(), 4000);
    }
};

window.Auth = Auth;

// Initialize on load
document.addEventListener('DOMContentLoaded', () => {
    Auth.init();
});
