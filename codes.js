'use strict';

require('dotenv').config();
const crypto = require('crypto');
const winston = require('winston');

const logger = winston.createLogger({
    level: 'info',
    format: winston.format.combine(
        winston.format.timestamp(),
        winston.format.printf(({ timestamp, level, message }) =>
            `${timestamp} [CODES][${level.toUpperCase()}] ${message}`)
    ),
    transports: [new winston.transports.Console()]
});

// ─── Site Tanımları ───────────────────────────────────────────────────────────
const SITES = [
    { id: 1, name: 'MeritKing', prefix: 'MK' },
    { id: 2, name: 'KingRoyal', prefix: 'KR' },
    { id: 3, name: 'Dercirt', prefix: 'DC' }
];

// ─── Benzersiz Kod Üret ────────────────────────────────────────────────────────
// Format: MK-A3F7-2B1C-9D4E  (prefix + 3 blok 4 hex)
function createCode(prefix) {
    const part = () => crypto.randomBytes(2).toString('hex').toUpperCase();
    return `${prefix}-${part()}-${part()}-${part()}`;
}

// ─── Dahili Üretim (DB'den veya yeni) ────────────────────────────────────────
let dbRef = null;

function setDB(database) {
    dbRef = database;
}

function dbRun(sql, params = []) {
    return new Promise((resolve, reject) => {
        dbRef.run(sql, params, function (err) {
            if (err) reject(err); else resolve(this);
        });
    });
}

function dbGet(sql, params = []) {
    return new Promise((resolve, reject) => {
        dbRef.get(sql, params, (err, row) => {
            if (err) reject(err); else resolve(row);
        });
    });
}

// ─── Kod Üret ve DB'ye Kaydet ─────────────────────────────────────────────────
async function generateCode(siteId, userId = null) {
    const site = SITES.find(s => s.id === siteId);
    if (!site) throw new Error(`Bilinmeyen site ID: ${siteId}`);

    // Önce kullanılmamış hazır kod var mı kontrol et
    if (dbRef) {
        const ready = await dbGet(
            'SELECT code FROM promo_codes WHERE site_id = ? AND used = 0 ORDER BY RANDOM() LIMIT 1',
            [siteId]
        );
        if (ready) {
            await dbRun(
                'UPDATE promo_codes SET used = 1, used_by = ?, used_at = CURRENT_TIMESTAMP WHERE code = ?',
                [userId, ready.code]
            );
            logger.info(`${site.name} hazır kodu kullanıldı: ${ready.code}`);
            return { site: site.name, code: ready.code };
        }
    }

    // Yoksa yeni üret
    let code, attempts = 0;
    while (attempts < 10) {
        code = createCode(site.prefix);
        if (!dbRef) break;
        try {
            await dbRun(
                'INSERT INTO promo_codes (site_id, site_name, code, used, used_by, used_at) VALUES (?, ?, ?, 1, ?, CURRENT_TIMESTAMP)',
                [siteId, site.name, code, userId]
            );
            break;
        } catch (err) {
            if (err.message.includes('UNIQUE')) { attempts++; continue; }
            throw err;
        }
    }

    logger.info(`${site.name} yeni kod üretildi: ${code}`);
    return { site: site.name, code };
}

// ─── Admin: Toplu Kod Yükle (ön yükleme) ─────────────────────────────────────
async function bulkLoadCodes(siteId, codes) {
    const site = SITES.find(s => s.id === siteId);
    if (!site || !dbRef) return 0;

    let saved = 0;
    for (const code of codes) {
        try {
            await dbRun(
                'INSERT OR IGNORE INTO promo_codes (site_id, site_name, code) VALUES (?, ?, ?)',
                [siteId, site.name, code.trim()]
            );
            saved++;
        } catch { /* skip duplicates */ }
    }
    logger.info(`${site.name} için ${saved} kod yüklendi.`);
    return saved;
}

// ─── İstatistik ───────────────────────────────────────────────────────────────
async function getCodeStats() {
    if (!dbRef) return [];
    return new Promise((resolve, reject) => {
        dbRef.all(
            `SELECT site_name, 
                SUM(CASE WHEN used=0 THEN 1 ELSE 0 END) as available,
                SUM(CASE WHEN used=1 THEN 1 ELSE 0 END) as used_count
             FROM promo_codes GROUP BY site_id`,
            [],
            (err, rows) => err ? reject(err) : resolve(rows || [])
        );
    });
}

module.exports = { SITES, generateCode, bulkLoadCodes, getCodeStats, setDB };
