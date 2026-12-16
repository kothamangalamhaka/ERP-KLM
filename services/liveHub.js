const clients = new Set();

function sseHandler(req, res) {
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