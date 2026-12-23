(() => {
    const style = document.createElement('style');
    style.textContent = `
    .cc-fab {
      position: fixed;
      bottom: 20px;
      left: 20px;
      z-index: 9998;
      width: 46px;
      height: 46px;
      border-radius: 50%;
      border: 1px solid rgba(56, 189, 248, 0.4);
      background: rgba(15, 23, 42, 0.86);
      backdrop-filter: blur(14px);
      -webkit-backdrop-filter: blur(14px);
      color: #f8fafc;
      font-size: 21px;
      cursor: pointer;
      display: flex;
      align-items: center;
      justify-content: center;
      box-shadow: 0 10px 26px rgba(0, 0, 0, 0.4);
      transition: transform 0.2s ease, border-color 0.2s ease;
    }
    .cc-fab:hover { transform: scale(1.07); border-color: #38bdf8; }
    .cc-fab-dot {
      position: absolute;
      top: 2px;
      right: 2px;
      width: 12px;
      height: 12px;
      border-radius: 50%;
      background: #22c55e;
      box-shadow: 0 0 8px rgba(34, 197, 94, 0.85);
      border: 2px solid #0f172a;
      display: none;
    }
    .cc-unread-pill {
      background: #22c55e;
      color: #052e16;
      font-size: 10.5px;
      font-weight: 800;
      padding: 2px 7px;
      border-radius: 999px;
      box-shadow: 0 0 8px rgba(34, 197, 94, 0.45);
    }
    .cc-fab.has-unread .cc-fab-dot { display: block; }
    .cc-fab.has-missed .cc-fab-dot {
      display: block;
      background: #ef4444;
      box-shadow: 0 0 10px rgba(239, 68, 68, 0.95);
    }

    .cc-panel {
      position: fixed;
      bottom: 74px;
      left: 20px;
      width: 390px;
      max-width: calc(100vw - 32px);
      height: 530px;
      max-height: calc(100vh - 105px);
      z-index: 9999;
      background: #0f172a;
      border: 1px solid rgba(148, 163, 184, 0.28);
      border-radius: 16px;
      box-shadow: 0 24px 54px rgba(0, 0, 0, 0.6);
      display: none;
      flex-direction: column;
      overflow: hidden;
      color: #f8fafc;
      font-family: "Inter", "Segoe UI", sans-serif;
    }
    .cc-panel.open { display: flex; }

    .cc-hdr {
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 10px 12px;
      background: #1e293b;
      border-bottom: 1px solid rgba(148, 163, 184, 0.2);
      gap: 6px;
    }
    .cc-tabs { display: flex; gap: 6px; }
    .cc-tab {
      border: none;
      padding: 5px 11px;
      border-radius: 8px;
      font-size: 12px;
      font-weight: 700;
      cursor: pointer;
      background: rgba(255, 255, 255, 0.08);
      color: #cbd5e1;
    }
    .cc-tab.active { background: #2563eb; color: #fff; }
    .cc-hdr-actions { display: flex; align-items: center; gap: 6px; }
    .cc-icon-btn {
      border: 1px solid rgba(148, 163, 184, 0.25);
      background: rgba(255, 255, 255, 0.07);
      color: #e2e8f0;
      border-radius: 8px;
      padding: 4px 8px;
      font-size: 11.5px;
      font-weight: 700;
      cursor: pointer;
    }
    .cc-icon-btn:hover { border-color: #38bdf8; color: #38bdf8; }
    .cc-icon-btn.unlocked { border-color: #10b981; color: #34d399; }

    .cc-body {
      flex: 1;
      overflow-y: auto;
      padding: 8px 10px;
      display: flex;
      flex-direction: column;
      gap: 5px;
      background: #0b1329;
      scrollbar-width: thin;
      scrollbar-color: rgba(148, 163, 184, 0.28) transparent;
    }
    .cc-body::-webkit-scrollbar,
    .cc-mention-popup::-webkit-scrollbar {
      width: 5px;
      height: 5px;
    }
    .cc-body::-webkit-scrollbar-track,
    .cc-mention-popup::-webkit-scrollbar-track {
      background: transparent;
    }
    .cc-body::-webkit-scrollbar-thumb,
    .cc-mention-popup::-webkit-scrollbar-thumb {
      background: rgba(148, 163, 184, 0.28);
      border-radius: 999px;
    }
    .cc-body::-webkit-scrollbar-thumb:hover,
    .cc-mention-popup::-webkit-scrollbar-thumb:hover {
      background: rgba(212, 175, 55, 0.55);
    }
    .cc-body::-webkit-scrollbar-button,
    .cc-mention-popup::-webkit-scrollbar-button {
      display: none;
    }
    .cc-msg {
      max-width: 84%;
      padding: 5px 9px;
      border-radius: 10px;
      background: #1e293b;
      border: 1px solid rgba(148, 163, 184, 0.16);
      align-self: flex-start;
      font-size: 12px;
      line-height: 1.32;
      word-break: break-word;
    }
    .cc-msg.mine {
      align-self: flex-end;
      background: #1e3a8a;
      border-color: rgba(56, 189, 248, 0.35);
    }
    .cc-msg-meta {
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 10px;
      font-size: 10.5px;
      color: #94a3b8;
      margin-bottom: 4px;
    }
    .cc-msg-sender { font-weight: 700; color: #7dd3fc; }
    .cc-msg.mine .cc-msg-sender { color: #fde68a; }
    .cc-reply-quote {
      font-size: 11px;
      color: #cbd5e1;
      background: rgba(15, 23, 42, 0.55);
      border-left: 3px solid #38bdf8;
      padding: 3px 7px;
      border-radius: 4px;
      margin-bottom: 5px;
    }
    .cc-msg-actions {
      display: flex;
      justify-content: flex-end;
      gap: 8px;
      margin-top: 4px;
      font-size: 10.5px;
    }
    .cc-msg-actions button {
      background: none;
      border: none;
      color: #94a3b8;
      cursor: pointer;
      padding: 0;
      font-size: 11px;
    }
    .cc-msg-actions button:hover { color: #38bdf8; }
    .cc-media-img {
      max-width: 100%;
      max-height: 210px;
      border-radius: 8px;
      margin-top: 5px;
      cursor: pointer;
      display: block;
    }
    .cc-media-audio { width: 100%; height: 34px; margin-top: 5px; }

    .cc-peer-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 10px 12px;
      border-radius: 10px;
      background: #1e293b;
      border: 1px solid rgba(148, 163, 184, 0.16);
      cursor: pointer;
    }
    .cc-peer-row:hover { border-color: #38bdf8; background: rgba(30, 58, 138, 0.45); }
    .cc-peer-sub {
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 6px 12px;
      background: #162036;
      border-bottom: 1px solid rgba(148, 163, 184, 0.16);
      font-size: 12px;
      font-weight: 700;
    }

    .cc-reply-bar {
      display: none;
      align-items: center;
      justify-content: space-between;
      padding: 5px 10px;
      background: #172554;
      border-top: 1px solid rgba(56, 189, 248, 0.35);
      font-size: 11px;
      color: #bae6fd;
    }
    .cc-compose {
      position: relative;
      display: flex;
      align-items: center;
      gap: 6px;
      padding: 8px 10px;
      background: #1e293b;
      border-top: 1px solid rgba(148, 163, 184, 0.2);
    }
    .cc-mention-popup {
      display: none;
      position: absolute;
      left: 10px;
      right: 10px;
      bottom: calc(100% + 4px);
      max-height: 175px;
      overflow-y: auto;
      background: #0f172a;
      border: 1px solid rgba(56, 189, 248, 0.4);
      border-radius: 10px;
      box-shadow: 0 -8px 24px rgba(0, 0, 0, 0.55);
      z-index: 30;
      padding: 4px;
    }
    .cc-mention-item {
      display: flex;
      align-items: center;
      gap: 8px;
      width: 100%;
      padding: 7px 10px;
      border: none;
      border-radius: 7px;
      background: transparent;
      color: #f8fafc;
      font-size: 12.5px;
      text-align: left;
      cursor: pointer;
    }
    .cc-mention-item:hover,
    .cc-mention-item.active {
      background: rgba(37, 99, 235, 0.35);
    }
    .cc-mention-avatar {
      width: 22px;
      height: 22px;
      border-radius: 50%;
      background: #2563eb;
      color: #fff;
      font-size: 11px;
      font-weight: 700;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      flex-shrink: 0;
    }
    .cc-mention-tag {
      color: #38bdf8;
      font-weight: 700;
    }
    .cc-msg.mine .cc-mention-tag {
      color: #fde047;
    }
    .cc-compose input[type="text"] {
      flex: 1;
      padding: 7px 10px;
      border-radius: 8px;
      border: 1px solid rgba(148, 163, 184, 0.3);
      background: #0f172a;
      color: #f8fafc;
      font-size: 12.5px;
      outline: none;
    }
    .cc-compose button {
      border: none;
      border-radius: 8px;
      padding: 7px 10px;
      font-size: 13px;
      cursor: pointer;
      background: rgba(255, 255, 255, 0.1);
      color: #f8fafc;
    }
    .cc-compose button.send { background: #2563eb; font-weight: 700; font-size: 12px; }
    .cc-compose button.rec { background: #dc2626; }
    .cc-voice-bar {
      display: none;
      align-items: center;
      gap: 8px;
      padding: 8px 10px;
      background: #1e293b;
      border-top: 1px solid rgba(56, 189, 248, 0.35);
    }
    .cc-voice-bar.active { display: flex; }
    .cc-voice-btn {
      border: none;
      border-radius: 8px;
      width: 32px;
      height: 32px;
      font-size: 14px;
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      flex-shrink: 0;
    }
    .cc-voice-del { background: rgba(239, 68, 68, 0.18); color: #f87171; }
    .cc-voice-pause { background: rgba(255, 255, 255, 0.1); color: #fde047; }
    .cc-voice-send { background: #10b981; color: #ffffff; font-weight: 800; }
    .cc-voice-timer {
      font-size: 12px;
      font-weight: 700;
      color: #f87171;
      min-width: 38px;
      font-variant-numeric: tabular-nums;
    }
    .cc-voice-wave {
      flex: 1;
      height: 28px;
      background: rgba(15, 23, 42, 0.65);
      border-radius: 8px;
    }
      .cc-toast {
      position: fixed;
      bottom: 74px;
      left: 20px;
      z-index: 10000;
      background: #0f172a;
      border: 1px solid #38bdf8;
      color: #f8fafc;
      padding: 9px 13px;
      border-radius: 12px;
      font-size: 12px;
      font-weight: 600;
      box-shadow: 0 12px 30px rgba(0, 0, 0, 0.5);
      cursor: pointer;
      display: none;
      max-width: 300px;
    }

    .cc-auth-overlay {
      position: fixed;
      inset: 0;
      z-index: 10000;
      background:
        radial-gradient(circle at 25% 20%, rgba(212, 175, 55, 0.14), transparent 45%),
        radial-gradient(circle at 80% 80%, rgba(37, 99, 235, 0.18), transparent 45%),
        rgba(2, 6, 23, 0.78);
      backdrop-filter: blur(12px);
      -webkit-backdrop-filter: blur(12px);
      display: none;
      align-items: center;
      justify-content: center;
      padding: 16px;
    }
    .cc-auth-overlay.open { display: flex; }
    .cc-auth-card {
      position: relative;
      overflow: hidden;
      width: 368px;
      max-width: 94vw;
      background: linear-gradient(160deg, rgba(15, 23, 42, 0.96) 0%, rgba(7, 11, 22, 0.98) 100%);
      border: 1px solid rgba(212, 175, 55, 0.28);
      border-radius: 20px;
      padding: 26px 24px 22px;
      color: #f8fafc;
      display: flex;
      flex-direction: column;
      gap: 14px;
      box-shadow:
        0 30px 70px rgba(0, 0, 0, 0.65),
        inset 0 1px 0 rgba(255, 255, 255, 0.08);
      animation: ccAuthPop 0.22s ease-out;
    }
    .cc-auth-card::before {
      content: '';
      position: absolute;
      top: 0;
      left: 0;
      right: 0;
      height: 2px;
      background: linear-gradient(90deg, transparent, #d4af37, #f5e29c, #d4af37, transparent);
    }
    @keyframes ccAuthPop {
      from { opacity: 0; transform: translateY(10px) scale(0.97); }
      to   { opacity: 1; transform: translateY(0) scale(1); }
    }
    .cc-auth-head {
      display: flex;
      justify-content: space-between;
      align-items: flex-start;
      gap: 12px;
    }
    .cc-auth-brand {
      display: flex;
      align-items: center;
      gap: 12px;
    }
    .cc-auth-emblem {
      width: 42px;
      height: 42px;
      border-radius: 12px;
      background: linear-gradient(145deg, rgba(212, 175, 55, 0.22), rgba(212, 175, 55, 0.05));
      border: 1px solid rgba(212, 175, 55, 0.42);
      display: flex;
      align-items: center;
      justify-content: center;
      color: #f5d87e;
      box-shadow: 0 6px 18px rgba(212, 175, 55, 0.16);
      flex-shrink: 0;
    }
    .cc-auth-title {
      font-size: 16px;
      font-weight: 700;
      letter-spacing: 0.2px;
      color: #ffffff;
      line-height: 1.25;
    }
    .cc-auth-sub {
      font-size: 11.5px;
      color: #94a3b8;
      margin-top: 2px;
    }
    .cc-auth-close {
      width: 30px;
      height: 30px;
      border-radius: 999px;
      border: 1px solid rgba(148, 163, 184, 0.18);
      background: rgba(255, 255, 255, 0.04);
      color: #94a3b8;
      cursor: pointer;
      display: flex;
      align-items: center;
      justify-content: center;
      font-size: 13px;
      transition: all 0.18s ease;
    }
    .cc-auth-close:hover {
      background: rgba(248, 113, 113, 0.14);
      border-color: rgba(248, 113, 113, 0.35);
      color: #fecaca;
    }
    .cc-auth-tabs {
      display: flex;
      gap: 4px;
      padding: 4px;
      border-radius: 12px;
      background: rgba(2, 6, 23, 0.65);
      border: 1px solid rgba(148, 163, 184, 0.14);
    }
    .cc-auth-tabs .cc-tab {
      flex: 1;
      padding: 8px 10px;
      border-radius: 9px;
      border: none;
      background: transparent;
      color: #94a3b8;
      font-size: 12.5px;
      font-weight: 600;
      letter-spacing: 0.2px;
      cursor: pointer;
      transition: all 0.2s ease;
    }
    .cc-auth-tabs .cc-tab:hover {
      color: #e2e8f0;
    }
    .cc-auth-tabs .cc-tab.active {
      background: linear-gradient(135deg, #d4af37 0%, #b88a1e 100%);
      color: #0b1120;
      font-weight: 700;
      box-shadow: 0 4px 14px rgba(212, 175, 55, 0.28);
    }
    .cc-auth-field {
      position: relative;
      display: flex;
      align-items: center;
    }
    .cc-auth-ico {
      position: absolute;
      left: 12px;
      color: #64748b;
      pointer-events: none;
      display: flex;
      align-items: center;
      transition: color 0.18s ease;
    }
    .cc-auth-card input {
      width: 100%;
      padding: 11px 12px 11px 38px;
      border-radius: 11px;
      border: 1px solid rgba(148, 163, 184, 0.2);
      background: rgba(2, 6, 23, 0.55);
      color: #f8fafc;
      font-size: 13.5px;
      box-sizing: border-box;
      outline: none;
      transition: border-color 0.2s ease, box-shadow 0.2s ease, background 0.2s ease;
    }
    .cc-auth-card input::placeholder { color: #64748b; }
    .cc-auth-card input:focus {
      border-color: rgba(212, 175, 55, 0.72);
      background: rgba(2, 6, 23, 0.8);
      box-shadow: 0 0 0 3px rgba(212, 175, 55, 0.14);
    }
    .cc-auth-field:focus-within .cc-auth-ico { color: #f5d87e; }
    .cc-auth-card input[type="password"]::-ms-reveal,
    .cc-auth-card input[type="password"]::-ms-clear { display: none; }
    .cc-auth-eye {
      position: absolute;
      right: 10px;
      background: none;
      border: none;
      color: #64748b;
      cursor: pointer;
      padding: 4px;
      display: flex;
      align-items: center;
      border-radius: 6px;
      transition: color 0.18s ease;
    }
    .cc-auth-eye:hover { color: #f5d87e; }
    .cc-auth-submit {
      margin-top: 2px;
      padding: 12px 14px;
      border-radius: 12px;
      border: none;
      background: linear-gradient(135deg, #e5c65c 0%, #c89a25 100%);
      color: #0b1120;
      font-size: 13.5px;
      font-weight: 800;
      letter-spacing: 0.3px;
      cursor: pointer;
      box-shadow: 0 10px 24px rgba(212, 175, 55, 0.26);
      transition: transform 0.16s ease, box-shadow 0.2s ease, filter 0.2s ease;
    }
    .cc-auth-submit:hover {
      transform: translateY(-1px);
      filter: brightness(1.06);
      box-shadow: 0 14px 28px rgba(212, 175, 55, 0.36);
    }
    .cc-auth-submit:active { transform: translateY(0); }
    .cc-auth-err {
      color: #fca5a5;
      background: rgba(239, 68, 68, 0.12);
      border: 1px solid rgba(239, 68, 68, 0.28);
      border-radius: 9px;
      padding: 7px 10px;
      font-size: 11.5px;
      display: none;
    }
    .cc-auth-foot {
      text-align: center;
      font-size: 10.5px;
      color: #64748b;
      letter-spacing: 0.25px;
    }
    .cc-ctx-menu {
      position: fixed;
      z-index: 10001;
      min-width: 145px;
      background: #1e293b;
      border: 1px solid rgba(56, 189, 248, 0.4);
      border-radius: 10px;
      padding: 5px;
      box-shadow: 0 12px 30px rgba(0, 0, 0, 0.55);
      display: none;
      flex-direction: column;
      gap: 3px;
      font-family: "Inter", "Segoe UI", sans-serif;
    }
    .cc-ctx-menu button {
      background: none;
      border: none;
      color: #f8fafc;
      text-align: left;
      padding: 7px 10px;
      border-radius: 7px;
      font-size: 12px;
      font-weight: 600;
      cursor: pointer;
    }
    .cc-ctx-menu button:hover { background: rgba(56, 189, 248, 0.2); }
    .cc-ctx-menu button.del { color: #f87171; }
    .cc-ctx-menu button.del:hover { background: rgba(239, 68, 68, 0.2); }
    .cc-online-dot {
      display: inline-block;
      width: 9px;
      height: 9px;
      border-radius: 50%;
      background: #22c55e;
      box-shadow: 0 0 7px rgba(34, 197, 94, 0.9);
      margin-left: 6px;
      vertical-align: middle;
    }
    .cc-call-popup {
      position: fixed;
      top: 20px;
      right: 20px;
      z-index: 10002;
      width: 290px;
      max-width: calc(100vw - 32px);
      background: #0f172a;
      border: 1px solid rgba(56, 189, 248, 0.55);
      border-radius: 14px;
      padding: 14px;
      color: #f8fafc;
      box-shadow: 0 20px 50px rgba(0, 0, 0, 0.7);
      display: none;
      flex-direction: column;
      gap: 10px;
      font-family: "Inter", "Segoe UI", sans-serif;
    }
    .cc-call-popup.open { display: flex; }
    @keyframes ccRingPulse {
      0%, 100% { box-shadow: 0 20px 50px rgba(0, 0, 0, 0.7), 0 0 0 0 rgba(34, 197, 94, 0.6); border-color: #22c55e; }
      50% { box-shadow: 0 20px 50px rgba(0, 0, 0, 0.7), 0 0 0 10px rgba(34, 197, 94, 0); border-color: #38bdf8; }
    }
    .cc-call-popup.ringing { animation: ccRingPulse 1.2s infinite; }
    .cc-call-actions { display: flex; gap: 8px; }
    .cc-call-btn {
      flex: 1;
      border: none;
      border-radius: 9px;
      padding: 8px 10px;
      font-size: 12px;
      font-weight: 700;
      cursor: pointer;
      color: #fff;
    }
    .cc-call-btn.attend { background: #16a34a; }
    .cc-call-btn.decline { background: #dc2626; }
    .cc-call-btn.mute { background: #334155; }
    .cc-call-btn.mute.muted { background: #d97706; }
  `;
    document.head.appendChild(style);

    const fab = document.createElement('button');
    fab.className = 'cc-fab';
    fab.type = 'button';
    fab.title = 'Left-click: Group Chat | Right-click: Send / Security Code';
    fab.innerHTML = `🕒<span class="cc-fab-dot"></span>`;
    if (localStorage.getItem('cc_missed_call') === '1') {
        fab.classList.add('has-missed');
    }
    document.body.appendChild(fab);

    const panel = document.createElement('div');
    panel.className = 'cc-panel';
    panel.innerHTML = `
    <div class="cc-hdr">
      <div class="cc-tabs">
        <button type="button" class="cc-tab active" id="ccTabGroup">Group</button>
        <button type="button" class="cc-tab" id="ccTabPrivate">Private</button>
      </div>
      <div class="cc-hdr-actions">
        <button type="button" class="cc-icon-btn" id="ccMuteBtn" title="Mute / Unmute Public & Private Alerts">🔔</button>
        <button type="button" class="cc-icon-btn" id="ccLockBtn" title="Unlock Private Chat / Login">🔒 Login</button>
        <button type="button" class="cc-icon-btn" id="ccRefreshBtn" title="Refresh">↻</button>
        <button type="button" class="cc-icon-btn" id="ccCloseBtn" title="Close">✕</button>
      </div>
    </div>
    <div id="ccPeerBar" class="cc-peer-sub" style="display:none">
      <button type="button" class="cc-icon-btn" id="ccPeerBack">← Back</button>
      <span id="ccPeerTitle"></span>
      <button type="button" class="cc-icon-btn" id="ccPeerCallBtn" title="Voice Call" style="border-color:#22c55e;color:#4ade80">📞 Call</button>
    </div>
    <div class="cc-body" id="ccBody"></div>
    <div class="cc-reply-bar" id="ccReplyBar">
      <span id="ccReplyText" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap"></span>
      <button type="button" id="ccReplyCancel" style="background:none;border:none;color:#f87171;cursor:pointer">✕</button>
    </div>
    <div class="cc-compose" id="ccCompose">
      <div class="cc-mention-popup" id="ccMentionPopup"></div>
      <input type="file" id="ccImgInput" accept="image/*" style="display:none" />
      <button type="button" id="ccImgBtn" title="Send Image">📷</button>
      <button type="button" id="ccMicBtn" title="Record Voice Note">🎤</button>
      <input type="text" id="ccInput" placeholder="Type a message..." />
      <button type="button" class="send" id="ccSendBtn">Send</button>
    </div>
    <div class="cc-voice-bar" id="ccVoiceBar">
      <button type="button" class="cc-voice-btn cc-voice-del" id="ccVoiceDel" title="Delete Recording">🗑</button>
      <span class="cc-voice-timer" id="ccVoiceTimer">0:00</span>
      <canvas class="cc-voice-wave" id="ccWaveCanvas" width="190" height="28"></canvas>
      <button type="button" class="cc-voice-btn cc-voice-pause" id="ccVoicePause" title="Pause / Resume">⏸</button>
      <button type="button" class="cc-voice-btn cc-voice-send" id="ccVoiceSend" title="Send Voice Note">➤</button>
    </div>
  `;
    document.body.appendChild(panel);

    const authModal = document.createElement('div');
    authModal.className = 'cc-auth-overlay';
    authModal.innerHTML = `
    <div class="cc-auth-card">
      <div class="cc-auth-head">
        <div class="cc-auth-brand">
          <div class="cc-auth-emblem" aria-hidden="true">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">
              <rect x="4" y="11" width="16" height="10" rx="2.5"></rect>
              <path d="M8 11V7a4 4 0 0 1 8 0v4"></path>
            </svg>
          </div>
          <div>
            <div class="cc-auth-title">Chat Security Code</div>
            <div class="cc-auth-sub">Protected workspace messaging</div>
          </div>
        </div>
        <button type="button" id="ccAuthClose" class="cc-auth-close" aria-label="Close">✕</button>
      </div>
      <div class="cc-auth-tabs">
        <button type="button" class="cc-tab active" id="ccModeLogin">Login</button>
        <button type="button" class="cc-tab" id="ccModeSignup">Sign Up</button>
      </div>
      <div class="cc-auth-field">
        <span class="cc-auth-ico" aria-hidden="true">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
            <circle cx="12" cy="8" r="4"></circle>
            <path d="M4 20a8 8 0 0 1 16 0"></path>
          </svg>
        </span>
        <input type="text" id="ccAuthName" placeholder="Your Name" autocomplete="off" />
      </div>
      <div class="cc-auth-field">
        <span class="cc-auth-ico" aria-hidden="true">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
            <circle cx="8" cy="15" r="4"></circle>
            <path d="M10.85 12.15 19 4M15 8l3 3"></path>
          </svg>
        </span>
        <input type="password" id="ccAuthCode" placeholder="Security Code" autocomplete="off" style="padding-right:38px" />
        <button type="button" id="ccAuthEye" class="cc-auth-eye" aria-label="Show or hide code">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
            <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7Z"></path>
            <circle cx="12" cy="12" r="3"></circle>
          </svg>
        </button>
      </div>
      <div class="cc-auth-err" id="ccAuthErr"></div>
      <button type="button" id="ccAuthSubmit" class="cc-auth-submit">Unlock &amp; Continue</button>
      <div class="cc-auth-foot">End-to-end encrypted session</div>
    </div>
  `;
    document.body.appendChild(authModal);

    const ctxMenu = document.createElement('div');
    ctxMenu.className = 'cc-ctx-menu';
    document.body.appendChild(ctxMenu);
    document.addEventListener('click', () => {
        ctxMenu.style.display = 'none';
    });

    let currentMode = 'group';
    let activePeer = null;
    let replyState = null;
    let authMode = 'login';
    let sessionUser = null;
    let sessionToken = localStorage.getItem('cc_token') || '';
    let privateKeyObj = null;
    let mediaRecorder = null;
    let audioChunks = [];
    let pendingMedia = null;
    const blobCache = new Map();
    const textCache = new Map();

    const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;
    async function maybeRefreshChatToken() {
        if (!sessionToken) return;
        const lastRef = Number(localStorage.getItem('cc_last_refresh') || 0);
        if (Date.now() - lastRef <= 24 * 3600 * 1000) return;
        localStorage.setItem('cc_last_refresh', String(Date.now()));
        try {
            const r = await fetch('/py/clock-chat/auth/refresh', {
                method: 'POST',
                headers: { Authorization: `Bearer ${sessionToken}` },
            });
            if (r.ok) {
                const d = await r.json();
                if (d.token) {
                    sessionToken = d.token;
                    localStorage.setItem('cc_token', sessionToken);
                    if (typeof connectLiveStream === 'function') connectLiveStream();
                }
            } else if (r.status === 401) {
                lockSession();
            }
        } catch {}
    }

    function touchChatActivity() {
        if (!sessionToken) return;
        localStorage.setItem('cc_last_active', String(Date.now()));
        maybeRefreshChatToken();
    }

    let lastTouchTs = 0;
    ['click', 'keydown'].forEach((evName) => {
        document.addEventListener(
            evName,
            () => {
                const now = Date.now();
                if (sessionToken && now - lastTouchTs > 60000) {
                    lastTouchTs = now;
                    touchChatActivity();
                }
            },
            { passive: true },
        );
    });

    try {
        const lastActive = Number(localStorage.getItem('cc_last_active') || 0);
        const savedUser = localStorage.getItem('cc_user');
        const savedPriv = localStorage.getItem('cc_priv_jwk');
        if (savedUser && sessionToken && savedPriv) {
            if (lastActive && Date.now() - lastActive > SEVEN_DAYS_MS) {
                localStorage.removeItem('cc_token');
                localStorage.removeItem('cc_user');
                localStorage.removeItem('cc_priv_jwk');
                localStorage.removeItem('cc_last_active');
                sessionToken = '';
            } else {
                touchChatActivity();
                sessionUser = JSON.parse(savedUser);
                crypto.subtle
                    .importKey('jwk', JSON.parse(savedPriv), { name: 'RSA-OAEP', hash: 'SHA-256' }, false, ['decrypt'])
                    .then(async (k) => {
                        privateKeyObj = k;
                        updateLockUI();
                        const lastRef = Number(localStorage.getItem('cc_last_refresh') || 0);
                        if (Date.now() - lastRef > 12 * 3600 * 1000) {
                            const r = await fetch('/py/clock-chat/auth/refresh', {
                                method: 'POST',
                                headers: { Authorization: `Bearer ${sessionToken}` },
                            });
                            if (r.ok) {
                                const d = await r.json();
                                if (d.token) {
                                    sessionToken = d.token;
                                    localStorage.setItem('cc_token', sessionToken);
                                    localStorage.setItem('cc_last_refresh', String(Date.now()));
                                }
                            }
                        }
                    })
                    .catch(() => lockSession());
            }
        }
    } catch {}

    function escHtml(s) {
        return String(s || '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;');
    }

    function fmtTime(iso) {
        if (!iso) return '';
        try {
            const d = new Date(iso);
            return d.toLocaleString([], { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });
        } catch {
            return '';
        }
    }

    function b64FromBuf(buf) {
        const bytes = new Uint8Array(buf);
        let bin = '';
        for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
        return btoa(bin);
    }

    function bufFromB64(b64) {
        const bin = atob(b64);
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        return bytes.buffer;
    }

    async function deriveWrapKey(code, saltBytes, usages) {
        const baseKey = await crypto.subtle.importKey('raw', new TextEncoder().encode(code), 'PBKDF2', false, [
            'deriveKey',
        ]);
        return crypto.subtle.deriveKey(
            { name: 'PBKDF2', salt: saltBytes, iterations: 100000, hash: 'SHA-256' },
            baseKey,
            { name: 'AES-GCM', length: 256 },
            false,
            usages,
        );
    }

    async function generateAndEncryptKeys(code) {
        const kp = await crypto.subtle.generateKey(
            { name: 'RSA-OAEP', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' },
            true,
            ['encrypt', 'decrypt'],
        );
        const pubJwk = await crypto.subtle.exportKey('jwk', kp.publicKey);
        const privJwk = await crypto.subtle.exportKey('jwk', kp.privateKey);
        const salt = crypto.getRandomValues(new Uint8Array(16));
        const iv = crypto.getRandomValues(new Uint8Array(12));
        const wrapKey = await deriveWrapKey(code, salt, ['encrypt']);
        const encPriv = await crypto.subtle.encrypt(
            { name: 'AES-GCM', iv },
            wrapKey,
            new TextEncoder().encode(JSON.stringify(privJwk)),
        );
        return {
            kp,
            privJwk,
            public_key_jwk: JSON.stringify(pubJwk),
            enc_private_key: JSON.stringify({ s: b64FromBuf(salt), i: b64FromBuf(iv), d: b64FromBuf(encPriv) }),
        };
    }

    async function unlockPrivateKey(encStr, code) {
        const obj = JSON.parse(encStr);
        const wrapKey = await deriveWrapKey(code, new Uint8Array(bufFromB64(obj.s)), ['decrypt']);
        const dec = await crypto.subtle.decrypt(
            { name: 'AES-GCM', iv: new Uint8Array(bufFromB64(obj.i)) },
            wrapKey,
            bufFromB64(obj.d),
        );
        const privJwk = JSON.parse(new TextDecoder().decode(dec));
        const keyObj = await crypto.subtle.importKey('jwk', privJwk, { name: 'RSA-OAEP', hash: 'SHA-256' }, false, [
            'decrypt',
        ]);
        return { keyObj, privJwk };
    }

    async function encryptForPair(plainBytes, senderPubJwkStr, recipPubJwkStr) {
        const aesKey = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, true, ['encrypt', 'decrypt']);
        const iv = crypto.getRandomValues(new Uint8Array(12));
        const cipherBuf = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, aesKey, plainBytes);
        const rawAes = await crypto.subtle.exportKey('raw', aesKey);

        const sPub = await crypto.subtle.importKey(
            'jwk',
            JSON.parse(senderPubJwkStr),
            { name: 'RSA-OAEP', hash: 'SHA-256' },
            false,
            ['encrypt'],
        );
        const rPub = await crypto.subtle.importKey(
            'jwk',
            JSON.parse(recipPubJwkStr),
            { name: 'RSA-OAEP', hash: 'SHA-256' },
            false,
            ['encrypt'],
        );
        const kS = await crypto.subtle.encrypt({ name: 'RSA-OAEP' }, sPub, rawAes);
        const kR = await crypto.subtle.encrypt({ name: 'RSA-OAEP' }, rPub, rawAes);
        return {
            iv: b64FromBuf(iv),
            cipherBuf,
            keySender: b64FromBuf(kS),
            keyRecip: b64FromBuf(kR),
        };
    }

    async function decryptPrivateText(msg) {
        if (textCache.has(msg.id)) return textCache.get(msg.id);
        if (!privateKeyObj || !sessionUser) return '🔒 Encrypted';
        try {
            const boxStr = msg.sender_id === sessionUser.id ? msg.cipher_sender : msg.cipher_recipient;
            const box = JSON.parse(boxStr);
            const rawAes = await crypto.subtle.decrypt({ name: 'RSA-OAEP' }, privateKeyObj, bufFromB64(box.k));
            const aesKey = await crypto.subtle.importKey('raw', rawAes, 'AES-GCM', false, ['decrypt']);
            const plain = await crypto.subtle.decrypt(
                { name: 'AES-GCM', iv: new Uint8Array(bufFromB64(box.i)) },
                aesKey,
                bufFromB64(box.d),
            );
            const decoded = new TextDecoder().decode(plain);
            textCache.set(msg.id, decoded);
            return decoded;
        } catch {
            return '⚠️ Unable to decrypt';
        }
    }

    async function decryptPrivateMedia(msg) {
        if (blobCache.has(msg.id)) return blobCache.get(msg.id);
        if (!privateKeyObj || !sessionUser || !msg.media_path || !msg.media_enc_meta) return null;
        try {
            const meta = JSON.parse(msg.media_enc_meta);
            const wrapB64 = msg.sender_id === sessionUser.id ? meta.ks : meta.kr;
            const rawAes = await crypto.subtle.decrypt({ name: 'RSA-OAEP' }, privateKeyObj, bufFromB64(wrapB64));
            const aesKey = await crypto.subtle.importKey('raw', rawAes, 'AES-GCM', false, ['decrypt']);
            const resp = await fetch(msg.media_path);
            const encBuf = await resp.arrayBuffer();
            const plainBuf = await crypto.subtle.decrypt(
                { name: 'AES-GCM', iv: new Uint8Array(bufFromB64(meta.i)) },
                aesKey,
                encBuf,
            );
            const url = URL.createObjectURL(new Blob([plainBuf], { type: meta.mime || 'application/octet-stream' }));
            blobCache.set(msg.id, url);
            return url;
        } catch {
            return null;
        }
    }

    function updateLockUI() {
        const btn = document.getElementById('ccLockBtn');
        if (sessionUser && privateKeyObj) {
            btn.textContent = `🔓 ${sessionUser.username}`;
            btn.classList.add('unlocked');
            btn.title = 'Click to Lock / Logout';
        } else {
            btn.textContent = '🔒 Login';
            btn.classList.remove('unlocked');
            btn.title = 'Unlock Private Chat / Login';
        }
    }

    function lockSession() {
        sessionUser = null;
        sessionToken = '';
        privateKeyObj = null;
        textCache.clear();
        blobCache.forEach((u) => {
            try {
                URL.revokeObjectURL(u);
            } catch {}
        });
        blobCache.clear();
        localStorage.removeItem('cc_token');
        localStorage.removeItem('cc_user');
        localStorage.removeItem('cc_priv_jwk');
        activePeer = null;
        updateLockUI();
        if (typeof connectLiveStream === 'function') connectLiveStream(true);
        if (currentMode === 'private') renderCurrentView();
    }

    function openAuthModal(focusComposeAfter = false) {
        authModal.dataset.focusAfter = focusComposeAfter ? '1' : '';
        document.getElementById('ccAuthErr').style.display = 'none';
        document.getElementById('ccAuthName').value = sessionUser?.username || '';
        document.getElementById('ccAuthCode').value = '';
        authModal.classList.add('open');
        setTimeout(() => document.getElementById('ccAuthName').focus(), 80);
    }

    function setReply(msgId, preview) {
        replyState = { id: msgId, preview: (preview || 'Media').slice(0, 80) };
        document.getElementById('ccReplyText').textContent = `Replying: ${replyState.preview}`;
        document.getElementById('ccReplyBar').style.display = 'flex';
        document.getElementById('ccInput').focus();
    }

    function clearReply() {
        replyState = null;
        document.getElementById('ccReplyBar').style.display = 'none';
    }

    async function renderMessages(list, isPrivate) {
        const body = document.getElementById('ccBody');
        if (!list.length) {
            body.innerHTML = `<div style="text-align:center;color:#94a3b8;font-size:12px;margin:auto">No messages yet. Say hello!</div>`;
            return;
        }
        const items = [];
        for (const m of list) {
            const mine = sessionUser && m.sender_id === sessionUser.id;
            const text = isPrivate ? await decryptPrivateText(m) : m.body_text || '';
            let mediaHtml = '';
            if (m.media_path) {
                const src = isPrivate ? await decryptPrivateMedia(m) : m.media_path;
                if (src) {
                    if (m.media_type === 'image') {
                        mediaHtml = `<img src="${src}" class="cc-media-img" onclick="window.open('${src}','_blank')" />`;
                    } else if (m.media_type === 'audio') {
                        mediaHtml = `<audio controls src="${src}" class="cc-media-audio"></audio>`;
                    }
                }
            }
            const replyHtml = m.reply_preview ? `<div class="cc-reply-quote">${escHtml(m.reply_preview)}</div>` : '';
            const previewForReply = text || (m.media_type === 'audio' ? 'Voice note' : 'Image');
            items.push(`
        <div class="cc-msg ${mine ? 'mine' : ''}"
             data-msg-id="${m.id}"
             data-mine="${mine ? '1' : '0'}"
             data-reply-txt="${escHtml(previewForReply)}"
             data-raw-txt="${escHtml(text)}">
          ${!isPrivate ? `<div class="cc-msg-meta" style="margin-bottom:2px;font-size:10px"><span class="cc-msg-sender">${escHtml(m.sender_name)}</span></div>` : ''}
          ${replyHtml}
          ${
              text
                  ? text === '📵 Missed voice call'
                      ? `<div style="color:#fca5a5;font-weight:700;font-size:12px">📵 Missed voice call</div>`
                      : `<div>${escHtml(text).replace(/(^|\s)(@[A-Za-z0-9_.-]+)/g, '$1<span class="cc-mention-tag">$2</span>')}</div>`
                  : ''
          }
          ${mediaHtml}
          <div class="cc-msg-actions" style="margin-top:2px;align-items:center;gap:6px;font-size:9.5px;color:#94a3b8">
            <span>${escHtml(fmtTime(m.created_at))}</span>
            <button type="button" data-reply-id="${m.id}" data-reply-txt="${escHtml(previewForReply)}" title="Reply" style="font-size:10px">↩</button>
            ${mine ? `<button type="button" data-del-id="${m.id}" title="Delete" style="color:#f87171;font-size:10px">🗑</button>` : ''}
          </div>
        </div>
      `);
        }
        body.innerHTML = items.join('');
        body.scrollTop = body.scrollHeight;

        async function deleteMessageById(id) {
            const res = await fetch(`/py/clock-chat/message/${id}`, {
                method: 'DELETE',
                headers: { Authorization: `Bearer ${sessionToken}` },
            });
            if (res.status === 401) {
                lockSession();
                openAuthModal(false);
                return;
            }
            renderCurrentView();
        }

        body.querySelectorAll('[data-reply-id]').forEach((b) => {
            b.onclick = () => setReply(Number(b.dataset.replyId), b.dataset.replyTxt);
        });
        body.querySelectorAll('[data-del-id]').forEach((b) => {
            b.onclick = () => deleteMessageById(b.dataset.delId);
        });
        body.querySelectorAll('.cc-msg').forEach((el) => {
            el.oncontextmenu = (e) => {
                e.preventDefault();
                e.stopPropagation();
                const msgId = Number(el.dataset.msgId);
                const isMine = el.dataset.mine === '1';
                const rTxt = el.dataset.replyTxt || 'Message';
                const rawTxt = el.dataset.rawTxt || '';
                const canDelete = isMine || !sessionUser;

                ctxMenu.innerHTML = `
          <button type="button" id="ccCtxReply">↩ Reply</button>
          ${rawTxt ? `<button type="button" id="ccCtxCopy">📋 Copy Text</button>` : ''}
          ${canDelete ? `<button type="button" class="del" id="ccCtxDel">${isMine ? '🗑 Delete Message' : '🔒 Unlock & Delete'}</button>` : ''}
        `;
                ctxMenu.style.display = 'flex';
                const x = Math.min(e.clientX, window.innerWidth - 165);
                const y = Math.min(e.clientY, window.innerHeight - 130);
                ctxMenu.style.left = `${Math.max(8, x)}px`;
                ctxMenu.style.top = `${Math.max(8, y)}px`;

                document.getElementById('ccCtxReply').onclick = () => {
                    ctxMenu.style.display = 'none';
                    setReply(msgId, rTxt);
                };
                const copyBtn = document.getElementById('ccCtxCopy');
                if (copyBtn) {
                    copyBtn.onclick = () => {
                        ctxMenu.style.display = 'none';
                        navigator.clipboard?.writeText(rawTxt);
                    };
                }
                const delBtn = document.getElementById('ccCtxDel');
                if (delBtn) {
                    delBtn.onclick = () => {
                        ctxMenu.style.display = 'none';
                        if (!sessionUser || !privateKeyObj) {
                            openAuthModal(false);
                        } else {
                            deleteMessageById(msgId);
                        }
                    };
                }
            };
        });
    }

    async function renderCurrentView() {
        const body = document.getElementById('ccBody');
        const peerBar = document.getElementById('ccPeerBar');
        const compose = document.getElementById('ccCompose');
        document.getElementById('ccTabGroup').classList.toggle('active', currentMode === 'group');
        document.getElementById('ccTabPrivate').classList.toggle('active', currentMode === 'private');

        if (currentMode === 'group') {
            peerBar.style.display = 'none';
            compose.style.display = 'flex';
            body.innerHTML = `<div style="text-align:center;color:#94a3b8;font-size:12px;margin:auto">Loading group chat...</div>`;
            const res = await fetch('/py/clock-chat/group');
            const data = await res.json();
            await renderMessages(data.messages || [], false);
            return;
        }

        if (!sessionUser || !privateKeyObj) {
            peerBar.style.display = 'none';
            compose.style.display = 'none';
            body.innerHTML = `
        <div style="text-align:center;margin:auto;padding:16px">
          <div style="font-size:28px;margin-bottom:8px">🔒</div>
          <div style="font-size:13px;font-weight:700;margin-bottom:6px">Private Encrypted Chats</div>
          <div style="font-size:11.5px;color:#94a3b8;margin-bottom:12px">Tap the Lock icon or button below to enter your Security Code.</div>
          <button type="button" id="ccUnlockCenter" style="padding:8px 16px;border-radius:8px;border:none;background:#2563eb;color:#fff;font-weight:700;cursor:pointer">🔓 Unlock Private Chat</button>
        </div>
      `;
            document.getElementById('ccUnlockCenter').onclick = () => openAuthModal(false);
            return;
        }

        if (!activePeer) {
            peerBar.style.display = 'none';
            compose.style.display = 'none';
            body.innerHTML = `<div style="text-align:center;color:#94a3b8;font-size:12px;margin:auto">Loading contacts...</div>`;
            const res = await fetch('/py/clock-chat/private-threads', {
                headers: { Authorization: `Bearer ${sessionToken}` },
            });
            if (res.status === 401) {
                lockSession();
                return;
            }
            const data = await res.json();
            const threads = data.threads || [];
            if (!threads.length) {
                body.innerHTML = `<div style="text-align:center;color:#94a3b8;font-size:12px;margin:auto">No other registered users yet.</div>`;
                return;
            }

            let pinnedIds = [];
            let readMap = {};
            try {
                pinnedIds = JSON.parse(localStorage.getItem('cc_pinned_peers') || '[]');
            } catch {}
            try {
                readMap = JSON.parse(localStorage.getItem('cc_last_read_map') || '{}');
            } catch {}

            threads.sort((a, b) => {
                const aPin = pinnedIds.includes(a.id) ? 1 : 0;
                const bPin = pinnedIds.includes(b.id) ? 1 : 0;
                if (aPin !== bPin) return bPin - aPin;
                return 0;
            });

            body.innerHTML = threads
                .map((u) => {
                    const isPinned = pinnedIds.includes(u.id);
                    const lastReadId = Number(readMap[String(u.id)] || 0);
                    const hasUnread = Number(u.last_incoming_id || 0) > lastReadId;
                    return `
          <div class="cc-peer-row" data-uid="${u.id}">
            <div>
              <div style="font-size:13px;font-weight:700">${isPinned ? '📌 ' : ''}👤 ${escHtml(u.username)}${u.online ? `<span class="cc-online-dot" title="Online"></span>` : ''}</div>
              <div style="font-size:11px;color:${hasUnread ? '#4ade80' : '#94a3b8'}">${u.last_at ? escHtml(fmtTime(u.last_at)) : 'Tap to start encrypted chat'}</div>
            </div>
            ${
                hasUnread
                    ? `<span class="cc-unread-pill">NEW</span>`
                    : `<span style="font-size:11px;color:#38bdf8">${u.msg_count || 0} ›</span>`
            }
          </div>
        `;
                })
                .join('');

            body.querySelectorAll('.cc-peer-row').forEach((row) => {
                const peerObj = threads.find((x) => x.id === Number(row.dataset.uid));
                row.onclick = () => {
                    activePeer = peerObj;
                    renderCurrentView();
                };
                row.oncontextmenu = (e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    if (!peerObj) return;
                    const isPinned = pinnedIds.includes(peerObj.id);
                    ctxMenu.innerHTML = `
            <button type="button" id="ccPeerPin">${isPinned ? '📌 Unpin Chat' : '📌 Pin Chat to Top'}</button>
            <button type="button" id="ccPeerCall">📞 Make Call</button>
            <button type="button" class="del" id="ccPeerClear">🗑 Clear Chat</button>
          `;
                    ctxMenu.style.display = 'flex';
                    const x = Math.min(e.clientX, window.innerWidth - 175);
                    const y = Math.min(e.clientY, window.innerHeight - 130);
                    ctxMenu.style.left = `${Math.max(8, x)}px`;
                    ctxMenu.style.top = `${Math.max(8, y)}px`;

                    document.getElementById('ccPeerPin').onclick = () => {
                        ctxMenu.style.display = 'none';
                        if (isPinned) {
                            pinnedIds = pinnedIds.filter((id) => id !== peerObj.id);
                        } else {
                            pinnedIds = [peerObj.id, ...pinnedIds.filter((id) => id !== peerObj.id)];
                        }
                        localStorage.setItem('cc_pinned_peers', JSON.stringify(pinnedIds));
                        renderCurrentView();
                    };

                    document.getElementById('ccPeerCall').onclick = () => {
                        ctxMenu.style.display = 'none';
                        if (typeof window.ccStartPeerCall === 'function') {
                            window.ccStartPeerCall(peerObj);
                        } else {
                            alert(`Calling ${peerObj.username}... (Phase 2 WebRTC call setup next)`);
                        }
                    };

                    document.getElementById('ccPeerClear').onclick = async () => {
                        ctxMenu.style.display = 'none';
                        if (!confirm(`Clear all messages with ${peerObj.username}?`)) return;
                        const clrRes = await fetch(`/py/clock-chat/private/${peerObj.id}/clear`, {
                            method: 'DELETE',
                            headers: { Authorization: `Bearer ${sessionToken}` },
                        });
                        if (clrRes.ok) renderCurrentView();
                    };
                };
            });
            return;
        }

        peerBar.style.display = 'flex';
        document.getElementById('ccPeerTitle').textContent = `👤 ${activePeer.username}`;
        compose.style.display = 'flex';
        const res = await fetch(`/py/clock-chat/private/${activePeer.id}`, {
            headers: { Authorization: `Bearer ${sessionToken}` },
        });
        const data = await res.json();
        const msgs = data.messages || [];
        if (msgs.length) {
            try {
                const readMap = JSON.parse(localStorage.getItem('cc_last_read_map') || '{}');
                readMap[String(activePeer.id)] = msgs[msgs.length - 1].id;
                localStorage.setItem('cc_last_read_map', JSON.stringify(readMap));
            } catch {}
        }
        await renderMessages(msgs, true);
    }

    async function compressImage(file) {
        return new Promise((resolve, reject) => {
            const img = new Image();
            const url = URL.createObjectURL(file);
            img.onload = () => {
                const maxW = 960;
                const scale = img.width > maxW ? maxW / img.width : 1;
                const canvas = document.createElement('canvas');
                canvas.width = Math.round(img.width * scale);
                canvas.height = Math.round(img.height * scale);
                canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
                URL.revokeObjectURL(url);
                canvas.toBlob((blob) => resolve(blob), 'image/jpeg', 0.72);
            };
            img.onerror = reject;
            img.src = url;
        });
    }

    async function sendCurrentMessage() {
        if (!sessionUser || !privateKeyObj) {
            openAuthModal(true);
            return;
        }
        const input = document.getElementById('ccInput');
        const txt = input.value.trim();
        if (!txt && !pendingMedia) return;

        const payload = {
            chat_type: currentMode,
            reply_to_id: replyState?.id || null,
            reply_preview: replyState?.preview || null,
        };

        if (currentMode === 'group') {
            payload.body_text = txt;
            if (pendingMedia) {
                payload.media_type = pendingMedia.type;
                payload.media_ext = pendingMedia.ext;
                payload.media_base64 = b64FromBuf(await pendingMedia.blob.arrayBuffer());
            }
        } else {
            if (!activePeer) return;
            payload.recipient_id = activePeer.id;
            const encText = await encryptForPair(
                new TextEncoder().encode(txt || ''),
                sessionUser.public_key_jwk,
                activePeer.public_key_jwk,
            );
            payload.cipher_sender = JSON.stringify({
                i: encText.iv,
                d: b64FromBuf(encText.cipherBuf),
                k: encText.keySender,
            });
            payload.cipher_recipient = JSON.stringify({
                i: encText.iv,
                d: b64FromBuf(encText.cipherBuf),
                k: encText.keyRecip,
            });

            if (pendingMedia) {
                const rawBuf = await pendingMedia.blob.arrayBuffer();
                const encMedia = await encryptForPair(rawBuf, sessionUser.public_key_jwk, activePeer.public_key_jwk);
                payload.media_type = pendingMedia.type;
                payload.media_ext = 'enc';
                payload.media_base64 = b64FromBuf(encMedia.cipherBuf);
                payload.media_enc_meta = JSON.stringify({
                    i: encMedia.iv,
                    ks: encMedia.keySender,
                    kr: encMedia.keyRecip,
                    mime: pendingMedia.mime,
                });
            }
        }

        const res = await fetch('/py/clock-chat/send', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${sessionToken}`,
            },
            body: JSON.stringify(payload),
        });
        if (res.status === 401) {
            lockSession();
            openAuthModal(true);
            return;
        }
        if (res.ok) {
            input.value = '';
            pendingMedia = null;
            document.getElementById('ccImgBtn').style.background = '';
            document.getElementById('ccMicBtn').style.background = '';
            clearReply();
            renderCurrentView();
        }
    }

    const toastEl = document.createElement('div');
    toastEl.className = 'cc-toast';
    document.body.appendChild(toastEl);
    let toastTimer = null;

    let activeAlertAudio = null;
    let alertsMuted = localStorage.getItem('cc_alerts_muted') === '1';

    function updateMuteUI() {
        const muteBtn = document.getElementById('ccMuteBtn');
        if (!muteBtn) return;
        muteBtn.textContent = alertsMuted ? '🔕' : '🔔';
        muteBtn.title = alertsMuted ? 'Alerts OFF (Click to turn ON)' : 'Alerts ON (Click to turn OFF)';
        muteBtn.style.borderColor = alertsMuted ? '#ef4444' : '';
        muteBtn.style.color = alertsMuted ? '#f87171' : '';
    }
    updateMuteUI();

    function hasActiveAlert() {
        const audioPlaying = activeAlertAudio && !activeAlertAudio.paused && !activeAlertAudio.ended;
        return Boolean(audioPlaying) || fab.classList.contains('has-unread') || toastEl.style.display === 'block';
    }

    function stopAlertNow(syncTabs = true) {
        if (activeAlertAudio) {
            try {
                activeAlertAudio.pause();
                activeAlertAudio.currentTime = 0;
            } catch {}
            activeAlertAudio = null;
        }
        if (toastTimer) {
            clearTimeout(toastTimer);
            toastTimer = null;
        }
        fab.classList.remove('has-unread', 'has-missed');
        localStorage.removeItem('cc_missed_call');
        toastEl.style.display = 'none';
        if (syncTabs && chatBus) {
            chatBus.postMessage({ type: 'alert-stop' });
        }
    }

    function playTickTick() {
        if (alertsMuted) return;
        try {
            const ctx = typeof getUnlockedAudioCtx === 'function' ? getUnlockedAudioCtx() : null;
            if (!ctx) return;
            const runTicks = () => {
                const now = ctx.currentTime;
                [0, 0.13].forEach((offset, idx) => {
                    const osc = ctx.createOscillator();
                    const gain = ctx.createGain();
                    osc.type = 'sine';
                    osc.frequency.value = idx === 0 ? 960 : 1180;
                    gain.gain.setValueAtTime(0.22, now + offset);
                    gain.gain.exponentialRampToValueAtTime(0.001, now + offset + 0.055);
                    osc.connect(gain);
                    gain.connect(ctx.destination);
                    osc.start(now + offset);
                    osc.stop(now + offset + 0.06);
                });
            };
            if (ctx.state === 'suspended') {
                ctx.resume()
                    .then(runTicks)
                    .catch(() => {});
            } else {
                runTicks();
            }
        } catch {}
    }

    function playAlertSound(type) {
        stopAlertNow(false);
        if (alertsMuted) return;
        if (type !== 'private' && type !== 'group') return;
        const file = type === 'private' ? '/alert_mp3/private.mp3' : '/alert_mp3/group.mp3';
        try {
            activeAlertAudio = new Audio(file);
            activeAlertAudio.volume = 0.9;
            activeAlertAudio.play().catch(() => {});
        } catch {}
    }

    function showChatToast(ev) {
        if (alertsMuted || panel.classList.contains('open')) return;
        toastEl.textContent =
            ev.type === 'private'
                ? `🔒 New Private Message from ${ev.sender_name || 'User'}`
                : `💬 New Group Message from ${ev.sender_name || 'User'}`;
        toastEl.style.display = 'block';
        toastEl.onclick = () => {
            toastEl.style.display = 'none';
            fab.classList.remove('has-unread');
            currentMode = ev.type === 'private' ? 'private' : 'group';
            if (ev.type === 'private' && ev.sender_id) {
                activePeer = { id: ev.sender_id, username: ev.sender_name };
            }
            panel.classList.add('open');
            renderCurrentView();
        };
        if (toastTimer) clearTimeout(toastTimer);
        toastTimer = setTimeout(() => {
            toastEl.style.display = 'none';
        }, 4500);
    }

    const chatBus = typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel('clock_chat_bus') : null;
    const tabClientId = Math.random().toString(36).slice(2);
    let chatEventSource = null;
    let chatEventSourceUrl = '';
    let lastHandledEvId = 0;
    let isSseLeader = !(typeof navigator !== 'undefined' && navigator.locks);

    if (typeof navigator !== 'undefined' && navigator.locks) {
        navigator.locks.request('cc_sse_leader_lock', () => {
            isSseLeader = true;
            connectLiveStream(false);
            return new Promise(() => {});
        });
    }

    function readSseLeader() {
        try {
            return JSON.parse(localStorage.getItem('cc_sse_leader') || 'null');
        } catch {
            return null;
        }
    }

    function closeLiveStream() {
        if (chatEventSource) {
            chatEventSource.close();
            chatEventSource = null;
            chatEventSourceUrl = '';
        }
    }

    function handleIncomingLiveEvent(ev, playSound) {
        if (!ev) return;
        if (ev.type === 'call_signal') {
            if (sessionUser && ev.recipient_id === sessionUser.id && typeof window.ccHandleCallSignal === 'function') {
                window.ccHandleCallSignal(ev);
            }
            return;
        }
        if (ev.type !== 'group' && ev.type !== 'private') return;
        if (ev.id && ev.id <= lastHandledEvId) return;
        if (ev.id) lastHandledEvId = ev.id;
        if (sessionUser && ev.sender_id === sessionUser.id) return;
        window.dispatchEvent(new Event('cc-unhide-widgets'));

        const isSilentPage = window.location.pathname.toLowerCase().includes('/office/e-invoice');
        const onSilentPage =
            (isSilentPage && document.visibilityState === 'visible') ||
            Date.now() - Number(localStorage.getItem('cc_silent_page_ts') || 0) < 8000;
        const isPopupActive = panel.classList.contains('open') && document.visibilityState === 'visible';
        const anyPopupOpen = Date.now() - Number(localStorage.getItem('cc_panel_open_ts') || 0) < 8000;
        if (!alertsMuted && !onSilentPage) {
            if (isPopupActive) {
                playTickTick();
            } else if (playSound && !anyPopupOpen) {
                playAlertSound(ev.type);
            }
        }
        if (panel.classList.contains('open')) {
            renderCurrentView();
        } else if (!alertsMuted) {
            fab.classList.add('has-unread');
            showChatToast(ev);
        }
    }

    if (chatBus) {
        chatBus.onmessage = (m) => {
            if (m.data?.type === 'chat-ev' || m.data?.type === 'call-ev') {
                handleIncomingLiveEvent(m.data.ev, false);
            } else if (m.data?.type === 'alert-stop') {
                stopAlertNow(false);
            } else if (m.data?.type === 'call-sync' && m.data.action === 'close') {
                if (typeof cleanupCall === 'function' && callState === 'incoming') {
                    cleanupCall(false, false);
                }
            }
        };
    }

    function connectLiveStream(forceReconnect = false) {
        if (typeof navigator !== 'undefined' && navigator.locks) {
            if (!isSseLeader) {
                closeLiveStream();
                return;
            }
        } else {
            const now = Date.now();
            const leader = readSseLeader();
            const isLeaderAlive = leader && now - leader.ts < 15000;
            if (isLeaderAlive && leader.id !== tabClientId) {
                closeLiveStream();
                return;
            }
            localStorage.setItem('cc_sse_leader', JSON.stringify({ id: tabClientId, ts: now }));
        }

        const url = sessionToken
            ? `/py/clock-chat/stream?token=${encodeURIComponent(sessionToken)}&calls=1`
            : '/py/clock-chat/stream?calls=1';

        // Keep existing healthy EventSource instead of closing/reopening every 5s
        if (
            !forceReconnect &&
            chatEventSource &&
            chatEventSource.readyState !== EventSource.CLOSED &&
            chatEventSourceUrl === url
        ) {
            return;
        }

        closeLiveStream();
        chatEventSourceUrl = url;
        chatEventSource = new EventSource(url);
        chatEventSource.onmessage = (e) => {
            try {
                const ev = JSON.parse(e.data);
                if (chatBus) {
                    chatBus.postMessage({ type: ev?.type === 'call_signal' ? 'call-ev' : 'chat-ev', ev });
                }
                handleIncomingLiveEvent(ev, true);
            } catch {}
        };
        chatEventSource.onerror = () => {
            if (chatEventSource && chatEventSource.readyState === EventSource.CLOSED) {
                closeLiveStream();
            }
        };
    }

    connectLiveStream();
    if (window.location.pathname.toLowerCase().includes('/office/e-invoice')) {
        if (document.visibilityState === 'visible') {
            localStorage.setItem('cc_silent_page_ts', String(Date.now()));
        }
        document.addEventListener('visibilitychange', () => {
            if (document.visibilityState === 'visible') {
                localStorage.setItem('cc_silent_page_ts', String(Date.now()));
            } else {
                localStorage.removeItem('cc_silent_page_ts');
            }
        });
    }
    setInterval(() => {
        const now = Date.now();
        if (panel.classList.contains('open') && document.visibilityState === 'visible') {
            localStorage.setItem('cc_panel_open_ts', String(now));
        }
        if (
            window.location.pathname.toLowerCase().includes('/office/e-invoice') &&
            document.visibilityState === 'visible'
        ) {
            localStorage.setItem('cc_silent_page_ts', String(now));
        }
        if (typeof navigator !== 'undefined' && navigator.locks) {
            if (isSseLeader) {
                connectLiveStream(false);
            } else {
                closeLiveStream();
            }
        } else {
            const leader = readSseLeader();
            if (!leader || now - leader.ts >= 15000 || leader.id === tabClientId) {
                localStorage.setItem('cc_sse_leader', JSON.stringify({ id: tabClientId, ts: now }));
                connectLiveStream(false);
            } else {
                closeLiveStream();
            }
        }
    }, 5000);

    window.addEventListener('pagehide', () => {
        if (typeof callState !== 'undefined' && (callState === 'active' || callState === 'outgoing')) {
            cleanupCall(true, false);
        }
        closeLiveStream();
        const leader = readSseLeader();
        if (leader && leader.id === tabClientId) {
            localStorage.removeItem('cc_sse_leader');
        }
    });

    fab.onclick = () => {
        if ('Notification' in window && Notification.permission === 'default') {
            Notification.requestPermission().catch(() => {});
        }
        if (hasActiveAlert()) {
            stopAlertNow();
            return;
        }
        stopAlertNow();
        panel.classList.toggle('open');
        if (panel.classList.contains('open')) {
            localStorage.setItem('cc_panel_open_ts', String(Date.now()));
            renderCurrentView();
        } else {
            localStorage.removeItem('cc_panel_open_ts');
        }
    };
    fab.oncontextmenu = (e) => {
        e.preventDefault();
        stopAlertNow();
        panel.classList.add('open');
        renderCurrentView();
        if (!sessionUser || !privateKeyObj) {
            openAuthModal(true);
        } else {
            setTimeout(() => document.getElementById('ccInput').focus(), 80);
        }
    };

    document.getElementById('ccMuteBtn').onclick = () => {
        alertsMuted = !alertsMuted;
        localStorage.setItem('cc_alerts_muted', alertsMuted ? '1' : '0');
        if (alertsMuted) stopAlertNow();
        updateMuteUI();
    };
    document.getElementById('ccCloseBtn').onclick = () => {
        panel.classList.remove('open');
        localStorage.removeItem('cc_panel_open_ts');
    };
    document.getElementById('ccRefreshBtn').onclick = () => renderCurrentView();
    document.getElementById('ccTabGroup').onclick = () => {
        currentMode = 'group';
        renderCurrentView();
    };
    document.getElementById('ccTabPrivate').onclick = () => {
        currentMode = 'private';
        renderCurrentView();
    };
    document.getElementById('ccPeerBack').onclick = () => {
        activePeer = null;
        renderCurrentView();
    };
    document.getElementById('ccPeerCallBtn').onclick = () => {
        if (!activePeer) return;
        if ('Notification' in window && Notification.permission === 'default') {
            Notification.requestPermission().catch(() => {});
        }
        if (typeof window.ccStartPeerCall === 'function') {
            window.ccStartPeerCall(activePeer);
        }
    };
    document.getElementById('ccLockBtn').onclick = () => {
        if (sessionUser && privateKeyObj) {
            lockSession();
        } else {
            openAuthModal(false);
        }
    };
    let mentionUsers = [];
    let mentionUsersLoaded = false;
    let mentionMatches = [];
    let mentionIndex = 0;
    let mentionRange = null;

    async function ensureMentionUsers() {
        if (mentionUsersLoaded) return;
        try {
            const res = await fetch('/py/clock-chat/users');
            if (res.ok) {
                const data = await res.json();
                mentionUsers = (data.users || []).map((u) => u.username).filter(Boolean);
                mentionUsersLoaded = true;
            }
        } catch {}
    }

    function hideMentionPopup() {
        const pop = document.getElementById('ccMentionPopup');
        if (pop) pop.style.display = 'none';
        mentionMatches = [];
        mentionRange = null;
        mentionIndex = 0;
    }

    function insertMention(username) {
        const inp = document.getElementById('ccInput');
        if (!inp || !mentionRange) return;
        const val = inp.value;
        const before = val.slice(0, mentionRange.start);
        const after = val.slice(mentionRange.end);
        const inserted = `@${username} `;
        inp.value = before + inserted + after;
        const pos = before.length + inserted.length;
        inp.focus();
        inp.setSelectionRange(pos, pos);
        hideMentionPopup();
    }

    function renderMentionPopup() {
        const pop = document.getElementById('ccMentionPopup');
        if (!pop) return;
        if (!mentionMatches.length) {
            hideMentionPopup();
            return;
        }
        pop.innerHTML = mentionMatches
            .map(
                (uname, idx) => `
        <button type="button" class="cc-mention-item ${idx === mentionIndex ? 'active' : ''}" data-mention-idx="${idx}">
          <span class="cc-mention-avatar">${escHtml(uname.charAt(0).toUpperCase())}</span>
          <span>@${escHtml(uname)}</span>
        </button>
      `,
            )
            .join('');
        pop.style.display = 'block';
        pop.querySelectorAll('[data-mention-idx]').forEach((btn) => {
            btn.onmousedown = (ev) => {
                ev.preventDefault();
                const i = Number(btn.dataset.mentionIdx);
                if (mentionMatches[i]) insertMention(mentionMatches[i]);
            };
        });
    }

    async function updateMentionSuggestions() {
        const inp = document.getElementById('ccInput');
        if (!inp) return;
        const cursor = inp.selectionStart ?? inp.value.length;
        const textBefore = inp.value.slice(0, cursor);
        const m = textBefore.match(/(^|\s)@([A-Za-z0-9_.-]*)$/);
        if (!m) {
            hideMentionPopup();
            return;
        }
        await ensureMentionUsers();
        const q = m[2].toLowerCase();
        mentionRange = { start: cursor - m[2].length - 1, end: cursor };
        mentionMatches = mentionUsers.filter((u) => u.toLowerCase().includes(q)).slice(0, 8);
        mentionIndex = 0;
        renderMentionPopup();
    }

    document.getElementById('ccReplyCancel').onclick = clearReply;
    document.getElementById('ccSendBtn').onclick = () => {
        hideMentionPopup();
        sendCurrentMessage();
    };
    const ccInputEl = document.getElementById('ccInput');
    ccInputEl.addEventListener('input', updateMentionSuggestions);
    ccInputEl.addEventListener('click', updateMentionSuggestions);
    ccInputEl.addEventListener('blur', () => setTimeout(hideMentionPopup, 150));
    ccInputEl.onkeydown = (e) => {
        if (mentionMatches.length) {
            if (e.key === 'ArrowDown') {
                e.preventDefault();
                mentionIndex = (mentionIndex + 1) % mentionMatches.length;
                renderMentionPopup();
                return;
            }
            if (e.key === 'ArrowUp') {
                e.preventDefault();
                mentionIndex = (mentionIndex - 1 + mentionMatches.length) % mentionMatches.length;
                renderMentionPopup();
                return;
            }
            if (e.key === 'Enter' || e.key === 'Tab') {
                e.preventDefault();
                insertMention(mentionMatches[mentionIndex]);
                return;
            }
            if (e.key === 'Escape') {
                e.preventDefault();
                hideMentionPopup();
                return;
            }
        }
        if (e.key === 'Enter') sendCurrentMessage();
    };

    document.getElementById('ccImgBtn').onclick = () => document.getElementById('ccImgInput').click();
    document.getElementById('ccImgInput').onchange = async (e) => {
        const file = e.target.files?.[0];
        if (!file) return;
        const blob = await compressImage(file);
        pendingMedia = { type: 'image', ext: 'jpg', mime: 'image/jpeg', blob };
        document.getElementById('ccImgBtn').style.background = '#059669';
        e.target.value = '';
    };

    let voiceCtx = null;
    let voiceRaf = null;
    let voiceTimerId = null;
    let voiceSec = 0;
    let voicePaused = false;
    let voiceAction = 'attach';

    function stopVoiceUI() {
        if (voiceRaf) cancelAnimationFrame(voiceRaf);
        if (voiceTimerId) clearInterval(voiceTimerId);
        voiceRaf = null;
        voiceTimerId = null;
        if (voiceCtx) {
            voiceCtx.close().catch(() => {});
            voiceCtx = null;
        }
        document.getElementById('ccVoiceBar').classList.remove('active');
        document.getElementById('ccCompose').style.display = 'flex';
        document.getElementById('ccVoicePause').textContent = '⏸';
        voicePaused = false;
    }

    document.getElementById('ccMicBtn').onclick = async () => {
        if (!sessionUser || !privateKeyObj) {
            openAuthModal(false);
            return;
        }
        try {
            const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
            audioChunks = [];
            voiceSec = 0;
            voicePaused = false;
            voiceAction = 'attach';

            const composeEl = document.getElementById('ccCompose');
            const voiceBar = document.getElementById('ccVoiceBar');
            const timerEl = document.getElementById('ccVoiceTimer');
            const canvas = document.getElementById('ccWaveCanvas');
            const ctx2d = canvas.getContext('2d');

            composeEl.style.display = 'none';
            voiceBar.classList.add('active');
            timerEl.textContent = '0:00';

            voiceCtx = new (window.AudioContext || window.webkitAudioContext)();
            const src = voiceCtx.createMediaStreamSource(stream);
            const analyser = voiceCtx.createAnalyser();
            analyser.fftSize = 64;
            src.connect(analyser);
            const dataArr = new Uint8Array(analyser.frequencyBinCount);

            function drawWave() {
                voiceRaf = requestAnimationFrame(drawWave);
                if (voicePaused) return;
                analyser.getByteFrequencyData(dataArr);
                ctx2d.clearRect(0, 0, canvas.width, canvas.height);
                const bars = 28;
                const gap = canvas.width / bars;
                for (let i = 0; i < bars; i++) {
                    const val = dataArr[i % dataArr.length] || 0;
                    const bh = Math.max(4, (val / 255) * (canvas.height - 4));
                    const x = i * gap + 2;
                    const y = (canvas.height - bh) / 2;
                    ctx2d.fillStyle = '#38bdf8';
                    ctx2d.fillRect(x, y, Math.max(2, gap - 3), bh);
                }
            }
            drawWave();

            voiceTimerId = setInterval(() => {
                if (!voicePaused) {
                    voiceSec += 1;
                    const m = Math.floor(voiceSec / 60);
                    const s = String(voiceSec % 60).padStart(2, '0');
                    timerEl.textContent = `${m}:${s}`;
                }
            }, 1000);

            mediaRecorder = new MediaRecorder(stream);
            mediaRecorder.ondataavailable = (ev) => {
                if (ev.data.size > 0) audioChunks.push(ev.data);
            };
            mediaRecorder.onstop = async () => {
                stream.getTracks().forEach((t) => t.stop());
                stopVoiceUI();
                if (voiceAction === 'discard') {
                    audioChunks = [];
                    return;
                }
                const blob = new Blob(audioChunks, { type: 'audio/webm' });
                pendingMedia = { type: 'audio', ext: 'webm', mime: 'audio/webm', blob };
                if (voiceAction === 'send') {
                    await sendCurrentMessage();
                }
            };
            mediaRecorder.start(250);
        } catch {
            alert('Microphone access denied or unavailable.');
        }
    };

    document.getElementById('ccVoicePause').onclick = () => {
        if (!mediaRecorder) return;
        const pBtn = document.getElementById('ccVoicePause');
        if (mediaRecorder.state === 'recording') {
            mediaRecorder.pause();
            voicePaused = true;
            pBtn.textContent = '▶';
        } else if (mediaRecorder.state === 'paused') {
            mediaRecorder.resume();
            voicePaused = false;
            pBtn.textContent = '⏸';
        }
    };

    document.getElementById('ccVoiceDel').onclick = () => {
        voiceAction = 'discard';
        if (mediaRecorder && mediaRecorder.state !== 'inactive') {
            mediaRecorder.stop();
        } else {
            stopVoiceUI();
        }
    };

    document.getElementById('ccVoiceSend').onclick = () => {
        voiceAction = 'send';
        if (mediaRecorder && mediaRecorder.state !== 'inactive') {
            mediaRecorder.stop();
        }
    };

    document.getElementById('ccAuthClose').onclick = () => authModal.classList.remove('open');
    document.getElementById('ccAuthEye').onclick = () => {
        const inp = document.getElementById('ccAuthCode');
        inp.type = inp.type === 'password' ? 'text' : 'password';
    };
    ['ccAuthName', 'ccAuthCode'].forEach((id) => {
        document.getElementById(id).addEventListener('keydown', (e) => {
            if (e.key === 'Enter') {
                e.preventDefault();
                document.getElementById('ccAuthSubmit').click();
            }
        });
    });
    document.getElementById('ccModeLogin').onclick = () => {
        authMode = 'login';
        document.getElementById('ccModeLogin').classList.add('active');
        document.getElementById('ccModeSignup').classList.remove('active');
    };
    document.getElementById('ccModeSignup').onclick = () => {
        authMode = 'signup';
        document.getElementById('ccModeSignup').classList.add('active');
        document.getElementById('ccModeLogin').classList.remove('active');
    };

    document.getElementById('ccAuthSubmit').onclick = async () => {
        const name = document.getElementById('ccAuthName').value.trim();
        const code = document.getElementById('ccAuthCode').value.trim();
        const errEl = document.getElementById('ccAuthErr');
        errEl.style.display = 'none';
        try {
            if (authMode === 'signup') {
                const keys = await generateAndEncryptKeys(code);
                const res = await fetch('/py/clock-chat/auth/signup', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        username: name,
                        code,
                        public_key_jwk: keys.public_key_jwk,
                        enc_private_key: keys.enc_private_key,
                    }),
                });
                const data = await res.json();
                if (!res.ok) throw new Error(data.detail || 'Signup failed');
                sessionToken = data.token;
                sessionUser = data.user;
                privateKeyObj = keys.kp.privateKey;
                localStorage.setItem('cc_priv_jwk', JSON.stringify(keys.privJwk));
            } else {
                const res = await fetch('/py/clock-chat/auth/login', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ username: name, code }),
                });
                const data = await res.json();
                if (!res.ok) throw new Error(data.detail || 'Login failed');
                const unlocked = await unlockPrivateKey(data.user.enc_private_key, code);
                sessionToken = data.token;
                sessionUser = data.user;
                privateKeyObj = unlocked.keyObj;
                localStorage.setItem('cc_priv_jwk', JSON.stringify(unlocked.privJwk));
            }
            localStorage.setItem('cc_token', sessionToken);
            localStorage.setItem('cc_user', JSON.stringify(sessionUser));
            localStorage.setItem('cc_last_active', String(Date.now()));
            localStorage.setItem('cc_last_refresh', String(Date.now()));
            updateLockUI();
            if (typeof connectLiveStream === 'function') connectLiveStream();
            fetch('/py/clock-chat/ping', {
                method: 'POST',
                headers: { Authorization: `Bearer ${sessionToken}` },
            }).catch(() => {});
            authModal.classList.remove('open');
            renderCurrentView();
            if (authModal.dataset.focusAfter === '1') {
                setTimeout(() => document.getElementById('ccInput').focus(), 80);
            }
        } catch (e) {
            errEl.textContent = e.message || 'Authentication failed';
            errEl.style.display = 'block';
        }
    };

    // ==========================================
    // 📞 WEBRTC VOICE CALL + CUSTOM CALL POPUP
    // ==========================================
    const callPopup = document.createElement('div');
    callPopup.className = 'cc-call-popup';
    callPopup.innerHTML = `
    <div style="display:flex;justify-content:space-between;align-items:center">
      <div>
        <div id="ccCallTitle" style="font-size:13.5px;font-weight:800">📞 Voice Call</div>
        <div id="ccCallSub" style="font-size:11.5px;color:#94a3b8">Connecting...</div>
      </div>
      <span id="ccCallTimer" style="font-size:12px;font-weight:700;color:#4ade80;font-variant-numeric:tabular-nums"></span>
    </div>
    <div class="cc-call-actions" id="ccCallActions"></div>
    <audio id="ccRemoteAudio" autoplay playsinline></audio>
  `;
    document.body.appendChild(callPopup);

    let callPc = null;
    let callStream = null;
    let callPeer = null;
    let callState = 'idle'; // idle | outgoing | incoming | active
    let callMuted = false;
    let callTimerInt = null;
    let callSec = 0;
    let ringInterval = null;
    let ringAudio = null;
    let callRingTimeout = null;
    let pendingOffer = null;
    let pendingIce = [];
    let callOsNotif = null;

    function stopRingtone() {
        if (ringInterval) {
            clearInterval(ringInterval);
            ringInterval = null;
        }
        if (ringAudio) {
            try {
                ringAudio.pause();
                ringAudio.currentTime = 0;
            } catch {}
            ringAudio = null;
        }
        if (callRingTimeout) {
            clearTimeout(callRingTimeout);
            callRingTimeout = null;
        }
        if (callOsNotif) {
            try {
                callOsNotif.close();
            } catch {}
            callOsNotif = null;
        }
        callPopup.classList.remove('ringing');
        stopTitleFlash();
    }

    let ccSharedAudioCtx = null;
    let titleFlashInt = null;
    let origDocTitle = document.title;

    function getUnlockedAudioCtx() {
        const AC = window.AudioContext || window.webkitAudioContext;
        if (!AC) return null;
        if (!ccSharedAudioCtx) ccSharedAudioCtx = new AC();
        if (ccSharedAudioCtx.state === 'suspended') {
            ccSharedAudioCtx.resume().catch(() => {});
        }
        return ccSharedAudioCtx;
    }

    ['pointerdown', 'touchstart', 'click', 'keydown'].forEach((evName) => {
        document.addEventListener(
            evName,
            () => {
                getUnlockedAudioCtx();
            },
            { once: true, passive: true },
        );
    });

    function startTitleFlash(label) {
        stopTitleFlash();
        origDocTitle = document.title;
        let toggle = false;
        titleFlashInt = setInterval(() => {
            toggle = !toggle;
            document.title = toggle ? label : origDocTitle;
        }, 900);
    }

    function stopTitleFlash() {
        if (titleFlashInt) {
            clearInterval(titleFlashInt);
            titleFlashInt = null;
            document.title = origDocTitle;
        }
    }

    function startRingtone(mode = 'incoming') {
        stopRingtone();
        if (mode === 'incoming') {
            callPopup.classList.add('ringing');
            try {
                ringAudio = new Audio('/alert_mp3/ring.mp3');
                ringAudio.loop = true;
                ringAudio.volume = 0.9;
                ringAudio.play().catch(() => {});
            } catch {}
            return;
        }
        const playBurst = () => {
            try {
                const ctx = getUnlockedAudioCtx();
                if (!ctx) return;
                const runTone = () => {
                    const now = ctx.currentTime;
                    if (mode === 'outgoing') {
                        [440, 480].forEach((freq) => {
                            const osc = ctx.createOscillator();
                            const g = ctx.createGain();
                            osc.type = 'sine';
                            osc.frequency.value = freq;
                            g.gain.setValueAtTime(0.07, now);
                            g.gain.exponentialRampToValueAtTime(0.001, now + 0.8);
                            osc.connect(g);
                            g.connect(ctx.destination);
                            osc.start(now);
                            osc.stop(now + 0.82);
                        });
                    } else {
                        [0, 0.28].forEach((off) => {
                            [780, 960].forEach((freq) => {
                                const osc = ctx.createOscillator();
                                const g = ctx.createGain();
                                osc.type = 'sine';
                                osc.frequency.value = freq;
                                g.gain.setValueAtTime(0.18, now + off);
                                g.gain.exponentialRampToValueAtTime(0.001, now + off + 0.22);
                                osc.connect(g);
                                g.connect(ctx.destination);
                                osc.start(now + off);
                                osc.stop(now + off + 0.23);
                            });
                        });
                    }
                };
                if (ctx.state === 'suspended') {
                    ctx.resume()
                        .then(runTone)
                        .catch(() => {});
                } else {
                    runTone();
                }
            } catch {}
        };
        playBurst();
        ringInterval = setInterval(playBurst, mode === 'outgoing' ? 3000 : 1800);
    }

    async function sendCallSignal(targetId, signalType, payload = {}) {
        if (!sessionToken) return;
        await fetch('/py/clock-chat/call-signal', {
            method: 'POST',
            keepalive: true,
            headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${sessionToken}`,
            },
            body: JSON.stringify({ target_id: targetId, signal_type: signalType, payload }),
        }).catch(() => {});
    }

    async function sendMissedCallNote(peerObj) {
        if (!peerObj?.id || !sessionUser || !sessionToken || !privateKeyObj) return;
        try {
            let peerPub = peerObj.public_key_jwk;
            if (!peerPub) {
                const uRes = await fetch('/py/clock-chat/users');
                if (uRes.ok) {
                    const uData = await uRes.json();
                    const found = (uData.users || []).find((u) => Number(u.id) === Number(peerObj.id));
                    peerPub = found?.public_key_jwk;
                }
            }
            if (!peerPub) return;
            const encText = await encryptForPair(
                new TextEncoder().encode('📵 Missed voice call'),
                sessionUser.public_key_jwk,
                peerPub,
            );
            const res = await fetch('/py/clock-chat/send', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    Authorization: `Bearer ${sessionToken}`,
                },
                body: JSON.stringify({
                    chat_type: 'private',
                    recipient_id: peerObj.id,
                    cipher_sender: JSON.stringify({
                        i: encText.iv,
                        d: b64FromBuf(encText.cipherBuf),
                        k: encText.keySender,
                    }),
                    cipher_recipient: JSON.stringify({
                        i: encText.iv,
                        d: b64FromBuf(encText.cipherBuf),
                        k: encText.keyRecip,
                    }),
                }),
            });
            if (
                res.ok &&
                panel.classList.contains('open') &&
                currentMode === 'private' &&
                activePeer?.id === peerObj.id
            ) {
                renderCurrentView();
            }
        } catch {}
    }

    let callCloseHideTimer = null;
    let callWs = null;
    let callAudioCtx = null;
    let callScriptNode = null;
    let callFallbackTimer = null;
    let callUsingWs = false;
    let wsNextPlayTime = 0;

    function stopWsAudio() {
        if (callFallbackTimer) {
            clearTimeout(callFallbackTimer);
            callFallbackTimer = null;
        }
        if (callScriptNode) {
            try {
                callScriptNode.disconnect();
            } catch {}
            callScriptNode.onaudioprocess = null;
            callScriptNode = null;
        }
        if (callAudioCtx) {
            try {
                callAudioCtx.close();
            } catch {}
            callAudioCtx = null;
        }
        if (callWs) {
            try {
                callWs.close();
            } catch {}
            callWs = null;
        }
        callUsingWs = false;
        wsNextPlayTime = 0;
    }

    function startWsAudioFallback() {
        if (callUsingWs || callState !== 'active' || !callPeer || !callStream || !sessionToken) return;
        callUsingWs = true;
        if (callFallbackTimer) {
            clearTimeout(callFallbackTimer);
            callFallbackTimer = null;
        }
        if (callPc) {
            try {
                callPc.close();
            } catch {}
            callPc = null;
        }
        const subEl = document.getElementById('ccCallSub');
        if (subEl) subEl.textContent = 'Connecting relay...';

        const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
        const wsUrl = `${proto}//${location.host}/py/clock-chat/ws-audio?token=${encodeURIComponent(sessionToken)}&peer_id=${encodeURIComponent(callPeer.id)}`;
        const ws = new WebSocket(wsUrl);
        ws.binaryType = 'arraybuffer';
        callWs = ws;

        const AudioCtx = window.AudioContext || window.webkitAudioContext;
        const ctx = new AudioCtx({ sampleRate: 16000 });
        callAudioCtx = ctx;
        if (ctx.state === 'suspended') ctx.resume().catch(() => {});
        wsNextPlayTime = ctx.currentTime + 0.05;

        ws.onopen = () => {
            if (callWs !== ws) return;
            if (subEl && callState === 'active') subEl.textContent = 'Connected (Relay)';
            try {
                const src = ctx.createMediaStreamSource(callStream);
                const proc = ctx.createScriptProcessor(2048, 1, 1);
                callScriptNode = proc;
                proc.onaudioprocess = (ev) => {
                    if (callMuted || ws.readyState !== 1) return;
                    const inp = ev.inputBuffer.getChannelData(0);
                    const pcm = new Int16Array(inp.length);
                    for (let i = 0; i < inp.length; i += 1) {
                        const s = Math.max(-1, Math.min(1, inp[i]));
                        pcm[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
                    }
                    ws.send(pcm.buffer);
                };
                src.connect(proc);
                proc.connect(ctx.destination);
            } catch (err) {
                console.warn('[ClockChat Call] WS mic capture failed:', err);
            }
        };

        ws.onmessage = (ev) => {
            if (callWs !== ws || !(ev.data instanceof ArrayBuffer) || !callAudioCtx) return;
            const pcm = new Int16Array(ev.data);
            if (!pcm.length) return;
            const buf = callAudioCtx.createBuffer(1, pcm.length, 16000);
            const ch = buf.getChannelData(0);
            for (let i = 0; i < pcm.length; i += 1) {
                ch[i] = pcm[i] / 0x8000;
            }
            const node = callAudioCtx.createBufferSource();
            node.buffer = buf;
            node.connect(callAudioCtx.destination);
            const now = callAudioCtx.currentTime;
            if (wsNextPlayTime < now) wsNextPlayTime = now + 0.04;
            node.start(wsNextPlayTime);
            wsNextPlayTime += buf.duration;
        };

        ws.onerror = () => {
            if (callWs === ws && callState === 'active') {
                cleanupCall(false, true, 'Relay connection failed');
            }
        };
    }

    function scheduleWsFallbackIfStuck() {
        if (callFallbackTimer) clearTimeout(callFallbackTimer);
        callFallbackTimer = setTimeout(() => {
            if (callState !== 'active' || callUsingWs) return;
            const st = callPc?.iceConnectionState;
            if (st !== 'connected' && st !== 'completed') {
                startWsAudioFallback();
            }
        }, 4000);
    }

    function cleanupCall(notifyPeer = false, syncTabs = true, endReason = '') {
        const peerId = callPeer?.id;
        const wasActive = callState !== 'idle';
        if (endReason) console.warn('[ClockChat Call]', endReason);
        stopRingtone();
        stopWsAudio();
        if (callTimerInt) {
            clearInterval(callTimerInt);
            callTimerInt = null;
        }
        if (notifyPeer && peerId) {
            if (callState === 'outgoing' && callPeer) {
                sendMissedCallNote(callPeer);
            }
            sendCallSignal(peerId, 'hangup');
        }
        if (syncTabs && wasActive && chatBus) {
            chatBus.postMessage({ type: 'call-sync', action: 'close' });
        }
        if (callPc) {
            try {
                callPc.close();
            } catch {}
            callPc = null;
        }
        if (callStream) {
            callStream.getTracks().forEach((t) => t.stop());
            callStream = null;
        }
        const audioEl = document.getElementById('ccRemoteAudio');
        if (audioEl) audioEl.srcObject = null;
        callPeer = null;
        callState = 'idle';
        callMuted = false;
        callSec = 0;
        pendingOffer = null;
        pendingIce = [];
        if (callCloseHideTimer) {
            clearTimeout(callCloseHideTimer);
            callCloseHideTimer = null;
        }
        if (endReason && callPopup.classList.contains('open')) {
            const subEl = document.getElementById('ccCallSub');
            const actsEl = document.getElementById('ccCallActions');
            if (subEl) subEl.textContent = endReason;
            if (actsEl) actsEl.innerHTML = '';
            callCloseHideTimer = setTimeout(() => {
                if (callState === 'idle') callPopup.classList.remove('open');
            }, 2200);
        } else {
            callPopup.classList.remove('open');
        }
    }

    function renderCallUI() {
        const titleEl = document.getElementById('ccCallTitle');
        const subEl = document.getElementById('ccCallSub');
        const timerEl = document.getElementById('ccCallTimer');
        const actsEl = document.getElementById('ccCallActions');
        if (!callPeer) return;

        titleEl.textContent = `📞 ${callPeer.username}`;
        if (callState === 'incoming') {
            subEl.textContent = 'Incoming voice call...';
            timerEl.textContent = '';
            actsEl.innerHTML = `
        <button type="button" class="cc-call-btn attend" id="ccBtnAttend">✔ Attend</button>
        <button type="button" class="cc-call-btn decline" id="ccBtnDecline">✕ Decline</button>
      `;
            document.getElementById('ccBtnAttend').onclick = acceptIncomingCall;
            document.getElementById('ccBtnDecline').onclick = () => {
                if (callPeer) sendCallSignal(callPeer.id, 'decline');
                cleanupCall(false);
            };
        } else {
            const iceOk =
                callPc && (callPc.iceConnectionState === 'connected' || callPc.iceConnectionState === 'completed');
            subEl.textContent =
                callState === 'outgoing'
                    ? 'Ringing...'
                    : callUsingWs
                      ? 'Connected (Relay)'
                      : iceOk
                        ? 'Connected'
                        : 'Connecting audio...';
            actsEl.innerHTML = `
        <button type="button" class="cc-call-btn mute ${callMuted ? 'muted' : ''}" id="ccBtnCallMute">${callMuted ? '🔇 Unmute' : '🎤 Mute'}</button>
        <button type="button" class="cc-call-btn decline" id="ccBtnCallEnd">📵 Disconnect</button>
      `;
            document.getElementById('ccBtnCallMute').onclick = () => {
                callMuted = !callMuted;
                if (callStream) {
                    callStream.getAudioTracks().forEach((t) => {
                        t.enabled = !callMuted;
                    });
                }
                renderCallUI();
            };
            document.getElementById('ccBtnCallEnd').onclick = () => cleanupCall(true);
        }
        callPopup.classList.add('open');
    }

    function startCallTimer() {
        if (callTimerInt) clearInterval(callTimerInt);
        callSec = 0;
        callTimerInt = setInterval(() => {
            callSec += 1;
            const m = String(Math.floor(callSec / 60)).padStart(2, '0');
            const s = String(callSec % 60).padStart(2, '0');
            const el = document.getElementById('ccCallTimer');
            if (el) el.textContent = `${m}:${s}`;
        }, 1000);
    }

    let cachedIceServers = null;
    let cachedIceExpires = 0;

    async function getIceServers() {
        if (cachedIceServers && Date.now() < cachedIceExpires) {
            return cachedIceServers;
        }
        try {
            const res = await fetch('/api/turn-credentials', { cache: 'no-store' });
            if (res.ok) {
                const list = await res.json();
                if (Array.isArray(list) && list.length > 0) {
                    cachedIceServers = list;
                    cachedIceExpires = Date.now() + 15 * 60 * 1000;
                    return list;
                }
            }
        } catch {}
        return [{ urls: 'stun:stun.l.google.com:19302' }, { urls: 'stun:stun1.l.google.com:19302' }];
    }

    async function createPeerConnection(targetId) {
        const iceServers = await getIceServers();
        const pc = new RTCPeerConnection({ iceServers });
        pc.onicecandidate = (e) => {
            if (e.candidate) sendCallSignal(targetId, 'ice', { candidate: e.candidate });
        };
        pc.ontrack = (e) => {
            const audioEl = document.getElementById('ccRemoteAudio');
            if (!audioEl) return;
            audioEl.srcObject = e.streams && e.streams[0] ? e.streams[0] : new MediaStream([e.track]);
            audioEl.muted = false;
            audioEl.volume = 1.0;
            audioEl.play().catch((err) => console.warn('[ClockChat Call] audio play blocked:', err));
        };
        pc.oniceconnectionstatechange = () => {
            if (callUsingWs) return;
            const subEl = document.getElementById('ccCallSub');
            if (pc.iceConnectionState === 'connected' || pc.iceConnectionState === 'completed') {
                if (callFallbackTimer) {
                    clearTimeout(callFallbackTimer);
                    callFallbackTimer = null;
                }
                if (subEl && callState === 'active') subEl.textContent = 'Connected';
            } else if (pc.iceConnectionState === 'failed') {
                startWsAudioFallback();
            }
        };
        pc.onconnectionstatechange = () => {
            if (callUsingWs) return;
            if (pc.connectionState === 'failed') {
                startWsAudioFallback();
            } else if (pc.connectionState === 'closed') {
                cleanupCall(false, true, 'Call disconnected');
            }
        };
        return pc;
    }

    window.ccStartPeerCall = async (peerObj) => {
        if (!sessionUser || !sessionToken) {
            openAuthModal(false);
            return;
        }
        if (callState !== 'idle') return;
        if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
            alert('Microphone requires HTTPS (e.g. Tailscale HTTPS URL).');
            return;
        }
        try {
            callStream = await navigator.mediaDevices.getUserMedia({
                audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
            });
            callPeer = peerObj;
            callState = 'outgoing';
            callMuted = false;
            renderCallUI();
            startRingtone('outgoing');

            callPc = await createPeerConnection(peerObj.id);
            callStream.getTracks().forEach((t) => callPc.addTrack(t, callStream));
            const offer = await callPc.createOffer();
            await callPc.setLocalDescription(offer);
            await sendCallSignal(peerObj.id, 'offer', { sdp: offer });
            callRingTimeout = setTimeout(() => {
                if (callState === 'outgoing') {
                    cleanupCall(true);
                }
            }, 45000);
        } catch {
            cleanupCall(false);
            alert('Could not access microphone.');
        }
    };

    async function acceptIncomingCall() {
        if (!callPeer || !pendingOffer) return;
        stopRingtone();
        if (chatBus) chatBus.postMessage({ type: 'call-sync', action: 'close' });
        if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
            alert('Microphone requires HTTPS.');
            cleanupCall(true);
            return;
        }
        try {
            callStream = await navigator.mediaDevices.getUserMedia({
                audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
            });
            callPc = await createPeerConnection(callPeer.id);
            callStream.getTracks().forEach((t) => callPc.addTrack(t, callStream));
            await callPc.setRemoteDescription(new RTCSessionDescription(pendingOffer));
            for (const c of pendingIce) {
                await callPc.addIceCandidate(new RTCIceCandidate(c)).catch(() => {});
            }
            pendingIce = [];
            const answer = await callPc.createAnswer();
            await callPc.setLocalDescription(answer);
            await sendCallSignal(callPeer.id, 'answer', { sdp: answer });
            callState = 'active';
            renderCallUI();
            startCallTimer();
            scheduleWsFallbackIfStuck();
        } catch {
            cleanupCall(true);
            alert('Failed to answer call.');
        }
    }

    window.ccHandleCallSignal = async (ev) => {
        const stype = ev.signal_type;
        const payload = ev.payload || {};
        if (stype === 'offer') {
            if (callCloseHideTimer) {
                clearTimeout(callCloseHideTimer);
                callCloseHideTimer = null;
            }
            if (callState === 'incoming' && callPeer?.id === ev.sender_id) {
                return;
            }
            if (callState === 'active' || callState === 'outgoing') {
                sendCallSignal(ev.sender_id, 'busy');
                return;
            }
            callPeer = { id: ev.sender_id, username: ev.sender_name || 'User' };
            pendingOffer = payload.sdp;
            callState = 'incoming';
            renderCallUI();
            startRingtone('incoming');
            startTitleFlash(`📞 Call from ${callPeer.username}`);
            if ('Notification' in window && Notification.permission === 'granted') {
                try {
                    callOsNotif = new Notification(`📞 Incoming Call from ${callPeer.username}`, {
                        body: 'Click to open ERP and Attend / Decline',
                        tag: 'cc-incoming-call',
                        renotify: true,
                        requireInteraction: true,
                    });
                    callOsNotif.onclick = () => {
                        window.focus();
                        try {
                            callOsNotif.close();
                        } catch {}
                    };
                } catch {}
            }
        } else if (stype === 'answer' && callPc && callState === 'outgoing') {
            stopRingtone();
            await callPc.setRemoteDescription(new RTCSessionDescription(payload.sdp));
            for (const c of pendingIce) {
                await callPc.addIceCandidate(new RTCIceCandidate(c)).catch(() => {});
            }
            pendingIce = [];
            callState = 'active';
            renderCallUI();
            startCallTimer();
            scheduleWsFallbackIfStuck();
        } else if (stype === 'ice' && payload.candidate) {
            if (callPc && callPc.remoteDescription) {
                await callPc.addIceCandidate(new RTCIceCandidate(payload.candidate)).catch(() => {});
            } else {
                pendingIce.push(payload.candidate);
            }
        } else if (stype === 'decline' || stype === 'hangup' || stype === 'busy') {
            if (callState === 'outgoing' && callPeer && (stype === 'decline' || stype === 'busy')) {
                sendMissedCallNote(callPeer);
            }
            if (callState === 'incoming' && !panel.classList.contains('open')) {
                fab.classList.add('has-missed');
                localStorage.setItem('cc_missed_call', '1');
            }
            const msg = stype === 'busy' ? 'User is busy' : stype === 'decline' ? 'Call declined' : 'Call ended';
            cleanupCall(false, true, msg);
        }
    };

    setInterval(() => {
        if (sessionToken && document.visibilityState === 'visible') {
            fetch('/py/clock-chat/ping', {
                method: 'POST',
                headers: { Authorization: `Bearer ${sessionToken}` },
            }).catch(() => {});
        }
    }, 30000);
})();
