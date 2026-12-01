const { initializeApp, cert, getApps } = require('firebase-admin/app');
const { getMessaging } = require('firebase-admin/messaging');
const fs = require('fs');
const path = require('path');

const keyPath = path.join(__dirname, 'serviceAccountKey.json');
let fcmReady = false;
let messaging = null;

if (fs.existsSync(keyPath)) {
    try {
        const raw = JSON.parse(fs.readFileSync(keyPath, 'utf8'));

        if (!getApps().length) {
            initializeApp({
                credential: cert(raw),
            });
        }

        messaging = getMessaging();
        fcmReady = true;
        console.log('[FCM] Đã khởi tạo Firebase Admin thành công.');
    } catch (err) {
        console.error('[FCM] Lỗi đọc/khởi tạo serviceAccountKey.json:', err.message);
        console.error(err.stack);
    }
} else {
    console.log('[FCM] Chưa thấy serviceAccountKey.json.');
}

const recentSignals = [];
const deviceTokens = new Set();
const sseClients = new Set();

if (process.env.DEVICE_FCM_TOKEN && process.env.DEVICE_FCM_TOKEN.trim() !== '') {
    deviceTokens.add(process.env.DEVICE_FCM_TOKEN.trim());
}

function registerToken(token) {
    if (typeof token === 'string' && token.trim() !== '') {
        deviceTokens.add(token.trim());
    }
    return Array.from(deviceTokens);
}

function addSseClient(res) {
    sseClients.add(res);
    res.on('close', () => {
        sseClients.delete(res);
    });
}

function broadcastSse(eventName, payload) {
    const dataStr = `event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`;
    for (const client of sseClients) {
        client.write(dataStr);
    }
}

async function handleIncomingSignal(rawSignal, overrideToken) {
    const record = {
        id: `${Date.now()}-${Math.floor(Math.random() * 1000)}`,
        receivedAt: new Date().toISOString(),
        deviceId: String(rawSignal.deviceId).trim(),
        status: String(rawSignal.status).trim(),
        message: rawSignal.message ? String(rawSignal.message) : '',
        value: rawSignal.value !== undefined ? rawSignal.value : null,
    };

    recentSignals.unshift(record);
    if (recentSignals.length > 100) {
        recentSignals.pop();
    }

    console.log('[SIGNAL]', record);

    // Đẩy tín hiệu thời gian thực qua SSE
    broadcastSse('signal', record);

    // Gom danh sách FCM token để đẩy thông báo kiểu push notification
    const targets = new Set(deviceTokens);
    if (typeof overrideToken === 'string' && overrideToken.trim() !== '') {
        targets.add(overrideToken.trim());
    }

    const tokenList = Array.from(targets);
    let sentCount = 0;
    let failedCount = 0;
    const fcmErrors = [];

    if (fcmReady && tokenList.length > 0) {
        const title = `[${record.deviceId}] ${record.status}`;
        const body =
            record.message ||
            (record.value !== null ? `Giá trị: ${record.value}` : 'Có tín hiệu mới');

        for (const token of tokenList) {
            try {
                await admin.messaging().send({
                    token,
                    notification: {
                        title,
                        body,
                    },
                    data: {
                        id: record.id,
                        deviceId: record.deviceId,
                        status: record.status,
                        message: record.message,
                        value: record.value !== null ? String(record.value) : '',
                        receivedAt: record.receivedAt,
                    },
                    android: {
                        priority: 'high',
                        notification: {
                            channelId: 'signal_alerts_channel',
                            sound: 'default',
                            defaultVibrateTimings: true,
                        },
                    },
                    apns: {
                        payload: {
                            aps: {
                                sound: 'default',
                                badge: 1,
                            },
                        },
                    },
                });
                sentCount++;
            } catch (err) {
                failedCount++;
                fcmErrors.push({ token, reason: err.message });
            }
        }
    }

    return {
        record,
        fcm: {
            enabled: fcmReady,
            totalTokens: tokenList.length,
            sentCount,
            failedCount,
            errors: fcmErrors,
        },
    };
}

function getSignals() {
    return recentSignals;
}

module.exports = {
    registerToken,
    addSseClient,
    handleIncomingSignal,
    getSignals,
};