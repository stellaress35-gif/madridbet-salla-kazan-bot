'use strict';

require('dotenv').config();
const rateLimit = require('express-rate-limit');
const ipRangeCheck = require('ip-range-check');

// Telegram'ın webhook IP aralıkları
const TELEGRAM_IP_RANGES = [
    '149.154.160.0/20',
    '91.108.4.0/22'
];

// Rate limiter - genel API
const apiLimiter = rateLimit({
    windowMs: 1 * 60 * 1000, // 1 dakika
    max: 300,
    standardHeaders: true,
    legacyHeaders: false,
    skip: (req) => {
        // Geliştirme ortamında veya localhost'ta rate limit uygulama
        if (process.env.NODE_ENV === 'development') return true;
        const ip = (req.ip || '').replace('::ffff:', '');
        return ip === '127.0.0.1' || ip === '::1';
    },
    message: { error: 'Çok fazla istek. Lütfen daha sonra tekrar deneyin.' }
});


// Rate limiter - bot webhook
const webhookLimiter = rateLimit({
    windowMs: 1 * 60 * 1000, // 1 dakika
    max: 60,
    message: { error: 'Rate limit aşıldı.' }
});

// Telegram IP kontrolü middleware
function checkTelegramIP(req, res, next) {
    if (process.env.NODE_ENV === 'development') {
        return next(); // Geliştirme ortamında IP kontrolü atla
    }

    const clientIP = req.ip ||
        req.headers['x-forwarded-for'] ||
        req.connection.remoteAddress ||
        '';

    const cleanIP = clientIP.replace('::ffff:', '');

    const isTelegramIP = TELEGRAM_IP_RANGES.some(range =>
        ipRangeCheck(cleanIP, range)
    );

    if (!isTelegramIP) {
        return res.status(403).json({ error: 'Yetkisiz erişim.' });
    }

    next();
}

// Webhook secret kontrolü
function checkWebhookSecret(req, res, next) {
    const secret = req.headers['x-telegram-bot-api-secret-token'];
    if (process.env.WEBHOOK_SECRET && secret !== process.env.WEBHOOK_SECRET) {
        return res.status(403).json({ error: 'Geçersiz webhook secret.' });
    }
    next();
}

// Admin kontrolü middleware
function requireAdmin(req, res, next) {
    const adminId = req.headers['x-admin-id'];
    if (!adminId || adminId !== process.env.ADMIN_CHAT_ID) {
        return res.status(401).json({ error: 'Admin yetkisi gerekli.' });
    }
    next();
}

// Hata yönetimi middleware
function errorHandler(err, req, res, next) {
    console.error('[ERROR]', err.message);
    res.status(500).json({
        error: 'Sunucu hatası oluştu.',
        ...(process.env.NODE_ENV === 'development' && { details: err.message })
    });
}

module.exports = {
    apiLimiter,
    webhookLimiter,
    checkTelegramIP,
    checkWebhookSecret,
    requireAdmin,
    errorHandler
};
