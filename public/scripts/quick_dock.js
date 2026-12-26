(function () {
    if (document.getElementById('qdRoot')) return;

    const style = document.createElement('style');
    style.textContent = `
        /* Keep original triggers alive in DOM for badges/SSE/events, hide visually */
        .pn-bell-wrap,
        .cc-fab {
            position: fixed !important;
            left: -9999px !important;
            top: -9999px !important;
            opacity: 0 !important;
            pointer-events: none !important;
        }
        /* Anchor both popups to the bottom row right above the dock (Messenger style) */
        .cc-panel,
        .pn-drawer {
            top: auto !important;
            left: auto !important;
            bottom: 76px !important;
            right: 20px !important;
            width: 390px !important;
            max-width: calc(100vw - 32px) !important;
            height: 530px !important;
            max-height: calc(100vh - 105px) !important;
            z-index: 10000 !important;
            transition: right 0.22s ease;
        }
        /* When BOTH popups are open on desktop, place them side-by-side in one row */
        @media (min-width: 840px) {
            body.qd-both-open .pn-drawer {
                right: 424px !important;
            }
        }
        .qd-item-btn.is-active {
            border-color: #d4af37 !important;
            background: rgba(212, 175, 55, 0.18) !important;
            color: #f5d87e !important;
            box-shadow: 0 8px 24px rgba(212, 175, 55, 0.25) !important;
        }
        /* Sleek slim dark scrollbar for Notifications drawer */
        .pn-list,
        .pn-group-body .pn-details {
            scrollbar-width: thin;
            scrollbar-color: rgba(148, 163, 184, 0.28) transparent;
        }
        .pn-list::-webkit-scrollbar,
        .pn-group-body .pn-details::-webkit-scrollbar {
            width: 5px;
            height: 5px;
        }
        .pn-list::-webkit-scrollbar-track,
        .pn-group-body .pn-details::-webkit-scrollbar-track {
            background: transparent;
        }
        .pn-list::-webkit-scrollbar-thumb,
        .pn-group-body .pn-details::-webkit-scrollbar-thumb {
            background: rgba(148, 163, 184, 0.28);
            border-radius: 999px;
        }
        .pn-list::-webkit-scrollbar-thumb:hover,
        .pn-group-body .pn-details::-webkit-scrollbar-thumb:hover {
            background: rgba(212, 175, 55, 0.55);
        }
        .pn-list::-webkit-scrollbar-button,
        .pn-group-body .pn-details::-webkit-scrollbar-button {
            display: none;
        }

        .qd-root {
            position: fixed;
            right: 20px;
            bottom: 20px;
            z-index: 9999;
            display: flex;
            flex-direction: row-reverse;
            align-items: center;
            gap: 10px;
            user-select: none;
        }
        .qd-root.qd-hidden {
            display: none !important;
        }
        .qd-main-btn {
            position: relative;
            width: 46px;
            height: 46px;
            border-radius: 50%;
            border: 1px solid rgba(212, 175, 55, 0.45);
            background: linear-gradient(145deg, rgba(15, 23, 42, 0.94), rgba(7, 11, 22, 0.96));
            backdrop-filter: blur(14px);
            -webkit-backdrop-filter: blur(14px);
            color: #f5d87e;
            cursor: pointer;
            display: flex;
            align-items: center;
            justify-content: center;
            box-shadow: 0 10px 28px rgba(0, 0, 0, 0.48), inset 0 1px 0 rgba(255, 255, 255, 0.08);
            transition: border-color 0.2s ease, box-shadow 0.2s ease, transform 0.2s ease;
        }
        .qd-main-btn:hover {
            border-color: rgba(212, 175, 55, 0.85);
            box-shadow: 0 14px 32px rgba(0, 0, 0, 0.58), 0 0 0 3px rgba(212, 175, 55, 0.14);
        }
        .qd-plus-icon {
            display: flex;
            align-items: center;
            justify-content: center;
            transition: transform 0.26s cubic-bezier(0.34, 1.56, 0.64, 1);
        }
        .qd-root.open .qd-plus-icon {
            transform: rotate(45deg);
        }
        .qd-root.open .qd-main-btn {
            color: #fca5a5;
            border-color: rgba(248, 113, 113, 0.55);
        }

        .qd-actions {
            display: flex;
            flex-direction: row-reverse;
            align-items: center;
            gap: 10px;
            pointer-events: none;
        }
        .qd-root.open .qd-actions {
            pointer-events: auto;
        }
        .qd-item-btn {
            position: relative;
            width: 42px;
            height: 42px;
            border-radius: 50%;
            border: 1px solid rgba(148, 163, 184, 0.35);
            background: rgba(15, 23, 42, 0.92);
            backdrop-filter: blur(14px);
            -webkit-backdrop-filter: blur(14px);
            color: #f8fafc;
            font-size: 18px;
            cursor: pointer;
            display: flex;
            align-items: center;
            justify-content: center;
            box-shadow: 0 8px 22px rgba(0, 0, 0, 0.42);
            opacity: 0;
            transform: translateX(26px) scale(0.72);
            transition:
                opacity 0.2s ease,
                transform 0.26s cubic-bezier(0.34, 1.56, 0.64, 1),
                border-color 0.18s ease,
                color 0.18s ease;
        }
        .qd-root.open .qd-item-btn {
            opacity: 1;
            transform: translateX(0) scale(1);
        }
        .qd-root.open .qd-item-btn[data-qd="bell"] { transition-delay: 0.03s; }
        .qd-root.open .qd-item-btn[data-qd="clock"] { transition-delay: 0.07s; }
        .qd-item-btn:hover {
            border-color: rgba(212, 175, 55, 0.75);
            color: #f5d87e;
        }

        .qd-badge {
            position: absolute;
            top: -4px;
            right: -4px;
            min-width: 17px;
            height: 17px;
            padding: 0 4px;
            border-radius: 999px;
            background: #ef4444;
            color: #fff;
            font-size: 10px;
            font-weight: 800;
            display: none;
            align-items: center;
            justify-content: center;
            border: 2px solid #0b1120;
            box-sizing: border-box;
        }
        .qd-dot {
            position: absolute;
            top: 1px;
            right: 1px;
            width: 11px;
            height: 11px;
            border-radius: 50%;
            background: #22c55e;
            border: 2px solid #0b1120;
            box-shadow: 0 0 8px rgba(34, 197, 94, 0.85);
            display: none;
        }
        .qd-dot.is-missed,
        .qd-dot.is-alert {
            background: #ef4444;
            box-shadow: 0 0 9px rgba(239, 68, 68, 0.9);
        }
        .qd-root.open .qd-main-dot {
            display: none !important;
        }
    `;
    document.head.appendChild(style);

    const root = document.createElement('div');
    root.id = 'qdRoot';
    root.className = 'qd-root';
    root.innerHTML = `
        <button type="button" id="qdMainBtn" class="qd-main-btn" title="Click: Bell &amp; Clock | Right-click: Hide" aria-label="Quick Actions" aria-expanded="false">
            <span class="qd-plus-icon" aria-hidden="true">
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round">
                    <path d="M12 5v14M5 12h14"></path>
                </svg>
            </span>
            <span class="qd-dot qd-main-dot" id="qdMainDot"></span>
        </button>
        <div class="qd-actions" id="qdActions">
            <button type="button" class="qd-item-btn" data-qd="bell" id="qdBellBtn" title="Portal Notifications" aria-label="Notifications">
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                    <path d="M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9"></path>
                    <path d="M13.73 21a2 2 0 0 1-3.46 0"></path>
                </svg>
                <span class="qd-badge" id="qdBellBadge">0</span>
            </button>
            <button type="button" class="qd-item-btn" data-qd="clock" id="qdClockBtn" title="Clock Chat" aria-label="Clock Chat">
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                    <circle cx="12" cy="12" r="9"></circle>
                    <path d="M12 7v5l3 2"></path>
                </svg>
                <span class="qd-dot" id="qdClockDot"></span>
            </button>
        </div>
    `;
    document.body.appendChild(root);

    const mainBtn = document.getElementById('qdMainBtn');
    const mainDot = document.getElementById('qdMainDot');
    const bellBtn = document.getElementById('qdBellBtn');
    const bellBadge = document.getElementById('qdBellBadge');
    const clockBtn = document.getElementById('qdClockBtn');
    const clockDot = document.getElementById('qdClockDot');

    function setOpen(open) {
        root.classList.toggle('open', open);
        mainBtn.setAttribute('aria-expanded', String(open));
    }

    mainBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        setOpen(!root.classList.contains('open'));
    });

    // Right-click on + hides the dock for this session
    mainBtn.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        e.stopPropagation();
        setOpen(false);
        root.classList.add('qd-hidden');
        const drawer = document.getElementById('pnDrawer');
        if (drawer) drawer.classList.remove('open');
        const ccPanel = document.querySelector('.cc-panel');
        if (ccPanel) ccPanel.classList.remove('open');
    });

    // Support unhide event if triggered elsewhere
    window.addEventListener('cc-unhide-widgets', () => {
        root.classList.remove('qd-hidden');
    });

    bellBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        const ccPanel = document.querySelector('.cc-panel');
        const origBell = document.getElementById('pnBellBtn');
        if (window.innerWidth < 840 && ccPanel && ccPanel.classList.contains('open')) {
            ccPanel.classList.remove('open');
        }
        if (origBell) origBell.click();
        syncBadges();
    });

    clockBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        const drawer = document.getElementById('pnDrawer');
        const origClock = document.querySelector('.cc-fab');
        if (window.innerWidth < 840 && drawer && drawer.classList.contains('open')) {
            drawer.classList.remove('open');
        }
        if (origClock) origClock.click();
        syncBadges();
    });

    document.addEventListener('click', (e) => {
        const drawer = document.getElementById('pnDrawer');
        const ccPanel = document.querySelector('.cc-panel');
        const anyOpen =
            (drawer && drawer.classList.contains('open')) ||
            (ccPanel && ccPanel.classList.contains('open'));
        if (!anyOpen && root.classList.contains('open') && !root.contains(e.target)) {
            setOpen(false);
        }
    });
    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && root.classList.contains('open')) {
            const drawer = document.getElementById('pnDrawer');
            const ccPanel = document.querySelector('.cc-panel');
            if (drawer) drawer.classList.remove('open');
            if (ccPanel) ccPanel.classList.remove('open');
            setOpen(false);
            syncBadges();
        }
    });

    // Mirror live notification count, chat dots & popup open states safely
    let lastSig = '';
    function syncBadges() {
        const origBadge = document.getElementById('pnBadge');
        const origBell = document.getElementById('pnBellBtn');
        const origClock = document.querySelector('.cc-fab');
        const drawer = document.getElementById('pnDrawer');
        const ccPanel = document.querySelector('.cc-panel');

        const notifCount = origBadge ? parseInt(origBadge.textContent || '0', 10) || 0 : 0;
        const hasCrit = Boolean(origBell && origBell.classList.contains('has-critical'));
        const hasMissed = Boolean(origClock && origClock.classList.contains('has-missed'));
        const hasUnread = Boolean(origClock && origClock.classList.contains('has-unread'));
        const bellOpen = Boolean(drawer && drawer.classList.contains('open'));
        const clockOpen = Boolean(ccPanel && ccPanel.classList.contains('open'));

        const sig = `${notifCount}|${hasCrit}|${hasMissed}|${hasUnread}|${bellOpen}|${clockOpen}`;
        if (sig === lastSig) return;
        lastSig = sig;

        bellBadge.textContent = notifCount > 99 ? '99+' : String(notifCount);
        bellBadge.style.display = notifCount > 0 ? 'flex' : 'none';

        clockDot.style.display = hasMissed || hasUnread ? 'block' : 'none';
        clockDot.classList.toggle('is-missed', hasMissed);

        bellBtn.classList.toggle('is-active', bellOpen);
        clockBtn.classList.toggle('is-active', clockOpen);
        document.body.classList.toggle('qd-both-open', bellOpen && clockOpen);

        const showMainDot = hasMissed || hasUnread || notifCount > 0;
        mainDot.style.display = showMainDot ? 'block' : 'none';
        mainDot.classList.toggle('is-alert', hasMissed || hasCrit || notifCount > 0);
    }

    syncBadges();
    setInterval(syncBadges, 400);
})();