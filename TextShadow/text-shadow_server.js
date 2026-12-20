'use strict';

const fs = require('fs');
const path = require('path');
const http = require('http');
const WebSocket = require('ws');
const dataHandler = require('../../server/datahandler');
const helpers = require('../../server/helpers');
const { logInfo, logWarn, logError } = require('../../server/console');

const pluginName = 'Text Shadow';
const endpoint = '/text-shadow';
const updateInterval = 75;
const maxConnectionsPerIp = 5;
const maxBufferedBytes = 64 * 1024;
const configPath = path.resolve(__dirname, '../../plugins_configs/TextShadow.json');
const defaultSettings = { port: 8081, host: '0.0.0.0' };

function loadSettings() {
    fs.mkdirSync(path.dirname(configPath), { recursive: true });
    try {
        fs.writeFileSync(configPath, JSON.stringify(defaultSettings, null, 4) + '\n', { flag: 'wx' });
    } catch (error) {
        if (error.code !== 'EEXIST') throw error;
    }

    const configured = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    if (!configured || typeof configured !== 'object' || Array.isArray(configured)) {
        throw new Error('TextShadow.json must contain a JSON object.');
    }
    const settings = { ...defaultSettings, ...configured };
    if (!Number.isInteger(settings.port) || settings.port < 1 || settings.port > 65535) {
        throw new Error('Port must be an integer between 1 and 65535.');
    }
    if (typeof settings.host !== 'string' || !settings.host.trim()) {
        throw new Error('Host must be a nonempty address or hostname.');
    }
    return settings;
}

function rejectUpgrade(socket, status, reason) {
    if (!socket.destroyed) {
        socket.end(`HTTP/1.1 ${status} ${reason}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
    }
}

function startServer(settings) {
    const connectionsByIp = new Map();
    const webSocketServer = new WebSocket.Server({
        noServer: true,
        perMessageDeflate: true,
        maxPayload: 64 * 1024
    });

    const server = http.createServer((request, response) => {
        if (request.url === endpoint) {
            response.writeHead(426, { 'Content-Type': 'text/plain', Upgrade: 'websocket' });
            response.end('Connect to /text-shadow using a WebSocket client.\n');
        } else {
            response.writeHead(404);
            response.end();
        }
    });

    server.on('upgrade', async (request, socket, head) => {
        socket.on('error', () => socket.destroy());
        if (request.url !== endpoint) {
            rejectUpgrade(socket, 404, 'Not Found');
            return;
        }

        // This is a separate listener. Use the actual TCP peer rather than trusting forwarded headers.
        const directRequest = { headers: {}, socket: request.socket };
        const { ip, isLocal } = helpers.getClient(directRequest);
        if (helpers.isBanned(directRequest)) {
            rejectUpgrade(socket, 403, 'Forbidden');
            return;
        }

        if (!isLocal) {
            const count = connectionsByIp.get(ip) || 0;
            if (count >= maxConnectionsPerIp) {
                rejectUpgrade(socket, 429, 'Too Many Requests');
                return;
            }
            // Count handshakes as well as established sockets and release the slot exactly once.
            connectionsByIp.set(ip, count + 1);
            socket.once('close', () => {
                const remaining = connectionsByIp.get(ip) - 1;
                if (remaining === 0) connectionsByIp.delete(ip);
                else connectionsByIp.set(ip, remaining);
            });
        }

        try {
            if ((!isLocal && await helpers.isBannedAS(ip)) || helpers.isBanned(directRequest)) {
                rejectUpgrade(socket, 403, 'Forbidden');
                return;
            }
            if (socket.destroyed || !socket.writable) return;

            webSocketServer.handleUpgrade(request, socket, head, (ws) => {
                webSocketServer.emit('connection', ws, request);
            });
        } catch (error) {
            logWarn(`[${pluginName}] Connection failed: ${error.message}`);
            rejectUpgrade(socket, 503, 'Service Unavailable');
        }
    });

    webSocketServer.on('connection', (ws) => {
        ws.on('error', (error) => logWarn(`[${pluginName}] WebSocket error: ${error.message}`));
        ws.on('message', () => ws.close(1008, 'Receiver data endpoint is read-only'));
        ws.send(JSON.stringify(dataHandler.dataToSend));
    });

    let publishTimer;
    server.on('listening', () => {
        const address = server.address();
        const host = address.family === 'IPv6' ? `[${address.address}]` : address.address;
        logInfo(`[${pluginName}] Listening on ws://${host}:${address.port}${endpoint}`);

        // Sample the same receiver state used by the normal /text WebSocket.
        publishTimer = setInterval(() => {
            if (!webSocketServer.clients.size) return;
            const payload = JSON.stringify(dataHandler.dataToSend);
            webSocketServer.clients.forEach((ws) => {
                if (ws.readyState !== WebSocket.OPEN) return;
                if (ws.bufferedAmount > maxBufferedBytes) {
                    ws.terminate();
                    return;
                }
                ws.send(payload);
            });
        }, updateInterval);
        publishTimer.unref();
    });

    server.on('close', () => clearInterval(publishTimer));
    server.on('error', (error) => {
        logError(`[${pluginName}] Unable to listen on ${settings.host}:${settings.port}: ${error.message}`);
    });
    server.listen(settings.port, settings.host);
}

try {
    startServer(loadSettings());
} catch (error) {
    logError(`[${pluginName}] Could not start: ${error.message}`);
}
