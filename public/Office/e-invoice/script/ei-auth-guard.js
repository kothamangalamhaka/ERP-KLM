(function () {
    function getToken() {
        return (
            localStorage.getItem('ei_token') ||
            localStorage.getItem('qt_token') ||
            localStorage.getItem('po_token') ||
            ''
        );
    }

    function redirectToLogin() {
        document.documentElement.style.visibility = 'hidden';
        window.location.replace('/Office/quotation/login.html');
    }

    if (!getToken()) {
        redirectToLogin();
        return;
    }

    if (window.fetch && !window.__eiFetchPatched) {
        window.__eiFetchPatched = true;
        const origFetch = window.fetch.bind(window);
        window.fetch = function (input, init) {
            const url = typeof input === 'string' ? input : (input && input.url) || '';
            if (/^\/(e-invoice|vendor-bill)\//.test(url)) {
                const token = getToken();
                init = Object.assign({}, init);
                const headers = new Headers(init.headers || (input instanceof Request ? input.headers : undefined));
                if (token && !headers.has('Authorization')) {
                    headers.set('Authorization', `Bearer ${token}`);
                }
                init.headers = headers;
            }
            return origFetch(input, init).then((res) => {
                if (res.status === 401 && /^\/(e-invoice|vendor-bill)\//.test(url)) {
                    localStorage.removeItem('ei_token');
                    redirectToLogin();
                }
                return res;
            });
        };
    }
})();