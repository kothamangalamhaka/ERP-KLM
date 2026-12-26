(function () {
    function getToken() {
        return sessionStorage.getItem('ei_token') || '';
    }

    function clearEinvSession() {
        sessionStorage.removeItem('ei_token');
        sessionStorage.removeItem('einv_system_unlocked');
        sessionStorage.removeItem('vat_tracker_auth');
    }

    function showLockOrRedirect() {
        clearEinvSession();
        const overlay =
            document.getElementById('securityLockOverlay') ||
            document.getElementById('securityOverlay');
        if (overlay) {
            overlay.style.display = 'flex';
            const main = document.getElementById('mainContent');
            if (main) main.style.display = 'none';
        } else if (!location.pathname.endsWith('/e-invoice/index.html')) {
            window.location.replace('/Office/e-invoice/index.html');
        }
    }

    if (window.fetch && !window.__eiFetchPatched) {
        window.__eiFetchPatched = true;
        const origFetch = window.fetch.bind(window);
        window.fetch = function (input, init) {
            const url = typeof input === 'string' ? input : (input && input.url) || '';
            const isEinvApi = /^\/(e-invoice|vendor-bill|py\/einvoice)\//.test(url);
            const isVerifyApi = /^\/(e-invoice|vendor-bill)\/api\/verify-security/.test(url);

            if (isEinvApi && !isVerifyApi) {
                const token = getToken();
                init = Object.assign({}, init);
                const headers = new Headers(
                    init.headers || (input instanceof Request ? input.headers : undefined)
                );
                if (token && !headers.has('Authorization')) {
                    headers.set('Authorization', `Bearer ${token}`);
                }
                init.headers = headers;
            }

            return origFetch(input, init).then((res) => {
                if (res.status === 401 && isEinvApi && !isVerifyApi) {
                    showLockOrRedirect();
                }
                return res;
            });
        };
    }
})();