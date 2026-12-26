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

function sseHandler(req, res) {
    const user = verifySseToken(req);
    if (!user) {
        return res.status(401).json({ success: false, message: 'Unauthorized live stream access.' });
    }

    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    if (typeof res.flushHeaders === 'function') res.flushHeaders();

    res.write(': ok\n\n');
    clients.add(res);

    const hb = setInterval(() => {
        try {
            res.write(': ping\n\n');
        } catch {
            clearInterval(hb);
            clients.delete(res);
        }
    }, 25000);

    req.on('close', () => {
        clearInterval(hb);
        clients.delete(res);
    });
}

function publish(ch, data) {
    if (clients.size === 0) return;
    const msg = `data: ${JSON.stringify({ ch, data })}\n\n`;
    for (const res of clients) {
        try {
            res.write(msg);
        } catch {
            clients.delete(res);
        }
    }
}

module.exports = { sseHandler, publish };