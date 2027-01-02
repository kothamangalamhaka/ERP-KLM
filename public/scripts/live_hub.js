(function () {
    if (window.LiveHub) return;

    const BUS_NAME = 'fefei_live_hub_bus';
    const LOCK_NAME = 'fefei_live_hub_lock';
    const STREAM_URL = '/api/live/stream';

    const bus = typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel(BUS_NAME) : null;
    const listeners = new Map();
    let es = null;
    let isLeader = false;
    let started = false;

    function dispatch(ch, data) {
        const set = listeners.get(ch);
        if (!set) return;
        set.forEach((fn) => {
            try {
                fn(data);
            } catch {}
        });
    }

    if (bus) {
        bus.onmessage = (e) => {
            if (e.data && e.data.ch) {
                dispatch(e.data.ch, e.data.data);
            }
        };
    }

    function isFreshJwt(v) {
        if (!v || v.split('.').length !== 3) return false;
        try {
            const payload = JSON.parse(atob(v.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')));
            if (payload.exp && payload.exp * 1000 <= Date.now()) return false;
            return true;
        } catch {
            return false;
        }
    }

    function getActiveToken() {
        const localKeys = [
            'token',
            'erpToken',
            'erp_token',
            'timesheetToken',
            'eq_token',
            'invoiceToken',
            'sc_admin_token',
            'emp_token',
            'dnAuthToken',
            'dn_token',
            'debitNoteSecurityCode',
        ];
        for (const k of localKeys) {
            const v = localStorage.getItem(k);
            if (isFreshJwt(v)) return v;
        }
        const sessionKeys = ['ei_token', 'token', 'erp_token'];
        for (const k of sessionKeys) {
            const v = sessionStorage.getItem(k);
            if (isFreshJwt(v)) return v;
        }
        return '';
    }

    function openStream() {
        if (es && es.readyState !== EventSource.CLOSED) return;
        const token = getActiveToken();
        const vatCode = sessionStorage.getItem('vatTrackerCode') || '';
        let streamUrl = '';
        if (token) {
            streamUrl = `${STREAM_URL}?token=${encodeURIComponent(token)}`;
        } else if (vatCode) {
            streamUrl = `${STREAM_URL}?vat_code=${encodeURIComponent(vatCode)}`;
        } else {
            return;
        }
        es = new EventSource(streamUrl);
        es.onmessage = (e) => {
            try {
                const msg = JSON.parse(e.data);
                if (!msg || !msg.ch) return;
                if (bus) bus.postMessage(msg);
                dispatch(msg.ch, msg.data);
            } catch {}
        };
        es.onerror = () => {
            if (es && es.readyState === EventSource.CLOSED) {
                es = null;
                if (isLeader) setTimeout(openStream, 3000);
            }
        };
    }

    function startHub() {
        if (started) return;
        started = true;
        // Delay slightly so initial page fetch() always runs first
        setTimeout(() => {
            if (typeof navigator !== 'undefined' && navigator.locks) {
                navigator.locks.request(LOCK_NAME, () => {
                    isLeader = true;
                    openStream();
                    return new Promise(() => {});
                });
            } else {
                isLeader = true;
                openStream();
            }
        }, 150);
    }

    window.addEventListener('pagehide', () => {
        if (es) {
            es.close();
            es = null;
        }
    });

    window.LiveHub = {
        subscribe(ch, fn) {
            if (!listeners.has(ch)) listeners.set(ch, new Set());
            listeners.get(ch).add(fn);
            startHub();
            return () => listeners.get(ch)?.delete(fn);
        },
    };
})();
