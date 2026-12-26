const jwt = require('jsonwebtoken');
const clients = new Set();

function verifySseToken(req) {
    const authHeader = req.headers.authorization || '';
    const rawToken = authHeader.startsWith('Bearer ')
        ? authHeader.slice(7).trim()
        : String(req.query?.token || '').trim();
    if (!rawToken) return null;

    const secrets = [process.env.JWT_SECRET, process.env.DEBIT_NOTE_JWT_SECRET].filter(Boolean);
    for (const secret of secrets) {
        try {
            return jwt.verify(rawToken, secret);
        } catch {
            // Try next secret
        }
    }
    return null;
}

function verifyVatStreamCode(req) {
    const code = String(req.query?.vat_code || req.headers['x-vat-code'] || '').trim();
    const serverCode = process.env.VAT_TRACKER_CODE;
    if (code && serverCode && code === serverCode) {
        return { role: 'vat_tracker', module: 'vat_tracker', scope: 'vat_only' };
    }
    return null;
}

function sseHandler(req, res) {
    const user = verifySseToken(req) || verifyVatStreamCode(req);
    if (!user) {
        return res.status(401).json({ success: false, message: 'Unauthorized live stream access.' });
    }

    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    if (typeof res.flushHeaders === 'function') res.flushHeaders();

    const client = { res, user };
    res.write(': ok\n\n');
    clients.add(client);

    const hb = setInterval(() => {
        try {
            res.write(': ping\n\n');
        } catch {
            clearInterval(hb);
            clients.delete(client);
        }
    }, 25000);

    req.on('close', () => {
        clearInterval(hb);
        clients.delete(client);
    });
}

function canReceiveChannel(user, ch) {
    if (!user) return false;
    const role = String(user.role || '').trim().toLowerCase();
    const mod = String(user.module || '').trim().toLowerCase();
    const scope = String(user.scope || '').trim().toLowerCase();

    const isAdmin = !mod && !scope && ['super_admin', 'super admin', 'superadmin', 'admin'].includes(role);
    if (isAdmin) return true;

    if (ch === 'site_coordinator' || ch === 'site_coordinator_expense') {
        return false; // Admin-only channels
    }
    if (scope === 'vat_only') {
        return ch === 'vat' || ch === 'non_vat';
    }
    if (scope === 'debit_note_unlock') {
        return ch === 'debit_note';
    }
    if (mod === 'own_equipment') {
        return ch === 'non_vat' || ch === 'vat';
    }
    if (scope === 'einvoice' || mod === 'e-invoice') {
        return ch === 'vat' || ch === 'non_vat' || ch === 'payment';
    }
    return true;
}

function publish(ch, data) {
    if (clients.size === 0) return;
    const msg = `data: ${JSON.stringify({ ch, data })}\n\n`;
    for (const client of clients) {
        if (!canReceiveChannel(client.user, ch)) continue;
        try {
            client.res.write(msg);
        } catch {
            clients.delete(client);
        }
    }
}

module.exports = { sseHandler, publish };