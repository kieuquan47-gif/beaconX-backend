require('dotenv').config();
const express = require('express');
const cors = require('cors');
const {
    registerToken,
    addSseClient,
    handleIncomingSignal,
    getSignals,
} = require('./notifier');

const app = express();
const PORT = process.env.PORT || 3000;

app.use(cors());
app.use(express.json());

function checkApiKey(req, res, next) {
    const key = req.headers['x-api-key'];
    if (!process.env.API_KEY || key !== process.env.API_KEY) {
        return res.status(401).json({
            ok: false,
            error: 'Sai hoặc thiếu header x-api-key',
        });
    }
    next();
}

// Kiểm tra server hoạt động
app.get('/', (req, res) => {
    res.json({
        ok: true,
        service: 'Signal Notifier Backend',
        endpoints: [
            'POST /api/devices/register',
            'POST /api/signals',
            'GET /api/signals',
            'GET /api/stream',
        ],
    });
});

// Đăng ký FCM token từ app Flutter (hoặc Postman)
app.post('/api/devices/register', checkApiKey, (req, res) => {
    const { fcmToken } = req.body || {};
    if (!fcmToken || typeof fcmToken !== 'string' || !fcmToken.trim()) {
        return res.status(400).json({
            ok: false,
            error: 'Thiếu fcmToken',
        });
    }

    const tokens = registerToken(fcmToken);
    return res.json({
        ok: true,
        message: 'Đã lưu FCM token',
        registeredDevices: tokens.length,
    });
});

// Nhận tín hiệu từ bên ngoài và đẩy thông báo
app.post('/api/signals', checkApiKey, async(req, res) => {
    const { deviceId, status, message, value, fcmToken } = req.body || {};

    if (!deviceId || !status) {
        return res.status(400).json({
            ok: false,
            error: 'Bắt buộc phải có deviceId và status',
        });
    }

    try {
        const result = await handleIncomingSignal({ deviceId, status, message, value },
            fcmToken
        );
        return res.status(200).json({
            ok: true,
            message: 'Đã nhận tín hiệu và xử lý đẩy thông báo',
            ...result,
        });
    } catch (err) {
        console.error('[SERVER ERROR]', err);
        return res.status(500).json({
            ok: false,
            error: 'Lỗi nội bộ khi xử lý tín hiệu',
        });
    }
});

// Lấy danh sách tín hiệu gần đây
app.get('/api/signals', (req, res) => {
    const list = getSignals();
    res.json({
        ok: true,
        count: list.length,
        data: list,
    });
});

// Luồng SSE nhận tín hiệu trực tiếp (tiện test và nối Flutter)
app.get('/api/stream', (req, res) => {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders();

    res.write(`event: connected\ndata: ${JSON.stringify({ ok: true })}\n\n`);
    addSseClient(res);
});

app.listen(PORT, '0.0.0.0', () => {
    console.log(`Server đang chạy tại http://192.168.1.9:${PORT}`);
});