(() => {
    const style = document.createElement('style');
    style.textContent = `
    .pn-bell-wrap {
      position: fixed;
      top: 16px;
      right: 20px;
      z-index: 9999;
      display: flex;
      align-items: center;
      gap: 8px;
    }
    .pn-bell-btn {
      position: relative;
      width: 44px;
      height: 44px;
      border-radius: 50%;
      border: 1px solid rgba(255, 255, 255, 0.24);
      background: rgba(15, 23, 42, 0.72);
      backdrop-filter: blur(14px);
      -webkit-backdrop-filter: blur(14px);
      color: #f8fafc;
      font-size: 20px;
      cursor: pointer;
      display: flex;
      align-items: center;
      justify-content: center;
      box-shadow: 0 8px 24px rgba(0, 0, 0, 0.35);
      transition: transform 0.2s ease, border-color 0.2s ease;
    }
    .pn-bell-btn:hover {
      transform: scale(1.06);
      border-color: #38bdf8;
    }
    .pn-bell-btn.has-critical {
      animation: pnPulse 2s infinite;
    }
    @keyframes pnPulse {
      0%, 100% { box-shadow: 0 0 0 0 rgba(239, 68, 68, 0.55); }
      50% { box-shadow: 0 0 0 10px rgba(239, 68, 68, 0); }
    }
    .pn-badge {
      position: absolute;
      top: -4px;
      right: -4px;
      min-width: 20px;
      height: 20px;
      padding: 0 5px;
      border-radius: 999px;
      background: #ef4444;
      color: #fff;
      font-size: 11px;
      font-weight: 700;
      display: none;
      align-items: center;
      justify-content: center;
      border: 2px solid #0f172a;
    }
    .pn-urgent-toggle {
      position: fixed;
      top: 16px;
      left: 20px;
      z-index: 9999;
      width: 44px;
      height: 44px;
      border-radius: 50%;
      border: 1px solid rgba(248, 113, 113, 0.45);
      background: rgba(127, 29, 29, 0.82);
      backdrop-filter: blur(14px);
      -webkit-backdrop-filter: blur(14px);
      color: #fef2f2;
      font-size: 18px;
      cursor: pointer;
      display: none;
      align-items: center;
      justify-content: center;
      box-shadow: 0 8px 24px rgba(0, 0, 0, 0.35);
      transition: transform 0.2s ease, border-color 0.2s ease;
    }
    .pn-urgent-toggle:hover {
      transform: scale(1.06);
      border-color: #f87171;
    }
    .pn-urgent-toggle .pn-badge {
      border-color: #7f1d1d;
    }
    .pn-urgent-bar {
      position: fixed;
      top: 16px;
      left: 76px;
      right: 76px;
      z-index: 9990;
      display: none;
      align-items: center;
      gap: 8px;
      padding: 7px 12px;
      border-radius: 12px;
      background: rgba(127, 29, 29, 0.78);
      backdrop-filter: blur(14px);
      -webkit-backdrop-filter: blur(14px);
      border: 1px solid rgba(248, 113, 113, 0.42);
      color: #fef2f2;
      font-size: 12px;
      overflow-x: auto;
      white-space: nowrap;
      box-shadow: 0 8px 24px rgba(0, 0, 0, 0.35);
    }
    .pn-urgent-bar::-webkit-scrollbar { height: 4px; }
    .pn-urgent-label {
      font-weight: 800;
      color: #fecaca;
      text-transform: uppercase;
      letter-spacing: 0.4px;
      flex-shrink: 0;
    }
    .pn-urgent-pill {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      padding: 3px 9px;
      border-radius: 999px;
      background: rgba(15, 23, 42, 0.65);
      border: 1px solid rgba(255, 255, 255, 0.16);
      color: #fff;
      text-decoration: none;
      font-weight: 600;
      font-size: 11.5px;
      flex-shrink: 0;
    }
    .pn-urgent-pill:hover { border-color: #38bdf8; }
    .pn-urgent-pill .tag-crit { color: #f87171; }
    .pn-urgent-pill .tag-warn { color: #fbbf24; }

    .pn-drawer {
      position: fixed;
      top: 68px;
      right: 20px;
      width: 440px;
      max-width: calc(100vw - 24px);
      max-height: 78vh;
      display: none;
      flex-direction: column;
      background: rgba(15, 23, 42, 0.94);
      backdrop-filter: blur(18px);
      -webkit-backdrop-filter: blur(18px);
      border: 1px solid rgba(148, 163, 184, 0.25);
      border-radius: 14px;
      color: #f8fafc;
      z-index: 9998;
      box-shadow: 0 20px 50px rgba(0, 0, 0, 0.55);
      overflow: hidden;
    }
    .pn-drawer.open { display: flex; }
    .pn-drawer-hdr {
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 12px 14px;
      border-bottom: 1px solid rgba(148, 163, 184, 0.18);
      font-weight: 700;
      font-size: 13.5px;
    }
    .pn-drawer-actions { display: flex; gap: 6px; }
    .pn-mini-btn {
      background: rgba(255, 255, 255, 0.1);
      border: none;
      color: #e2e8f0;
      border-radius: 7px;
      padding: 4px 8px;
      font-size: 12px;
      cursor: pointer;
    }
    .pn-mini-btn:hover { background: rgba(56, 189, 248, 0.25); }
    .pn-list {
      overflow-y: auto;
      padding: 10px;
      display: flex;
      flex-direction: column;
      gap: 8px;
    }
    .pn-card {
      background: rgba(30, 41, 59, 0.72);
      border: 1px solid rgba(148, 163, 184, 0.18);
      border-radius: 10px;
      overflow: visible;
    }
    .pn-card.sev-critical { border-left: 3px solid #ef4444; }
    .pn-card.sev-warning { border-left: 3px solid #f59e0b; }
    .pn-card.sev-info { border-left: 3px solid #38bdf8; }
    .pn-row-head {
      padding: 10px 12px;
      cursor: pointer;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      border-radius: 9px;
    }
    .pn-card.expanded .pn-row-head {
      position: sticky;
      top: -10px;
      z-index: 5;
      background: rgba(22, 33, 54, 0.98);
      backdrop-filter: blur(8px);
      -webkit-backdrop-filter: blur(8px);
      border-bottom: 1px solid rgba(148, 163, 184, 0.22);
      border-radius: 9px 9px 0 0;
    }
    .pn-row-head:hover { background: rgba(30, 58, 95, 0.95); }
    .pn-row-title { font-size: 12.5px; font-weight: 700; }
    .pn-row-sub { font-size: 11px; color: #94a3b8; margin-top: 2px; }
    .pn-count-pill {
      padding: 2px 8px;
      border-radius: 999px;
      font-size: 11px;
      font-weight: 700;
      background: rgba(239, 68, 68, 0.2);
      color: #fca5a5;
      flex-shrink: 0;
    }
    .pn-details {
      display: none;
      border-top: 1px solid rgba(148, 163, 184, 0.14);
      padding: 8px 12px;
      background: rgba(15, 23, 42, 0.6);
      border-radius: 0 0 9px 9px;
    }
    .pn-card.expanded .pn-details { display: block; }
    .pn-item {
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 8px;
      padding: 5px 0;
      border-bottom: 1px dashed rgba(148, 163, 184, 0.14);
      font-size: 11.5px;
    }
    .pn-item:last-child { border-bottom: none; }
    .pn-item-sub { font-size: 10.5px; color: #94a3b8; }
    .pn-item-badge {
      font-size: 10.5px;
      font-weight: 700;
      padding: 2px 6px;
      border-radius: 6px;
      white-space: nowrap;
    }
    .pn-item-badge.critical { background: rgba(239, 68, 68, 0.22); color: #fca5a5; }
    .pn-item-badge.warning { background: rgba(245, 158, 11, 0.22); color: #fde68a; }
    .pn-item-badge.info { background: rgba(56, 189, 248, 0.22); color: #bae6fd; }
    .pn-open-link {
      display: inline-block;
      margin-top: 8px;
      font-size: 11.5px;
      font-weight: 700;
      color: #38bdf8;
      text-decoration: none;
    }
    .pn-open-link:hover { text-decoration: underline; }
  `;
    document.head.appendChild(style);

    const urgentToggle = document.createElement('button');
    urgentToggle.type = 'button';
    urgentToggle.className = 'pn-urgent-toggle';
    urgentToggle.id = 'pnUrgentToggle';
    urgentToggle.title = 'Show / Hide Upcoming Expiries (Next 10 Days)';
    urgentToggle.innerHTML = `🚨<span class="pn-badge" id="pnUrgentBadge">0</span>`;

    const urgentBar = document.createElement('div');
    urgentBar.className = 'pn-urgent-bar';
    urgentBar.id = 'pnUrgentBar';

    const bellWrap = document.createElement('div');
    bellWrap.className = 'pn-bell-wrap';
    bellWrap.innerHTML = `
    <button type="button" class="pn-bell-btn" id="pnBellBtn" title="Portal Notifications">
      🔔
      <span class="pn-badge" id="pnBadge">0</span>
    </button>
  `;

    const drawer = document.createElement('div');
    drawer.className = 'pn-drawer';
    drawer.id = 'pnDrawer';
    drawer.innerHTML = `
    <div class="pn-drawer-hdr">
      <span>🔔 Notifications &amp; Alerts</span>
      <div class="pn-drawer-actions">
        <button type="button" class="pn-mini-btn" id="pnRefreshBtn" title="Refresh">↻</button>
        <button type="button" class="pn-mini-btn" id="pnCloseBtn" title="Close">✕</button>
      </div>
    </div>
    <div class="pn-list" id="pnList">
      <div style="padding:20px;text-align:center;color:#94a3b8;font-size:12px">Loading alerts...</div>
    </div>
  `;

    document.body.appendChild(urgentToggle);
    document.body.appendChild(urgentBar);
    document.body.appendChild(bellWrap);
    document.body.appendChild(drawer);

    function updateUrgentBarVisibility(hasItems) {
        if (!hasItems) {
            urgentToggle.style.display = 'none';
            urgentBar.style.display = 'none';
            return;
        }
        urgentToggle.style.display = 'flex';
        const isHidden = localStorage.getItem('pnUrgentBarHidden') === '1';
        urgentBar.style.display = isHidden ? 'none' : 'flex';
        urgentToggle.firstChild.textContent = isHidden ? '🚨' : '✕';
    }

    urgentToggle.addEventListener('click', () => {
        const nextHidden = localStorage.getItem('pnUrgentBarHidden') !== '1';
        localStorage.setItem('pnUrgentBarHidden', nextHidden ? '1' : '0');
        updateUrgentBarVisibility(true);
    });

    function esc(s) {
        return String(s ?? '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;');
    }

    let pnTempHidden = false;
    let pnLastCount = null;

    function setWidgetsHidden(hide) {
        pnTempHidden = hide;
        bellWrap.style.display = hide ? 'none' : 'flex';
        const clockFab = document.querySelector('.cc-fab');
        if (clockFab) clockFab.style.display = hide ? 'none' : 'flex';
        if (hide) {
            drawer.classList.remove('open');
            urgentToggle.style.display = 'none';
            urgentBar.style.display = 'none';
            const clockPanel = document.querySelector('.cc-panel');
            if (clockPanel) clockPanel.classList.remove('open');
        } else {
            updateUrgentBarVisibility(urgentBar.innerHTML.trim().length > 0);
        }
    }

    window.addEventListener('cc-unhide-widgets', () => {
        if (pnTempHidden) setWidgetsHidden(false);
    });

    const bellEl = document.getElementById('pnBellBtn');
    bellEl.title = 'Left-click: Alerts | Right-click: Hide Bell & Clock temporarily';
    bellEl.addEventListener('click', () => {
        drawer.classList.toggle('open');
    });
    bellEl.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        setWidgetsHidden(true);
    });
    document.getElementById('pnCloseBtn').addEventListener('click', () => {
        drawer.classList.remove('open');
    });
    document.getElementById('pnRefreshBtn').addEventListener('click', loadPortalAlerts);

    async function loadPortalAlerts() {
        try {
            const res = await fetch('/py/portal/notifications?days=30');
            if (!res.ok) return;
            const data = await res.json();
            const notifs = data.notifications || [];
            if (pnTempHidden && pnLastCount !== null && notifs.length > pnLastCount) {
                setWidgetsHidden(false);
            }
            pnLastCount = notifs.length;
            const urgent = (data.urgent_expiries || []).filter(
                (u) => typeof u.days_left === 'number' && u.days_left >= 0 && u.days_left <= 10,
            );

            const badge = document.getElementById('pnBadge');
            const bellBtn = document.getElementById('pnBellBtn');
            badge.textContent = notifs.length;
            badge.style.display = notifs.length > 0 ? 'flex' : 'none';
            bellBtn.classList.toggle(
                'has-critical',
                notifs.some((n) => n.severity === 'critical'),
            );

            const urgentBadge = document.getElementById('pnUrgentBadge');
            urgentBadge.textContent = urgent.length;
            urgentBadge.style.display = urgent.length > 0 ? 'flex' : 'none';

            if (urgent.length) {
                urgentBar.innerHTML =
                    `<span class="pn-urgent-label">🚨 Next 10 Days Expiries:</span>` +
                    urgent
                        .slice(0, 18)
                        .map(
                            (u) => `<a class="pn-urgent-pill" href="${esc(u.url)}" title="${esc(u.module)}">
                <span>${esc(u.title)}</span>
                <span class="${u.severity === 'critical' ? 'tag-crit' : 'tag-warn'}">${esc(u.badge)}</span>
              </a>`,
                        )
                        .join('');
                updateUrgentBarVisibility(true);
            } else {
                updateUrgentBarVisibility(false);
            }

            const listEl = document.getElementById('pnList');
            if (!notifs.length) {
                listEl.innerHTML = `<div style="padding:20px;text-align:center;color:#34d399;font-size:12.5px">✅ All clear! No pending alerts.</div>`;
                return;
            }

            listEl.innerHTML = notifs
                .map(
                    (n) => `<div class="pn-card sev-${esc(n.severity)}" id="pnc-${esc(n.id)}">
            <div class="pn-row-head" onclick="document.getElementById('pnc-${esc(n.id)}').classList.toggle('expanded')">
              <div>
                <div class="pn-row-title">${esc(n.title)}</div>
                <div class="pn-row-sub">${esc(n.summary)}</div>
              </div>
              <span class="pn-count-pill">${n.count}</span>
            </div>
            <div class="pn-details">
              ${(n.items || [])
                  .map(
                      (it) => `<div class="pn-item">
                    <div>
                      <div><strong>${esc(it.label)}</strong></div>
                      <div class="pn-item-sub">${esc(it.sub)}</div>
                    </div>
                    <span class="pn-item-badge ${esc(it.badge_type)}">${esc(it.badge)}</span>
                  </div>`,
                  )
                  .join('')}
              <a class="pn-open-link" href="${esc(n.url)}">Open Screen →</a>
            </div>
          </div>`,
                )
                .join('');
        } catch (e) {
            console.error('Portal notifications error:', e);
        }
    }

    loadPortalAlerts();
    setInterval(() => {
        if (document.visibilityState === 'visible') loadPortalAlerts();
    }, 60000);
})();
