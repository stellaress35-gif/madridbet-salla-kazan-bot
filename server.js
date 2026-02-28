'use strict';

require('dotenv').config();
const express = require('express');
const path = require('path');
const crypto = require('crypto');
const winston = require('winston');
const db = require('./database');
const security = require('./security');
const codes = require('./codes');
const bot = require('./bot');

const logger = winston.createLogger({
    level: 'info',
    format: winston.format.combine(
        winston.format.timestamp(),
        winston.format.colorize(),
        winston.format.printf(({ timestamp, level, message }) =>
            `${timestamp} [SERVER][${level}] ${message}`)
    ),
    transports: [new winston.transports.Console()]
});

const app = express();
const PORT = process.env.PORT || 3000;

// Basit in-memory token store (prod'da Redis kullanılabilir)
const activeSessions = new Set();

function generateToken() {
    return crypto.randomBytes(32).toString('hex');
}

// ─── Middleware ───────────────────────────────────────────────────────────────
app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use(security.apiLimiter);
// Statik dosyalar (login.html, app.js, css vb.) herkese açık
app.use(express.static(path.join(__dirname, 'public')));

// Panel auth middleware — cookie olarak gelen token'ı doğrular
function requirePanelAuth(req, res, next) {
    const token = req.headers['x-panel-token'] ||
        (req.headers.cookie || '').split(';')
            .map(c => c.trim())
            .find(c => c.startsWith('panel_token='))?.split('=')[1];

    if (!token || !activeSessions.has(token)) {
        // API isteği mi yoksa sayfa isteği mi?
        if (req.path.startsWith('/api/')) {
            return res.status(401).json({ error: 'Oturum açmanız gerekiyor.' });
        }
        return res.redirect('/login');
    }
    next();
}

// ─── Public (korumasız) ───────────────────────────────────────────────────────

// Login sayfası
app.get('/login', (req, res) => {
    res.sendFile(path.join(__dirname, 'public', 'login.html'));
});

// Login POST
app.post('/api/login', (req, res) => {
    const { password } = req.body;
    const correct = process.env.PANEL_PASSWORD || 'admin123';

    if (!password || password !== correct) {
        return res.status(401).json({ success: false, error: 'Şifre yanlış.' });
    }

    const token = generateToken();
    activeSessions.add(token);

    // 8 saat sonra token'ı sil
    setTimeout(() => activeSessions.delete(token), 8 * 60 * 60 * 1000);

    res.setHeader('Set-Cookie', `panel_token=${token}; HttpOnly; Path=/; Max-Age=28800`);
    res.json({ success: true, token });
});

// Logout
app.post('/api/logout', (req, res) => {
    const token = (req.headers.cookie || '').split(';')
        .map(c => c.trim())
        .find(c => c.startsWith('panel_token='))?.split('=')[1];
    if (token) activeSessions.delete(token);
    res.setHeader('Set-Cookie', 'panel_token=; HttpOnly; Path=/; Max-Age=0');
    res.json({ success: true });
});

// Sağlık kontrolü (public)
app.get('/api/health', (req, res) => {
    res.json({ status: 'ok', bot: 'running', timestamp: new Date().toISOString(), version: '1.0.0' });
});

