/**
 * Adria Cross - Main JavaScript
 * Centralized script for all common functionality
 */

(function () {
    'use strict';

    // ============================================
    // Helpers
    // ============================================
    const escapeHTML = (value) => String(value == null ? '' : value)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');

    window.escapeHTML = escapeHTML;

    const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

    /**
     * Keep keyboard focus inside a container while it is open.
     * Returns a keydown handler to attach to the container.
     */
    const trapFocus = (container) => (e) => {
        if (e.key !== 'Tab') return;
        const focusable = Array.from(container.querySelectorAll(FOCUSABLE))
            .filter(el => el.offsetParent !== null || el === document.activeElement);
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
    };

    window.trapFocus = trapFocus;

    // ============================================
    // Mobile Navigation Toggle
    // ============================================
    const initMobileNav = () => {
        const navToggle = document.getElementById('navToggle');
        const navMenu = document.getElementById('navMenu');

        if (!navToggle || !navMenu) return;

        navToggle.setAttribute('aria-controls', 'navMenu');
        navToggle.setAttribute('aria-expanded', 'false');

        const setOpen = (open) => {
            navToggle.classList.toggle('active', open);
            navMenu.classList.toggle('active', open);
            navToggle.setAttribute('aria-expanded', open ? 'true' : 'false');
        };

        navToggle.addEventListener('click', () => {
            setOpen(navToggle.getAttribute('aria-expanded') !== 'true');
        });

        // Close menu when a link is clicked
        navMenu.querySelectorAll('a').forEach(link => {
            link.addEventListener('click', () => setOpen(false));
        });

        // Close menu when clicking outside
        document.addEventListener('click', (e) => {
            if (!e.target.closest('.top-nav')) setOpen(false);
        });

        // Keyboard navigation - close on Escape
        document.addEventListener('keydown', (e) => {
            if (e.key === 'Escape' && navMenu.classList.contains('active')) {
                setOpen(false);
                navToggle.focus();
            }
        });
    };

    // ============================================
    // Dark Mode Toggle
    // ============================================
    const initDarkMode = () => {
        const darkModeToggle = document.getElementById('darkModeToggle');
        if (!darkModeToggle) return;

        const prefersDarkScheme = window.matchMedia('(prefers-color-scheme: dark)');
        const currentTheme = localStorage.getItem('theme');

        // Apply initial theme
        if (currentTheme === 'dark' || (!currentTheme && prefersDarkScheme.matches)) {
            document.body.classList.add('dark-mode');
            darkModeToggle.textContent = '☀️';
            darkModeToggle.setAttribute('aria-label', 'Switch to light mode');
        } else {
            darkModeToggle.setAttribute('aria-label', 'Switch to dark mode');
        }

        darkModeToggle.addEventListener('click', () => {
            document.body.classList.toggle('dark-mode');
            const isDark = document.body.classList.contains('dark-mode');
            darkModeToggle.textContent = isDark ? '☀️' : '🌙';
            darkModeToggle.setAttribute('aria-label', isDark ? 'Switch to light mode' : 'Switch to dark mode');
            localStorage.setItem('theme', isDark ? 'dark' : 'light');
        });

        // Listen for system theme changes
        prefersDarkScheme.addEventListener('change', (e) => {
            if (!localStorage.getItem('theme')) {
                if (e.matches) {
                    document.body.classList.add('dark-mode');
                    darkModeToggle.textContent = '☀️';
                } else {
                    document.body.classList.remove('dark-mode');
                    darkModeToggle.textContent = '🌙';
                }
            }
        });
    };

    // ============================================
    // FAQ Accordion
    // ============================================
    const initFaqAccordion = () => {
        const faqQuestions = document.querySelectorAll('.faq-question');
        if (faqQuestions.length === 0) return;

        const setExpanded = (question, expanded) => {
            const answer = question.nextElementSibling;
            const toggle = question.querySelector('.faq-toggle');
            if (answer) answer.classList.toggle('show', expanded);
            if (toggle) toggle.textContent = expanded ? '−' : '+';
            question.setAttribute('aria-expanded', expanded ? 'true' : 'false');
        };

        faqQuestions.forEach(question => {
            if (!question.hasAttribute('aria-expanded')) question.setAttribute('aria-expanded', 'false');

            question.addEventListener('click', () => {
                const isOpen = question.getAttribute('aria-expanded') === 'true';
                faqQuestions.forEach(q => setExpanded(q, false));
                if (!isOpen) setExpanded(question, true);
            });

            // Keyboard support for non-button markup
            if (question.tagName !== 'BUTTON') {
                question.setAttribute('role', 'button');
                question.setAttribute('tabindex', '0');
                question.addEventListener('keydown', (e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        question.click();
                    }
                });
            }
        });
    };

    // ============================================
    // Global Validation Helpers
    // ============================================
    window.validateEmail = (email) => {
        const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
        return emailRegex.test(email);
    };

    // ============================================
    // Notification System
    // ============================================
    const showNotification = (message, type = 'info') => {
        // Remove existing notifications
        const existingNotification = document.querySelector('.site-notification');
        if (existingNotification) {
            existingNotification.remove();
        }

        const notification = document.createElement('div');
        notification.className = `site-notification site-notification--${type}`;
        notification.setAttribute('role', type === 'error' ? 'alert' : 'status');
        notification.setAttribute('aria-live', 'polite');

        const text = document.createElement('span');
        text.textContent = message;
        const closeBtn = document.createElement('button');
        closeBtn.className = 'notification-close';
        closeBtn.type = 'button';
        closeBtn.setAttribute('aria-label', 'Close notification');
        closeBtn.innerHTML = '&times;';
        notification.append(text, closeBtn);

        document.body.appendChild(notification);

        // Add close functionality
        closeBtn.addEventListener('click', () => {
            notification.classList.add('fade-out');
            setTimeout(() => notification.remove(), 300);
        });

        // Auto-remove after 5 seconds
        setTimeout(() => {
            if (notification.parentNode) {
                notification.classList.add('fade-out');
                setTimeout(() => notification.remove(), 300);
            }
        }, 5000);

        // Trigger entrance animation
        requestAnimationFrame(() => {
            notification.classList.add('visible');
        });
    };

    // ============================================
    // Form Toggle (Intake Forms)
    // ============================================
    const initFormToggle = () => {
        const toggleBtns = document.querySelectorAll('.form-toggle-btn');
        if (toggleBtns.length === 0) return;

        toggleBtns.forEach(btn => {
            btn.addEventListener('click', () => {
                const target = btn.getAttribute('data-target');
                const formWrapper = document.getElementById(target);

                if (formWrapper) {
                    document.querySelectorAll('.form-wrapper').forEach(wrapper => {
                        wrapper.style.display = 'none';
                    });
                    toggleBtns.forEach(b => b.classList.remove('active'));
                    formWrapper.style.display = 'block';
                    btn.classList.add('active');
                }
            });
        });
    };

    // ============================================
    // Smooth Scroll for Anchor Links
    // ============================================
    const initSmoothScroll = () => {
        document.querySelectorAll('a[href^="#"]').forEach(anchor => {
            anchor.addEventListener('click', function (e) {
                const href = this.getAttribute('href');
                if (href === '#' || href.length < 2) return;

                let target = null;
                try {
                    target = document.querySelector(href);
                } catch (err) {
                    return;
                }
                if (target) {
                    e.preventDefault();
                    target.scrollIntoView({
                        behavior: 'smooth',
                        block: 'start'
                    });
                    // Set focus to target for accessibility
                    if (!target.hasAttribute('tabindex')) target.setAttribute('tabindex', '-1');
                    target.focus({ preventScroll: true });
                }
            });
        });
    };

    // ============================================
    // Lazy Loading for Instagram Iframes with Fallback
    // ============================================
    const initLazyInstagram = () => {
        const instagramPosts = document.querySelectorAll('.instagram-post');
        if (instagramPosts.length === 0) return;

        instagramPosts.forEach(post => {
            const iframe = post.querySelector('iframe');
            if (!iframe) return;

            const loadTimeout = setTimeout(() => {
                if (!iframe.contentWindow || iframe.offsetHeight < 100) {
                    showInstagramFallback(post);
                }
            }, 8000);

            iframe.addEventListener('load', () => {
                clearTimeout(loadTimeout);
            });

            iframe.addEventListener('error', () => {
                clearTimeout(loadTimeout);
                showInstagramFallback(post);
            });
        });

        const lazyIframes = document.querySelectorAll('.instagram-post iframe[data-src]');
        if (lazyIframes.length === 0) return;

        const loadInstagram = (entries, observer) => {
            entries.forEach(entry => {
                if (entry.isIntersecting) {
                    const iframe = entry.target;
                    iframe.src = iframe.dataset.src;
                    iframe.removeAttribute('data-src');
                    observer.unobserve(iframe);
                }
            });
        };

        if ('IntersectionObserver' in window) {
            const observer = new IntersectionObserver(loadInstagram, {
                rootMargin: '100px',
                threshold: 0.1
            });

            lazyIframes.forEach(post => observer.observe(post));
        } else {
            lazyIframes.forEach(post => {
                post.src = post.dataset.src;
                post.removeAttribute('data-src');
            });
        }
    };

    // Instagram fallback display
    const showInstagramFallback = (postElement) => {
        postElement.innerHTML = `
            <div style="display: flex; flex-direction: column; align-items: center; justify-content: center;
                        height: 100%; min-height: 280px; background: linear-gradient(135deg, #f5f5f5 0%, #e8e8e8 100%);
                        border-radius: 8px; padding: 1.5rem; text-align: center;">
                <span style="font-size: 2.5rem; margin-bottom: 0.5rem;" aria-hidden="true">📸</span>
                <p style="color: #555; margin-bottom: 1rem; font-size: 0.9rem;">Instagram content couldn't load</p>
                <a href="https://www.instagram.com/adriacrossedit/" target="_blank" rel="noopener noreferrer"
                   style="background: linear-gradient(135deg, #8a6a2f 0%, #7a5c28 100%); color: white;
                          padding: 0.6rem 1.2rem; border-radius: 20px; text-decoration: none; font-weight: 600;
                          font-size: 0.85rem; transition: transform 0.2s;">
                    View on Instagram
                </a>
            </div>
        `;
    };

    // ============================================
    // Google Forms Loading States
    // ============================================
    const initFormLoadingStates = () => {
        const formIframes = document.querySelectorAll('iframe[src*="docs.google.com/forms"]');
        if (formIframes.length === 0) return;

        formIframes.forEach(iframe => {
            const wrapper = iframe.parentElement;

            const loadingIndicator = document.createElement('div');
            loadingIndicator.className = 'form-loading';
            loadingIndicator.innerHTML = '<div class="loading-spinner"></div><span>Loading form...</span>';
            loadingIndicator.setAttribute('aria-live', 'polite');
            wrapper.insertBefore(loadingIndicator, iframe);

            iframe.addEventListener('load', () => {
                loadingIndicator.remove();
                iframe.style.opacity = '1';
            });

            const timeout = setTimeout(() => {
                if (loadingIndicator.parentNode) {
                    loadingIndicator.innerHTML = `
                        <div class="form-error">
                            <p>The form is taking longer than expected to load.</p>
                            <button type="button" onclick="location.reload()" class="btn-cta btn-secondary-cta">Refresh Page</button>
                        </div>
                    `;
                }
            }, 15000);

            iframe.addEventListener('load', () => clearTimeout(timeout));
        });
    };

    // ============================================
    // Keep the footer copyright year current
    // ============================================
    const initCurrentYear = () => {
        const year = String(new Date().getFullYear());
        document.querySelectorAll('.js-current-year').forEach(el => {
            el.textContent = year;
        });
    };

    // ============================================
    // Initialize All Modules
    // ============================================
    const init = () => {
        initMobileNav();
        initDarkMode();
        initFaqAccordion();
        initFormToggle();
        initSmoothScroll();
        initLazyInstagram();
        initFormLoadingStates();
        initCurrentYear();
        initSearch();
    };

    // Export showNotification for external use
    window.showNotification = showNotification;

    // ============================================
    // Search Functionality
    // ============================================
    const initSearch = () => {
        if (document.getElementById('searchModal')) return;

        const searchModalHTML = `
            <div id="searchModal" class="search-modal" role="dialog" aria-modal="true" aria-labelledby="searchModalTitle" hidden>
                <div class="search-container">
                    <div class="search-header">
                        <h2 id="searchModalTitle" class="search-title" style="margin: 0; font-size: 1.2rem; color: var(--primary-color);">Search Adria Cross</h2>
                        <button type="button" id="closeSearch" class="close-search" aria-label="Close search">&times;</button>
                    </div>
                    <div class="search-input-wrapper">
                        <span class="search-icon-input" aria-hidden="true">🔍</span>
                        <input type="search" id="searchInput" class="search-input" placeholder="What are you looking for..." aria-label="Search site content" autocomplete="off">
                    </div>
                    <div id="searchResults" class="search-results" aria-live="polite"></div>
                </div>
            </div>
        `;
        document.body.insertAdjacentHTML('beforeend', searchModalHTML);

        const modal = document.getElementById('searchModal');
        const input = document.getElementById('searchInput');
        const resultsContainer = document.getElementById('searchResults');
        let searchIndex = [];
        let lastFocused = null;

        const loadSearchIndex = async () => {
            if (searchIndex.length > 0) return;
            try {
                const response = await fetch('/search.json');
                if (response.ok) searchIndex = await response.json();
            } catch (err) {
                console.error('Failed to load search index', err);
            }
        };

        const performSearch = (query) => {
            const trimmed = query.trim();
            if (!trimmed) {
                resultsContainer.innerHTML = '';
                return;
            }

            const lowerQuery = trimmed.toLowerCase();
            const results = searchIndex.filter(item =>
                String(item.title || '').toLowerCase().includes(lowerQuery) ||
                String(item.keywords || '').toLowerCase().includes(lowerQuery) ||
                String(item.summary || '').toLowerCase().includes(lowerQuery)
            );

            if (results.length === 0) {
                resultsContainer.innerHTML = `<p style="text-align:center; color:#555;">No results found for "${escapeHTML(trimmed)}"</p>`;
            } else {
                resultsContainer.innerHTML = results.map(item => {
                    const url = String(item.url || '');
                    const safeUrl = url.startsWith('/') && !url.startsWith('//') ? url : '/';
                    return `
                    <a href="${escapeHTML(safeUrl)}" class="search-result-item">
                        <span class="search-result-title">
                            <span class="search-result-category">${escapeHTML(item.category)}</span>
                            ${escapeHTML(item.title)}
                        </span>
                        <span class="search-result-summary">${escapeHTML(item.summary)}</span>
                    </a>
                `;
                }).join('');
            }
        };

        const onTrapKeydown = trapFocus(modal);

        const openSearch = (trigger) => {
            lastFocused = trigger || document.activeElement;
            loadSearchIndex();
            modal.hidden = false;
            modal.classList.add('active');
            document.body.style.overflow = 'hidden';
            modal.addEventListener('keydown', onTrapKeydown);
            input.focus();
        };

        const closeSearch = () => {
            if (!modal.classList.contains('active')) return;
            modal.classList.remove('active');
            modal.hidden = true;
            document.body.style.overflow = '';
            modal.removeEventListener('keydown', onTrapKeydown);
            if (lastFocused && typeof lastFocused.focus === 'function') {
                lastFocused.focus();
            }
        };

        document.addEventListener('click', (e) => {
            const trigger = e.target.closest('.search-trigger');
            if (trigger) {
                e.preventDefault();
                openSearch(trigger);
                return;
            }

            if (e.target === modal || e.target.closest('#closeSearch')) {
                closeSearch();
            }
        });

        document.addEventListener('keydown', (e) => {
            if (e.key === 'Escape' && modal.classList.contains('active')) {
                closeSearch();
            }
        });

        input.addEventListener('input', (e) => {
            performSearch(e.target.value);
        });
    };

    // Run on DOM ready
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }

    // ============================================
    // Service Worker Registration
    // ============================================
    if ('serviceWorker' in navigator) {
        window.addEventListener('load', () => {
            navigator.serviceWorker.register('/sw.js').catch((err) => {
                console.log('ServiceWorker registration failed: ', err);
            });
        });
    }

    // ============================================
    // PWA Install Tracking
    // ============================================
    window.addEventListener('appinstalled', () => {
        if (typeof gtag === 'function') {
            gtag('event', 'pwa_install', {
                'event_category': 'pwa',
                'event_label': 'install',
                'value': 0
            });
        }
    });

})();
