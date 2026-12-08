(() => {
  const style = document.createElement("style");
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
      width: 11px;
      height: 11px;
      border-radius: 50%;
      background: #ef4444;
      border: 2px solid #0f172a;
      display: none;
    }
    .cc-fab.has-unread .cc-fab-dot { display: block; }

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
      display: flex;
      align-items: center;
      gap: 6px;
      padding: 8px 10px;
      background: #1e293b;
      border-top: 1px solid rgba(148, 163, 184, 0.2);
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
      background: rgba(2, 6, 23, 0.72);
      display: none;
      align-items: center;
      justify-content: center;
    }
    .cc-auth-overlay.open { display: flex; }
    .cc-auth-card {
      width: 330px;
      max-width: 92vw;
      background: #0f172a;
      border: 1px solid rgba(56, 189, 248, 0.4);
      border-radius: 14px;
      padding: 18px;
      color: #f8fafc;
      display: flex;
      flex-direction: column;
      gap: 10px;
      box-shadow: 0 20px 50px rgba(0, 0, 0, 0.55);
    }
    .cc-auth-card input {
      width: 100%;
      padding: 8px 10px;
      border-radius: 8px;
      border: 1px solid rgba(148, 163, 184, 0.3);
      background: #1e293b;
      color: #fff;
      font-size: 13px;
      box-sizing: border-box;
    }
    .cc-auth-err { color: #f87171; font-size: 11.5px; display: none; }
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
  `;
  document.head.appendChild(style);

  const fab = document.createElement("button");
  fab.className = "cc-fab";
  fab.type = "button";
  fab.title = "Left-click: Group Chat | Right-click: Send / Security Code";
  fab.innerHTML = `🕒<span class="cc-fab-dot"></span>`;
  document.body.appendChild(fab);

  const panel = document.createElement("div");
  panel.className = "cc-panel";
  panel.innerHTML = `
    <div class="cc-hdr">
      <div class="cc-tabs">
        <button type="button" class="cc-tab active" id="ccTabGroup">Group</button>
        <button type="button" class="cc-tab" id="ccTabPrivate">Private</button>
      </div>
      <div class="cc-hdr-actions">
        <button type="button" class="cc-icon-btn" id="ccLockBtn" title="Unlock Private Chat / Login">🔒 Login</button>
        <button type="button" class="cc-icon-btn" id="ccRefreshBtn" title="Refresh">↻</button>
        <button type="button" class="cc-icon-btn" id="ccCloseBtn" title="Close">✕</button>
      </div>
    </div>
    <div id="ccPeerBar" class="cc-peer-sub" style="display:none">
      <button type="button" class="cc-icon-btn" id="ccPeerBack">← Back</button>
      <span id="ccPeerTitle"></span>
      <span style="font-size:10px;color:#34d399">🔐 E2EE</span>
    </div>
    <div class="cc-body" id="ccBody"></div>
    <div class="cc-reply-bar" id="ccReplyBar">
      <span id="ccReplyText" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap"></span>
      <button type="button" id="ccReplyCancel" style="background:none;border:none;color:#f87171;cursor:pointer">✕</button>
    </div>
    <div class="cc-compose" id="ccCompose">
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

  const authModal = document.createElement("div");
  authModal.className = "cc-auth-overlay";
  authModal.innerHTML = `
    <div class="cc-auth-card">
      <div style="display:flex;justify-content:space-between;align-items:center">
        <strong style="font-size:14px">🔐 Chat Security Code</strong>
        <button type="button" id="ccAuthClose" style="background:none;border:none;color:#94a3b8;cursor:pointer">✕</button>
      </div>
      <div style="display:flex;gap:6px">
        <button type="button" class="cc-tab active" id="ccModeLogin" style="flex:1">Login</button>
        <button type="button" class="cc-tab" id="ccModeSignup" style="flex:1">Sign Up</button>
      </div>
      <input type="text" id="ccAuthName" placeholder="Your Name" autocomplete="off" />
      <input type="password" id="ccAuthCode" placeholder="Security Code" autocomplete="off" />
      <div class="cc-auth-err" id="ccAuthErr"></div>
      <button type="button" id="ccAuthSubmit" style="padding:9px;border-radius:8px;border:none;background:#2563eb;color:#fff;font-weight:700;cursor:pointer">Unlock &amp; Continue</button>
    </div>
  `;
  document.body.appendChild(authModal);

  const ctxMenu = document.createElement("div");
  ctxMenu.className = "cc-ctx-menu";
  document.body.appendChild(ctxMenu);
  document.addEventListener("click", () => {
    ctxMenu.style.display = "none";
  });

  let currentMode = "group";
  let activePeer = null;
  let replyState = null;
  let authMode = "login";
  let sessionUser = null;
  let sessionToken = localStorage.getItem("cc_token") || "";
  let privateKeyObj = null;
  let mediaRecorder = null;
  let audioChunks = [];
  let pendingMedia = null;
  const blobCache = new Map();

  const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;
  async function maybeRefreshChatToken() {
    if (!sessionToken) return;
    const lastRef = Number(localStorage.getItem("cc_last_refresh") || 0);
    if (Date.now() - lastRef <= 24 * 3600 * 1000) return;
    localStorage.setItem("cc_last_refresh", String(Date.now()));
    try {
      const r = await fetch("/py/clock-chat/auth/refresh", {
        method: "POST",
        headers: { Authorization: `Bearer ${sessionToken}` },
      });
      if (r.ok) {
        const d = await r.json();
        if (d.token) {
          sessionToken = d.token;
          localStorage.setItem("cc_token", sessionToken);
          if (typeof connectLiveStream === "function") connectLiveStream();
        }
      } else if (r.status === 401) {
        lockSession();
      }
    } catch {}
  }

  function touchChatActivity() {
    if (!sessionToken) return;
    localStorage.setItem("cc_last_active", String(Date.now()));
    maybeRefreshChatToken();
  }

  let lastTouchTs = 0;
  ["click", "keydown"].forEach((evName) => {
    document.addEventListener(evName, () => {
      const now = Date.now();
      if (sessionToken && now - lastTouchTs > 60000) {
        lastTouchTs = now;
        touchChatActivity();
      }
    }, { passive: true });
  });

  try {
    const lastActive = Number(localStorage.getItem("cc_last_active") || 0);
    const savedUser = localStorage.getItem("cc_user");
    const savedPriv = localStorage.getItem("cc_priv_jwk");
    if (savedUser && sessionToken && savedPriv) {
      if (lastActive && Date.now() - lastActive > SEVEN_DAYS_MS) {
        localStorage.removeItem("cc_token");
        localStorage.removeItem("cc_user");
        localStorage.removeItem("cc_priv_jwk");
        localStorage.removeItem("cc_last_active");
        sessionToken = "";
      } else {
        touchChatActivity();
        sessionUser = JSON.parse(savedUser);
        crypto.subtle
          .importKey("jwk", JSON.parse(savedPriv), { name: "RSA-OAEP", hash: "SHA-256" }, false, ["decrypt"])
          .then(async (k) => {
            privateKeyObj = k;
            updateLockUI();
            const lastRef = Number(localStorage.getItem("cc_last_refresh") || 0);
            if (Date.now() - lastRef > 12 * 3600 * 1000) {
              const r = await fetch("/py/clock-chat/auth/refresh", {
                method: "POST",
                headers: { Authorization: `Bearer ${sessionToken}` },
              });
              if (r.ok) {
                const d = await r.json();
                if (d.token) {
                  sessionToken = d.token;
                  localStorage.setItem("cc_token", sessionToken);
                  localStorage.setItem("cc_last_refresh", String(Date.now()));
                }
              }
            }
          })
          .catch(() => lockSession());
      }
    }
  } catch {}

  function escHtml(s) {
    return String(s || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function fmtTime(iso) {
    if (!iso) return "";
    try {
      const d = new Date(iso);
      return d.toLocaleString([], { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });
    } catch {
      return "";
    }
  }

  function b64FromBuf(buf) {
    const bytes = new Uint8Array(buf);
    let bin = "";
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
    const baseKey = await crypto.subtle.importKey("raw", new TextEncoder().encode(code), "PBKDF2", false, ["deriveKey"]);
    return crypto.subtle.deriveKey(
      { name: "PBKDF2", salt: saltBytes, iterations: 100000, hash: "SHA-256" },
      baseKey,
      { name: "AES-GCM", length: 256 },
      false,
      usages,
    );
  }

  async function generateAndEncryptKeys(code) {
    const kp = await crypto.subtle.generateKey(
      { name: "RSA-OAEP", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
      true,
      ["encrypt", "decrypt"],
    );
    const pubJwk = await crypto.subtle.exportKey("jwk", kp.publicKey);
    const privJwk = await crypto.subtle.exportKey("jwk", kp.privateKey);
    const salt = crypto.getRandomValues(new Uint8Array(16));
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const wrapKey = await deriveWrapKey(code, salt, ["encrypt"]);
    const encPriv = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, wrapKey, new TextEncoder().encode(JSON.stringify(privJwk)));
    return {
      kp,
      privJwk,
      public_key_jwk: JSON.stringify(pubJwk),
      enc_private_key: JSON.stringify({ s: b64FromBuf(salt), i: b64FromBuf(iv), d: b64FromBuf(encPriv) }),
    };
  }

  async function unlockPrivateKey(encStr, code) {
    const obj = JSON.parse(encStr);
    const wrapKey = await deriveWrapKey(code, new Uint8Array(bufFromB64(obj.s)), ["decrypt"]);
    const dec = await crypto.subtle.decrypt({ name: "AES-GCM", iv: new Uint8Array(bufFromB64(obj.i)) }, wrapKey, bufFromB64(obj.d));
    const privJwk = JSON.parse(new TextDecoder().decode(dec));
    const keyObj = await crypto.subtle.importKey("jwk", privJwk, { name: "RSA-OAEP", hash: "SHA-256" }, false, ["decrypt"]);
    return { keyObj, privJwk };
  }

  async function encryptForPair(plainBytes, senderPubJwkStr, recipPubJwkStr) {
    const aesKey = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, true, ["encrypt", "decrypt"]);
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const cipherBuf = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, aesKey, plainBytes);
    const rawAes = await crypto.subtle.exportKey("raw", aesKey);

    const sPub = await crypto.subtle.importKey("jwk", JSON.parse(senderPubJwkStr), { name: "RSA-OAEP", hash: "SHA-256" }, false, ["encrypt"]);
    const rPub = await crypto.subtle.importKey("jwk", JSON.parse(recipPubJwkStr), { name: "RSA-OAEP", hash: "SHA-256" }, false, ["encrypt"]);
    const kS = await crypto.subtle.encrypt({ name: "RSA-OAEP" }, sPub, rawAes);
    const kR = await crypto.subtle.encrypt({ name: "RSA-OAEP" }, rPub, rawAes);
    return {
      iv: b64FromBuf(iv),
      cipherBuf,
      keySender: b64FromBuf(kS),
      keyRecip: b64FromBuf(kR),
    };
  }

  async function decryptPrivateText(msg) {
    if (!privateKeyObj || !sessionUser) return "🔒 Encrypted";
    try {
      const boxStr = msg.sender_id === sessionUser.id ? msg.cipher_sender : msg.cipher_recipient;
      const box = JSON.parse(boxStr);
      const rawAes = await crypto.subtle.decrypt({ name: "RSA-OAEP" }, privateKeyObj, bufFromB64(box.k));
      const aesKey = await crypto.subtle.importKey("raw", rawAes, "AES-GCM", false, ["decrypt"]);
      const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: new Uint8Array(bufFromB64(box.i)) }, aesKey, bufFromB64(box.d));
      return new TextDecoder().decode(plain);
    } catch {
      return "⚠️ Unable to decrypt";
    }
  }

  async function decryptPrivateMedia(msg) {
    if (blobCache.has(msg.id)) return blobCache.get(msg.id);
    if (!privateKeyObj || !sessionUser || !msg.media_path || !msg.media_enc_meta) return null;
    try {
      const meta = JSON.parse(msg.media_enc_meta);
      const wrapB64 = msg.sender_id === sessionUser.id ? meta.ks : meta.kr;
      const rawAes = await crypto.subtle.decrypt({ name: "RSA-OAEP" }, privateKeyObj, bufFromB64(wrapB64));
      const aesKey = await crypto.subtle.importKey("raw", rawAes, "AES-GCM", false, ["decrypt"]);
      const resp = await fetch(msg.media_path);
      const encBuf = await resp.arrayBuffer();
      const plainBuf = await crypto.subtle.decrypt({ name: "AES-GCM", iv: new Uint8Array(bufFromB64(meta.i)) }, aesKey, encBuf);
      const url = URL.createObjectURL(new Blob([plainBuf], { type: meta.mime || "application/octet-stream" }));
      blobCache.set(msg.id, url);
      return url;
    } catch {
      return null;
    }
  }

  function updateLockUI() {
    const btn = document.getElementById("ccLockBtn");
    if (sessionUser && privateKeyObj) {
      btn.textContent = `🔓 ${sessionUser.username}`;
      btn.classList.add("unlocked");
      btn.title = "Click to Lock / Logout";
    } else {
      btn.textContent = "🔒 Login";
      btn.classList.remove("unlocked");
      btn.title = "Unlock Private Chat / Login";
    }
  }

  function lockSession() {
    sessionUser = null;
    sessionToken = "";
    privateKeyObj = null;
    localStorage.removeItem("cc_token");
    localStorage.removeItem("cc_user");
    localStorage.removeItem("cc_priv_jwk");
    activePeer = null;
    updateLockUI();
    if (typeof connectLiveStream === "function") connectLiveStream();
    if (currentMode === "private") renderCurrentView();
  }

  function openAuthModal(focusComposeAfter = false) {
    authModal.dataset.focusAfter = focusComposeAfter ? "1" : "";
    document.getElementById("ccAuthErr").style.display = "none";
    document.getElementById("ccAuthName").value = sessionUser?.username || "";
    document.getElementById("ccAuthCode").value = "";
    authModal.classList.add("open");
    setTimeout(() => document.getElementById("ccAuthName").focus(), 80);
  }

  function setReply(msgId, preview) {
    replyState = { id: msgId, preview: (preview || "Media").slice(0, 80) };
    document.getElementById("ccReplyText").textContent = `Replying: ${replyState.preview}`;
    document.getElementById("ccReplyBar").style.display = "flex";
    document.getElementById("ccInput").focus();
  }

  function clearReply() {
    replyState = null;
    document.getElementById("ccReplyBar").style.display = "none";
  }

  async function renderMessages(list, isPrivate) {
    const body = document.getElementById("ccBody");
    if (!list.length) {
      body.innerHTML = `<div style="text-align:center;color:#94a3b8;font-size:12px;margin:auto">No messages yet. Say hello!</div>`;
      return;
    }
    const items = [];
    for (const m of list) {
      const mine = sessionUser && m.sender_id === sessionUser.id;
      const text = isPrivate ? await decryptPrivateText(m) : (m.body_text || "");
      let mediaHtml = "";
      if (m.media_path) {
        const src = isPrivate ? await decryptPrivateMedia(m) : m.media_path;
        if (src) {
          if (m.media_type === "image") {
            mediaHtml = `<img src="${src}" class="cc-media-img" onclick="window.open('${src}','_blank')" />`;
          } else if (m.media_type === "audio") {
            mediaHtml = `<audio controls src="${src}" class="cc-media-audio"></audio>`;
          }
        }
      }
      const replyHtml = m.reply_preview ? `<div class="cc-reply-quote">${escHtml(m.reply_preview)}</div>` : "";
      const previewForReply = text || (m.media_type === "audio" ? "Voice note" : "Image");
      items.push(`
        <div class="cc-msg ${mine ? "mine" : ""}"
             data-msg-id="${m.id}"
             data-mine="${mine ? "1" : "0"}"
             data-reply-txt="${escHtml(previewForReply)}"
             data-raw-txt="${escHtml(text)}">
          ${!isPrivate ? `<div class="cc-msg-meta" style="margin-bottom:2px;font-size:10px"><span class="cc-msg-sender">${escHtml(m.sender_name)}</span></div>` : ""}
          ${replyHtml}
          ${text ? `<div>${escHtml(text)}</div>` : ""}
          ${mediaHtml}
          <div class="cc-msg-actions" style="margin-top:2px;align-items:center;gap:6px;font-size:9.5px;color:#94a3b8">
            <span>${escHtml(fmtTime(m.created_at))}</span>
            <button type="button" data-reply-id="${m.id}" data-reply-txt="${escHtml(previewForReply)}" title="Reply" style="font-size:10px">↩</button>
            ${mine ? `<button type="button" data-del-id="${m.id}" title="Delete" style="color:#f87171;font-size:10px">🗑</button>` : ""}
          </div>
        </div>
      `);
    }
    body.innerHTML = items.join("");
    body.scrollTop = body.scrollHeight;

    async function deleteMessageById(id) {
      const res = await fetch(`/py/clock-chat/message/${id}`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${sessionToken}` },
      });
      if (res.status === 401) {
        lockSession();
        openAuthModal(false);
        return;
      }
      renderCurrentView();
    }

    body.querySelectorAll("[data-reply-id]").forEach((b) => {
      b.onclick = () => setReply(Number(b.dataset.replyId), b.dataset.replyTxt);
    });
    body.querySelectorAll("[data-del-id]").forEach((b) => {
      b.onclick = () => deleteMessageById(b.dataset.delId);
    });
    body.querySelectorAll(".cc-msg").forEach((el) => {
      el.oncontextmenu = (e) => {
        e.preventDefault();
        e.stopPropagation();
        const msgId = Number(el.dataset.msgId);
        const isMine = el.dataset.mine === "1";
        const rTxt = el.dataset.replyTxt || "Message";
        const rawTxt = el.dataset.rawTxt || "";
        const canDelete = isMine || !sessionUser;

        ctxMenu.innerHTML = `
          <button type="button" id="ccCtxReply">↩ Reply</button>
          ${rawTxt ? `<button type="button" id="ccCtxCopy">📋 Copy Text</button>` : ""}
          ${canDelete ? `<button type="button" class="del" id="ccCtxDel">${isMine ? "🗑 Delete Message" : "🔒 Unlock & Delete"}</button>` : ""}
        `;
        ctxMenu.style.display = "flex";
        const x = Math.min(e.clientX, window.innerWidth - 165);
        const y = Math.min(e.clientY, window.innerHeight - 130);
        ctxMenu.style.left = `${Math.max(8, x)}px`;
        ctxMenu.style.top = `${Math.max(8, y)}px`;

        document.getElementById("ccCtxReply").onclick = () => {
          ctxMenu.style.display = "none";
          setReply(msgId, rTxt);
        };
        const copyBtn = document.getElementById("ccCtxCopy");
        if (copyBtn) {
          copyBtn.onclick = () => {
            ctxMenu.style.display = "none";
            navigator.clipboard?.writeText(rawTxt);
          };
        }
        const delBtn = document.getElementById("ccCtxDel");
        if (delBtn) {
          delBtn.onclick = () => {
            ctxMenu.style.display = "none";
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
    const body = document.getElementById("ccBody");
    const peerBar = document.getElementById("ccPeerBar");
    const compose = document.getElementById("ccCompose");
    document.getElementById("ccTabGroup").classList.toggle("active", currentMode === "group");
    document.getElementById("ccTabPrivate").classList.toggle("active", currentMode === "private");

    if (currentMode === "group") {
      peerBar.style.display = "none";
      compose.style.display = "flex";
      body.innerHTML = `<div style="text-align:center;color:#94a3b8;font-size:12px;margin:auto">Loading group chat...</div>`;
      const res = await fetch("/py/clock-chat/group");
      const data = await res.json();
      await renderMessages(data.messages || [], false);
      return;
    }

    if (!sessionUser || !privateKeyObj) {
      peerBar.style.display = "none";
      compose.style.display = "none";
      body.innerHTML = `
        <div style="text-align:center;margin:auto;padding:16px">
          <div style="font-size:28px;margin-bottom:8px">🔒</div>
          <div style="font-size:13px;font-weight:700;margin-bottom:6px">Private Encrypted Chats</div>
          <div style="font-size:11.5px;color:#94a3b8;margin-bottom:12px">Tap the Lock icon or button below to enter your Security Code.</div>
          <button type="button" id="ccUnlockCenter" style="padding:8px 16px;border-radius:8px;border:none;background:#2563eb;color:#fff;font-weight:700;cursor:pointer">🔓 Unlock Private Chat</button>
        </div>
      `;
      document.getElementById("ccUnlockCenter").onclick = () => openAuthModal(false);
      return;
    }

    if (!activePeer) {
      peerBar.style.display = "none";
      compose.style.display = "none";
      body.innerHTML = `<div style="text-align:center;color:#94a3b8;font-size:12px;margin:auto">Loading contacts...</div>`;
      const res = await fetch("/py/clock-chat/private-threads", {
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
      body.innerHTML = threads
        .map(
          (u) => `
          <div class="cc-peer-row" data-uid="${u.id}">
            <div>
              <div style="font-size:13px;font-weight:700">👤 ${escHtml(u.username)}</div>
              <div style="font-size:11px;color:#94a3b8">${u.last_at ? escHtml(fmtTime(u.last_at)) : "Tap to start encrypted chat"}</div>
            </div>
            <span style="font-size:11px;color:#38bdf8">${u.msg_count || 0} ›</span>
          </div>
        `,
        )
        .join("");
      body.querySelectorAll(".cc-peer-row").forEach((row) => {
        row.onclick = () => {
          activePeer = threads.find((x) => x.id === Number(row.dataset.uid));
          renderCurrentView();
        };
      });
      return;
    }

    peerBar.style.display = "flex";
    document.getElementById("ccPeerTitle").textContent = `👤 ${activePeer.username}`;
    compose.style.display = "flex";
    const res = await fetch(`/py/clock-chat/private/${activePeer.id}`, {
      headers: { Authorization: `Bearer ${sessionToken}` },
    });
    const data = await res.json();
    await renderMessages(data.messages || [], true);
  }

  async function compressImage(file) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      const url = URL.createObjectURL(file);
      img.onload = () => {
        const maxW = 960;
        const scale = img.width > maxW ? maxW / img.width : 1;
        const canvas = document.createElement("canvas");
        canvas.width = Math.round(img.width * scale);
        canvas.height = Math.round(img.height * scale);
        canvas.getContext("2d").drawImage(img, 0, 0, canvas.width, canvas.height);
        URL.revokeObjectURL(url);
        canvas.toBlob((blob) => resolve(blob), "image/jpeg", 0.72);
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
    const input = document.getElementById("ccInput");
    const txt = input.value.trim();
    if (!txt && !pendingMedia) return;

    const payload = {
      chat_type: currentMode,
      reply_to_id: replyState?.id || null,
      reply_preview: replyState?.preview || null,
    };

    if (currentMode === "group") {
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
        new TextEncoder().encode(txt || ""),
        sessionUser.public_key_jwk,
        activePeer.public_key_jwk,
      );
      payload.cipher_sender = JSON.stringify({ i: encText.iv, d: b64FromBuf(encText.cipherBuf), k: encText.keySender });
      payload.cipher_recipient = JSON.stringify({ i: encText.iv, d: b64FromBuf(encText.cipherBuf), k: encText.keyRecip });

      if (pendingMedia) {
        const rawBuf = await pendingMedia.blob.arrayBuffer();
        const encMedia = await encryptForPair(rawBuf, sessionUser.public_key_jwk, activePeer.public_key_jwk);
        payload.media_type = pendingMedia.type;
        payload.media_ext = "enc";
        payload.media_base64 = b64FromBuf(encMedia.cipherBuf);
        payload.media_enc_meta = JSON.stringify({
          i: encMedia.iv,
          ks: encMedia.keySender,
          kr: encMedia.keyRecip,
          mime: pendingMedia.mime,
        });
      }
    }

    const res = await fetch("/py/clock-chat/send", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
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
      input.value = "";
      pendingMedia = null;
      document.getElementById("ccImgBtn").style.background = "";
      document.getElementById("ccMicBtn").style.background = "";
      clearReply();
      renderCurrentView();
    }
  }

  const toastEl = document.createElement("div");
  toastEl.className = "cc-toast";
  document.body.appendChild(toastEl);
  let toastTimer = null;

  let activeAlertAudio = null;

  function stopAlertNow() {
    if (activeAlertAudio) {
      try {
        activeAlertAudio.pause();
        activeAlertAudio.currentTime = 0;
      } catch {}
      activeAlertAudio = null;
    }
    fab.classList.remove("has-unread");
    toastEl.style.display = "none";
  }

  function playAlertSound(type) {
    stopAlertNow();
    const file = type === "private" ? "/alert_mp3/private.mp3" : "/alert_mp3/group.mp3";
    try {
      activeAlertAudio = new Audio(file);
      activeAlertAudio.volume = 0.9;
      activeAlertAudio.play().catch(() => {});
    } catch {}
  }

  function showChatToast(ev) {
    if (panel.classList.contains("open")) return;
    toastEl.textContent =
      ev.type === "private"
        ? `🔒 New Private Message from ${ev.sender_name || "User"}`
        : `💬 New Group Message from ${ev.sender_name || "User"}`;
    toastEl.style.display = "block";
    toastEl.onclick = () => {
      toastEl.style.display = "none";
      fab.classList.remove("has-unread");
      currentMode = ev.type === "private" ? "private" : "group";
      if (ev.type === "private" && ev.sender_id) {
        activePeer = { id: ev.sender_id, username: ev.sender_name };
      }
      panel.classList.add("open");
      renderCurrentView();
    };
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      toastEl.style.display = "none";
    }, 4500);
  }

  const chatBus = typeof BroadcastChannel !== "undefined" ? new BroadcastChannel("clock_chat_bus") : null;
  const tabClientId = Math.random().toString(36).slice(2);
  let chatEventSource = null;
  let lastHandledEvId = 0;

  function handleIncomingLiveEvent(ev, playSound) {
    if (!ev || (ev.id && ev.id <= lastHandledEvId)) return;
    if (ev.id) lastHandledEvId = ev.id;
    if (sessionUser && ev.sender_id === sessionUser.id) return;
    window.dispatchEvent(new Event("cc-unhide-widgets"));
    if (playSound) playAlertSound(ev.type);
    if (panel.classList.contains("open")) {
      renderCurrentView();
    } else {
      fab.classList.add("has-unread");
      showChatToast(ev);
    }
  }

  if (chatBus) {
    chatBus.onmessage = (m) => {
      if (m.data?.type === "chat-ev") {
        handleIncomingLiveEvent(m.data.ev, false);
      }
    };
  }

  function connectLiveStream(forceLeader = false) {
    const now = Date.now();
    const leader = JSON.parse(localStorage.getItem("cc_sse_leader") || "null");
    const isLeaderAlive = leader && now - leader.ts < 12000;
    if (!forceLeader && isLeaderAlive && leader.id !== tabClientId) {
      if (chatEventSource) {
        chatEventSource.close();
        chatEventSource = null;
      }
      return;
    }
    localStorage.setItem("cc_sse_leader", JSON.stringify({ id: tabClientId, ts: now }));
    if (chatEventSource) {
      chatEventSource.close();
      chatEventSource = null;
    }
    const url = sessionToken
      ? `/py/clock-chat/stream?token=${encodeURIComponent(sessionToken)}`
      : "/py/clock-chat/stream";
    chatEventSource = new EventSource(url);
    chatEventSource.onmessage = (e) => {
      try {
        const ev = JSON.parse(e.data);
        if (chatBus) chatBus.postMessage({ type: "chat-ev", ev });
        handleIncomingLiveEvent(ev, true);
      } catch {}
    };
  }

  connectLiveStream();
  setInterval(() => {
    const now = Date.now();
    const leader = JSON.parse(localStorage.getItem("cc_sse_leader") || "null");
    if (!leader || now - leader.ts >= 12000 || leader.id === tabClientId) {
      connectLiveStream(true);
    }
  }, 5000);

  fab.onclick = () => {
    stopAlertNow();
    panel.classList.toggle("open");
    if (panel.classList.contains("open")) {
      renderCurrentView();
    }
  };
  fab.oncontextmenu = (e) => {
    e.preventDefault();
    stopAlertNow();
    panel.classList.add("open");
    renderCurrentView();
    if (!sessionUser || !privateKeyObj) {
      openAuthModal(true);
    } else {
      setTimeout(() => document.getElementById("ccInput").focus(), 80);
    }
  };

  document.getElementById("ccCloseBtn").onclick = () => panel.classList.remove("open");
  document.getElementById("ccRefreshBtn").onclick = () => renderCurrentView();
  document.getElementById("ccTabGroup").onclick = () => {
    currentMode = "group";
    renderCurrentView();
  };
  document.getElementById("ccTabPrivate").onclick = () => {
    currentMode = "private";
    renderCurrentView();
  };
  document.getElementById("ccPeerBack").onclick = () => {
    activePeer = null;
    renderCurrentView();
  };
  document.getElementById("ccLockBtn").onclick = () => {
    if (sessionUser && privateKeyObj) {
      lockSession();
    } else {
      openAuthModal(false);
    }
  };
  document.getElementById("ccReplyCancel").onclick = clearReply;
  document.getElementById("ccSendBtn").onclick = sendCurrentMessage;
  document.getElementById("ccInput").onkeydown = (e) => {
    if (e.key === "Enter") sendCurrentMessage();
  };

  document.getElementById("ccImgBtn").onclick = () => document.getElementById("ccImgInput").click();
  document.getElementById("ccImgInput").onchange = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const blob = await compressImage(file);
    pendingMedia = { type: "image", ext: "jpg", mime: "image/jpeg", blob };
    document.getElementById("ccImgBtn").style.background = "#059669";
    e.target.value = "";
  };

  let voiceCtx = null;
  let voiceRaf = null;
  let voiceTimerId = null;
  let voiceSec = 0;
  let voicePaused = false;
  let voiceAction = "attach";

  function stopVoiceUI() {
    if (voiceRaf) cancelAnimationFrame(voiceRaf);
    if (voiceTimerId) clearInterval(voiceTimerId);
    voiceRaf = null;
    voiceTimerId = null;
    if (voiceCtx) {
      voiceCtx.close().catch(() => {});
      voiceCtx = null;
    }
    document.getElementById("ccVoiceBar").classList.remove("active");
    document.getElementById("ccCompose").style.display = "flex";
    document.getElementById("ccVoicePause").textContent = "⏸";
    voicePaused = false;
  }

  document.getElementById("ccMicBtn").onclick = async () => {
    if (!sessionUser || !privateKeyObj) {
      openAuthModal(false);
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      audioChunks = [];
      voiceSec = 0;
      voicePaused = false;
      voiceAction = "attach";

      const composeEl = document.getElementById("ccCompose");
      const voiceBar = document.getElementById("ccVoiceBar");
      const timerEl = document.getElementById("ccVoiceTimer");
      const canvas = document.getElementById("ccWaveCanvas");
      const ctx2d = canvas.getContext("2d");

      composeEl.style.display = "none";
      voiceBar.classList.add("active");
      timerEl.textContent = "0:00";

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
          ctx2d.fillStyle = "#38bdf8";
          ctx2d.fillRect(x, y, Math.max(2, gap - 3), bh);
        }
      }
      drawWave();

      voiceTimerId = setInterval(() => {
        if (!voicePaused) {
          voiceSec += 1;
          const m = Math.floor(voiceSec / 60);
          const s = String(voiceSec % 60).padStart(2, "0");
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
        if (voiceAction === "discard") {
          audioChunks = [];
          return;
        }
        const blob = new Blob(audioChunks, { type: "audio/webm" });
        pendingMedia = { type: "audio", ext: "webm", mime: "audio/webm", blob };
        if (voiceAction === "send") {
          await sendCurrentMessage();
        }
      };
      mediaRecorder.start(250);
    } catch {
      alert("Microphone access denied or unavailable.");
    }
  };

  document.getElementById("ccVoicePause").onclick = () => {
    if (!mediaRecorder) return;
    const pBtn = document.getElementById("ccVoicePause");
    if (mediaRecorder.state === "recording") {
      mediaRecorder.pause();
      voicePaused = true;
      pBtn.textContent = "▶";
    } else if (mediaRecorder.state === "paused") {
      mediaRecorder.resume();
      voicePaused = false;
      pBtn.textContent = "⏸";
    }
  };

  document.getElementById("ccVoiceDel").onclick = () => {
    voiceAction = "discard";
    if (mediaRecorder && mediaRecorder.state !== "inactive") {
      mediaRecorder.stop();
    } else {
      stopVoiceUI();
    }
  };

  document.getElementById("ccVoiceSend").onclick = () => {
    voiceAction = "send";
    if (mediaRecorder && mediaRecorder.state !== "inactive") {
      mediaRecorder.stop();
    }
  };

  document.getElementById("ccAuthClose").onclick = () => authModal.classList.remove("open");
  document.getElementById("ccModeLogin").onclick = () => {
    authMode = "login";
    document.getElementById("ccModeLogin").classList.add("active");
    document.getElementById("ccModeSignup").classList.remove("active");
  };
  document.getElementById("ccModeSignup").onclick = () => {
    authMode = "signup";
    document.getElementById("ccModeSignup").classList.add("active");
    document.getElementById("ccModeLogin").classList.remove("active");
  };

  document.getElementById("ccAuthSubmit").onclick = async () => {
    const name = document.getElementById("ccAuthName").value.trim();
    const code = document.getElementById("ccAuthCode").value.trim();
    const errEl = document.getElementById("ccAuthErr");
    errEl.style.display = "none";
    try {
      if (authMode === "signup") {
        const keys = await generateAndEncryptKeys(code);
        const res = await fetch("/py/clock-chat/auth/signup", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            username: name,
            code,
            public_key_jwk: keys.public_key_jwk,
            enc_private_key: keys.enc_private_key,
          }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.detail || "Signup failed");
        sessionToken = data.token;
        sessionUser = data.user;
        privateKeyObj = keys.kp.privateKey;
        localStorage.setItem("cc_priv_jwk", JSON.stringify(keys.privJwk));
      } else {
        const res = await fetch("/py/clock-chat/auth/login", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ username: name, code }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.detail || "Login failed");
        const unlocked = await unlockPrivateKey(data.user.enc_private_key, code);
        sessionToken = data.token;
        sessionUser = data.user;
        privateKeyObj = unlocked.keyObj;
        localStorage.setItem("cc_priv_jwk", JSON.stringify(unlocked.privJwk));
      }
      localStorage.setItem("cc_token", sessionToken);
      localStorage.setItem("cc_user", JSON.stringify(sessionUser));
      localStorage.setItem("cc_last_active", String(Date.now()));
      localStorage.setItem("cc_last_refresh", String(Date.now()));
      updateLockUI();
      if (typeof connectLiveStream === "function") connectLiveStream();
      authModal.classList.remove("open");
      renderCurrentView();
      if (authModal.dataset.focusAfter === "1") {
        setTimeout(() => document.getElementById("ccInput").focus(), 80);
      }
    } catch (e) {
      errEl.textContent = e.message || "Authentication failed";
      errEl.style.display = "block";
    }
  };
})();