// ─── Korumalı Panel Sayfası ───────────────────────────────────────────────────
// index.html'e sadece giriş yapılmışsa erişilir
app.get('/', requirePanelAuth, (req, res) => {
    res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

// ─── Korumalı API Rotaları ────────────────────────────────────────────────────

app.get('/api/stats', requirePanelAuth, async (req, res) => {
    try {
        const userCount = await db.getUserCount();
        const draws = await db.getActiveDraws();
        res.json({ success: true, data: { total_users: userCount, active_draws: draws.length } });
    } catch { res.status(500).json({ success: false, error: 'Sunucu hatası.' }); }
});

app.get('/api/draws', requirePanelAuth, async (req, res) => {
    try {
        const draws = await db.getActiveDraws();
        res.json({ success: true, data: draws });
    } catch { res.status(500).json({ success: false, error: 'Sunucu hatası.' }); }
});

app.get('/api/leaderboard', requirePanelAuth, async (req, res) => {
    try {
        const limit = Math.min(parseInt(req.query.limit) || 10, 50);
        const leaders = await db.getLeaderboard(limit);
        res.json({ success: true, data: leaders });
    } catch { res.status(500).json({ success: false, error: 'Sunucu hatası.' }); }
});

app.get('/api/user/:telegramId', requirePanelAuth, async (req, res) => {
    try {
        const user = await db.getUser(parseInt(req.params.telegramId));
        if (!user) return res.status(404).json({ success: false, error: 'Kullanıcı bulunamadı.' });
        const { telegram_id, username, first_name, last_name, points, tickets, joined_at } = user;
        res.json({ success: true, data: { telegram_id, username, first_name, last_name, points, tickets, joined_at } });
    } catch { res.status(500).json({ success: false, error: 'Sunucu hatası.' }); }
});

// Admin API
app.post('/api/admin/draws', requirePanelAuth, async (req, res) => {
    const { title, description, prize, ends_at } = req.body;
    if (!title || !prize)
        return res.status(400).json({ success: false, error: 'Başlık ve ödül gereklidir.' });
    try {
        const drawId = await db.createDraw(title, description || '', prize, ends_at || null);
        res.json({ success: true, data: { drawId } });
    } catch (err) { res.status(500).json({ success: false, error: err.message }); }
});

app.post('/api/admin/draws/:id/finish', requirePanelAuth, async (req, res) => {
    try {
        const winnerId = await db.pickDrawWinner(parseInt(req.params.id));
        if (!winnerId) return res.status(400).json({ success: false, error: 'Katılımcı yok.' });
        const winner = await db.getUser(winnerId);
        res.json({ success: true, data: { winner_id: winnerId, winner } });
    } catch (err) { res.status(500).json({ success: false, error: err.message }); }
});

// ─── Promo Kod API (Dahili) ──────────────────────────────────────────────

// Kod üret (dahili — bot tarafından çağrılır)
app.post('/api/codes/generate', requirePanelAuth, async (req, res) => {
    const { site_id } = req.body;
    if (!site_id) return res.status(400).json({ success: false, error: 'site_id gerekli.' });
    try {
        const result = await codes.generateCode(parseInt(site_id));
        res.json({ success: true, data: result });
    } catch (err) { res.status(500).json({ success: false, error: err.message }); }
});

// Kod istatistikleri
app.get('/api/codes/stats', requirePanelAuth, async (req, res) => {
    try {
        const stats = await codes.getCodeStats();
        res.json({ success: true, data: stats });
    } catch (err) { res.status(500).json({ success: false, error: err.message }); }
});

// Admin: Toplu kod yükle
// Body: { site_id: 1, codes: ["KOD1", "KOD2", ...] }
app.post('/api/admin/codes/load', requirePanelAuth, async (req, res) => {
    const { site_id, codes: codeList } = req.body;
    if (!site_id || !Array.isArray(codeList) || !codeList.length)
        return res.status(400).json({ success: false, error: 'site_id ve codes dizisi gerekli.' });
    try {
        const saved = await codes.bulkLoadCodes(parseInt(site_id), codeList);
        res.json({ success: true, data: { saved, total: codeList.length } });
    } catch (err) { res.status(500).json({ success: false, error: err.message }); }
});

// Admin: Kullanılmamış kod listesi
app.get('/api/admin/codes', requirePanelAuth, async (req, res) => {
    const siteId = parseInt(req.query.site_id) || null;
    try {
        const sql = siteId
            ? 'SELECT * FROM promo_codes WHERE used=0 AND site_id=? ORDER BY id'
            : 'SELECT * FROM promo_codes WHERE used=0 ORDER BY site_id, id';
        const params = siteId ? [siteId] : [];
        const rows = await new Promise((resolve, reject) =>
            db.getDB().all(sql, params, (err, r) => err ? reject(err) : resolve(r))
        );
        res.json({ success: true, data: rows });
    } catch (err) { res.status(500).json({ success: false, error: err.message }); }
});

// Tüm kullanıcıları listele (admin)
app.get('/api/admin/users', requirePanelAuth, async (req, res) => {
    try {
        const rows = await new Promise((resolve, reject) =>
            db.getDB().all(
                'SELECT telegram_id, username, first_name, last_name, last_code_at FROM users ORDER BY last_code_at DESC NULLS LAST',
                [], (err, r) => err ? reject(err) : resolve(r)
            )
        );
        res.json({ success: true, data: rows });
    } catch (err) { res.status(500).json({ success: false, error: err.message }); }
});

// Kullanıcı bilgilerini güncelle
app.put('/api/admin/users/:id', requirePanelAuth, async (req, res) => {
    const { site_username, tc_no, phone, points, tickets } = req.body;
    const id = req.params.id;
    try {
        await new Promise((resolve, reject) =>
            db.getDB().run(
                `UPDATE users SET
                    site_username = COALESCE(?, site_username),
                    tc_no         = COALESCE(?, tc_no),
                    phone         = COALESCE(?, phone),
                    points        = COALESCE(?, points),
                    tickets       = COALESCE(?, tickets)
                WHERE telegram_id = ?`,
                [
                    site_username?.trim() || null,
                    tc_no?.trim() || null,
                    phone?.trim() || null,
                    points != null ? Number(points) : null,
                    tickets != null ? Number(tickets) : null,
                    id
                ],
                (err) => err ? reject(err) : resolve()
            )
        );
        res.json({ success: true });
    } catch (err) { res.status(500).json({ success: false, error: err.message }); }
});

// Belirli kullanıcının haftalık hakkını sıfırla
app.post('/api/admin/users/:id/reset-code', requirePanelAuth, async (req, res) => {
    try {
        await new Promise((resolve, reject) =>
            db.getDB().run('UPDATE users SET last_code_at = NULL WHERE telegram_id = ?',
                [req.params.id], (err) => err ? reject(err) : resolve())
        );
        res.json({ success: true });
    } catch (err) { res.status(500).json({ success: false, error: err.message }); }
});

// Tüm kullanıcıların hakkını sıfırla
app.post('/api/admin/reset-all-codes', requirePanelAuth, async (req, res) => {
    try {
        const result = await new Promise((resolve, reject) =>
            db.getDB().run('UPDATE users SET last_code_at = NULL', [], function (err) {
                err ? reject(err) : resolve(this.changes);
            })
        );
        res.json({ success: true, data: { reset: result } });
    } catch (err) { res.status(500).json({ success: false, error: err.message }); }
});


const HAFTA_MS = 7 * 24 * 60 * 60 * 1000;

// Profil tamamlanmış mı kontrolü (TC, telefon, site_username)
app.get('/api/webapp/check-profile', async (req, res) => {
    const uid = parseInt(req.query.uid);
    if (!uid) return res.json({ complete: false });
    try {
        const user = await db.getUser(uid);
        if (!user) return res.json({ complete: false });
        const complete = !!(user.site_username && user.tc_no && user.phone);
        res.json({ complete });
    } catch (err) { res.json({ complete: false }); }
});

// Kayıt bilgilerini güncelle (WebApp üzerinden)
app.post('/api/webapp/register', async (req, res) => {
    const { uid, site_username, tc_no, phone } = req.body;
    if (!uid || !site_username || !tc_no || !phone)
        return res.status(400).json({ success: false, error: 'Tüm alanlar zorunludur.' });

    // Validasyonlar
    if (!/^\d{11}$/.test(tc_no))
        return res.status(400).json({ success: false, error: 'TC kimlik no 11 rakam olmalıdır.' });
    if (!/^(\+90|0)?[5][0-9]{9}$/.test(phone.replace(/[\s\-()+]/g, '')))
        return res.status(400).json({ success: false, error: 'Geçersiz telefon numarası.' });
    if (site_username.length < 2 || site_username.length > 50)
        return res.status(400).json({ success: false, error: 'Kullanıcı adı 2-50 karakter olmalıdır.' });

    try {
        // Önce kullanıcıyı oluştur/güncelle (yeni kullanıcı olabilir)
        await db.upsertUser(uid, '', 'Üye', '');
        // Sonra kayıt bilgilerini yaz
        await new Promise((resolve, reject) =>
            db.getDB().run(
                'UPDATE users SET site_username=?, tc_no=?, phone=? WHERE telegram_id=?',
                [site_username.trim(), tc_no.trim(), phone.replace(/[\s\-()+]/g, ''), uid],
                (err) => err ? reject(err) : resolve()
            )
        );
        res.json({ success: true });
    } catch (err) { res.status(500).json({ success: false, error: err.message }); }
});

// Haftalık hak kontrolü
app.get('/api/webapp/check', async (req, res) => {
    const uid = parseInt(req.query.uid);
    if (!uid) return res.json({ canGet: false, error: 'uid gerekli' });
    try {
        const user = await db.getUser(uid);
        if (!user) return res.json({ canGet: true }); // Yeni kullanıcı
        if (!user.last_code_at) return res.json({ canGet: true });
        const gecen = Date.now() - new Date(user.last_code_at).getTime();
        if (gecen >= HAFTA_MS) return res.json({ canGet: true });
        res.json({ canGet: false, remainMs: HAFTA_MS - gecen });
    } catch (err) { res.status(500).json({ canGet: false, error: err.message }); }
});

// WebApp üzerinden kod üret
app.post('/api/webapp/kod', async (req, res) => {
    const uid = parseInt(req.body.uid);
    if (!uid) return res.status(400).json({ success: false, error: 'uid gerekli' });
    try {
        // Haftalık kontrol
        const user = await db.getUser(uid);
        if (user?.last_code_at) {
            const gecen = Date.now() - new Date(user.last_code_at).getTime();
            if (gecen < HAFTA_MS) {
                return res.status(429).json({ success: false, error: 'Haftalık hakkınız doldu.' });
            }
        }
        // Kullanıcı yoksa oluştur
        if (!user) {
            await db.upsertUser(uid, '', 'WebApp Kullanıcısı', '');
        }
        // Sadece KingRoyal (site 2)
        const result = await codes.generateCode(2, uid);
        // last_code_at güncelle
        await new Promise((resolve, reject) =>
            db.getDB().run('UPDATE users SET last_code_at = CURRENT_TIMESTAMP WHERE telegram_id = ?',
                [uid], (err) => err ? reject(err) : resolve())
        );
        res.json({ success: true, code: result.code, site: result.site });
    } catch (err) { res.status(500).json({ success: false, error: err.message }); }
});

// Ödül geçmişi (hangi üye hangi kodu aldı)
app.get('/api/admin/rewards', requirePanelAuth, async (req, res) => {
    try {
        const rows = await new Promise((resolve, reject) =>
            db.getDB().all(`
                SELECT p.id, p.code, p.site_name, p.used_at,
                       u.telegram_id, u.site_username, u.username, u.first_name
                FROM promo_codes p
                LEFT JOIN users u ON u.telegram_id = p.used_by
                WHERE p.used = 1
                ORDER BY p.used_at DESC
                LIMIT 500
            `, [], (err, r) => err ? reject(err) : resolve(r))
        );
        res.json({ success: true, data: rows });
    } catch (err) { res.status(500).json({ success: false, error: err.message }); }
});

// 404
app.use((req, res) => res.status(404).json({ error: 'Sayfa bulunamadı.' }));

app.use(security.errorHandler);

// ─── Başlat ───────────────────────────────────────────────────────────────────
async function start() {
    try {
        await db.initDB();
        // codes modülüne DB bağlantısını ver
        codes.setDB(db.getDB());
        app.listen(PORT, () => {
            logger.info(`🚀 KingRoyal Kazan Panel → http://localhost:${PORT}/login`);
            logger.info(`🔐 Şifre: ${process.env.PANEL_PASSWORD || 'admin123'}`);
            logger.info(`👑 KingRoyal Bot polling modunda...`);
        });
    } catch (err) {
        logger.error('Başlatma hatası: ' + err.message);
        process.exit(1);
    }
}

start();
module.exports = app;