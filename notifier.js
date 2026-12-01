const { initializeApp, cert, getApps } = require('firebase-admin/app');
const { getMessaging } = require('firebase-admin/messaging');
const fs = require('fs');
const path = require('path');

const keyPath = path.join(__dirname, 'serviceAccountKey.json');
let fcmReady = false;
let messaging = null;

// Ưu tiên biến môi trường FIREBASE_SERVICE_ACCOUNT (dùng trên Render, không cần đưa file lên Git);
// nếu không có thì đọc file cục bộ serviceAccountKey.json.
function loadServiceAccount() {
    const fromEnv = process.env.FIREBASE_SERVICE_ACCOUNT;
    if (fromEnv && fromEnv.trim() !== '') {
        return JSON.parse(fromEnv);
    }
    if (fs.existsSync(keyPath)) {
        return JSON.parse(fs.readFileSync(keyPath, 'utf8'));
    }
    return null;
}

try {
    const raw = loadServiceAccount();
    if (raw) {
        if (!getApps().length) {
            initializeApp({ credential: cert(raw) });
        }
        messaging = getMessaging();
        fcmReady = true;
        console.log('[FCM] Đã khởi tạo Firebase Admin thành công.');
    } else {
        console.log('[FCM] Chưa có FIREBASE_SERVICE_ACCOUNT hoặc serviceAccountKey.json.');
    }
} catch (err) {
    console.error('[FCM] Lỗi khởi tạo Firebase Admin:', err.message);
}

const recentSignals = [];
const deviceTokens = new Set();
const sseClients = new Set();

// Có thể khai báo nhiều token, cách nhau bằng dấu phẩy. Token này luôn được nạp lại
// sau mỗi lần Render khởi động, nên push không bị mất khi server ngủ/restart.
(process.env.DEVICE_FCM_TOKEN || '')
.split(',')
    .map((t) => t.trim())
    .filter(Boolean)
    .forEach((t) => deviceTokens.add(t));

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

// Giữ kết nối SSE không bị proxy của Render cắt vì "im lặng" quá lâu.
// Dòng bắt đầu bằng ":" là chú thích, app Flutter đã bỏ qua các dòng này.
setInterval(() => {
    for (const client of sseClients) {
        client.write(': ping\n\n');
    }
}, 25000).unref();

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

        try {
            const response = await messaging.sendEachForMulticast({
                tokens: tokenList,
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

            sentCount = response.successCount;
            failedCount = response.failureCount;

            response.responses.forEach((r, i) => {
                if (r.success) return;
                const code = (r.error && r.error.code) || '';
                fcmErrors.push({ token: tokenList[i].slice(0, 12) + '…', reason: code || r.error.message });
                // Token hỏng (gỡ app, đổi máy) thì xóa khỏi danh sách.
                if (
                    code === 'messaging/registration-token-not-registered' ||
                    code === 'messaging/invalid-registration-token'
                ) {
                    deviceTokens.delete(tokenList[i]);
                }
            });
        } catch (err) {
            failedCount = tokenList.length;
            fcmErrors.push({ reason: err.message });
            console.error('[FCM] Lỗi gửi thông báo:', err.message);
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