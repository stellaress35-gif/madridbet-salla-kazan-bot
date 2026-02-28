'use strict';

const sqlite3 = require('sqlite3').verbose();
const path = require('path');
const winston = require('winston');

const logger = winston.createLogger({
    level: 'info',
    format: winston.format.combine(
        winston.format.timestamp(),
        winston.format.printf(({ timestamp, level, message }) => `${timestamp} [${level.toUpperCase()}] ${message}`)
    ),
    transports: [new winston.transports.Console()]
});

const DB_PATH = path.join(__dirname, 'kazan.db');

let db;

function getDB() {
    if (!db) {
        db = new sqlite3.Database(DB_PATH, (err) => {
            if (err) {
                logger.error('Veritabanı bağlantı hatası: ' + err.message);
            } else {
                logger.info('SQLite veritabanına bağlandı: ' + DB_PATH);
            }
        });
    }
    return db;
}

function initDB() {
    return new Promise((resolve, reject) => {
        const database = getDB();

        database.serialize(() => {
            // Kullanıcılar tablosu
            database.run(`
        CREATE TABLE IF NOT EXISTS users (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          telegram_id INTEGER UNIQUE NOT NULL,
          username TEXT,
          first_name TEXT,
          last_name TEXT,
          site_username TEXT,
          tc_no TEXT,
          phone TEXT,
          points INTEGER DEFAULT 0,
          tickets INTEGER DEFAULT 0,
          joined_at DATETIME DEFAULT CURRENT_TIMESTAMP,
          last_active DATETIME DEFAULT CURRENT_TIMESTAMP,
          last_code_at DATETIME DEFAULT NULL
        )
      `);

            // Çekilişler tablosu
            database.run(`
        CREATE TABLE IF NOT EXISTS draws (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          title TEXT NOT NULL,
          description TEXT,
          prize TEXT NOT NULL,
          status TEXT DEFAULT 'active',
          winner_id INTEGER,
          created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
          ends_at DATETIME,
          FOREIGN KEY (winner_id) REFERENCES users(telegram_id)
        )
      `);

            // Katılımlar tablosu
            database.run(`
        CREATE TABLE IF NOT EXISTS entries (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          draw_id INTEGER NOT NULL,
          user_id INTEGER NOT NULL,
          tickets_used INTEGER DEFAULT 1,
          entered_at DATETIME DEFAULT CURRENT_TIMESTAMP,
          FOREIGN KEY (draw_id) REFERENCES draws(id),
          FOREIGN KEY (user_id) REFERENCES users(telegram_id)
        )
      `);

            // İşlem geçmişi tablosu
            database.run(`
        CREATE TABLE IF NOT EXISTS transactions (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          user_id INTEGER NOT NULL,
          type TEXT NOT NULL,
          amount INTEGER NOT NULL,
          description TEXT,
          created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
          FOREIGN KEY (user_id) REFERENCES users(telegram_id)
        )
      `);

            // Promo kodları tablosu
            database.run(`
        CREATE TABLE IF NOT EXISTS promo_codes (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          site_id INTEGER NOT NULL,
          site_name TEXT NOT NULL,
          code TEXT UNIQUE NOT NULL,
          used INTEGER DEFAULT 0,
          used_by INTEGER,
          created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
          used_at DATETIME
        )
      `, (err) => {
                if (err) reject(err);
                else {
                    logger.info('Veritabanı tabloları hazır.');
                    resolve();
                }
            });
        });
    });
}

// Kullanıcı kaydet veya güncelle
function upsertUser(telegramId, username, firstName, lastName) {
    return new Promise((resolve, reject) => {
        const database = getDB();
        database.run(
            `INSERT INTO users (telegram_id, username, first_name, last_name)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(telegram_id) DO UPDATE SET
         username = excluded.username,
         first_name = excluded.first_name,
         last_name = excluded.last_name,
         last_active = CURRENT_TIMESTAMP`,
            [telegramId, username, firstName, lastName],
            function (err) {
                if (err) reject(err);
                else resolve(this);
            }
        );
    });
}

// Kullanıcıyı getir
function getUser(telegramId) {
    return new Promise((resolve, reject) => {
        const database = getDB();
        database.get('SELECT * FROM users WHERE telegram_id = ?', [telegramId], (err, row) => {
            if (err) reject(err);
            else resolve(row);
        });
    });
}

// Puan ekle
function addPoints(telegramId, points, description = '') {
    return new Promise((resolve, reject) => {
        const database = getDB();
        database.serialize(() => {
            database.run(
                'UPDATE users SET points = points + ? WHERE telegram_id = ?',
                [points, telegramId]
            );
            database.run(
                'INSERT INTO transactions (user_id, type, amount, description) VALUES (?, "points", ?, ?)',
                [telegramId, points, description],
                function (err) {
                    if (err) reject(err);
                    else resolve(this);
                }
            );
        });
    });
}

// Bilet ekle
function addTickets(telegramId, tickets, description = '') {
    return new Promise((resolve, reject) => {
        const database = getDB();
        database.serialize(() => {
            database.run(
                'UPDATE users SET tickets = tickets + ? WHERE telegram_id = ?',
                [tickets, telegramId]
            );
            database.run(
                'INSERT INTO transactions (user_id, type, amount, description) VALUES (?, "ticket", ?, ?)',
                [telegramId, tickets, description],
                function (err) {
                    if (err) reject(err);
                    else resolve(this);
                }
            );
        });
    });
}

// Aktif çekilişleri getir
function getActiveDraws() {
    return new Promise((resolve, reject) => {
        const database = getDB();
        database.all(
            `SELECT d.*, 
        (SELECT COUNT(*) FROM entries e WHERE e.draw_id = d.id) as entry_count
       FROM draws d 
       WHERE d.status = 'active' 
       ORDER BY d.created_at DESC`,
            [],
            (err, rows) => {
                if (err) reject(err);
                else resolve(rows);
            }
        );
    });
}

// Çekiliş oluştur
function createDraw(title, description, prize, endsAt) {
    return new Promise((resolve, reject) => {
        const database = getDB();
        database.run(
            'INSERT INTO draws (title, description, prize, ends_at) VALUES (?, ?, ?, ?)',
            [title, description, prize, endsAt],
            function (err) {
                if (err) reject(err);
                else resolve(this.lastID);
            }
        );
    });
}

// Çekilişe katıl
function enterDraw(drawId, userId, ticketsUsed = 1) {
    return new Promise((resolve, reject) => {
        const database = getDB();
        database.run(
            'INSERT INTO entries (draw_id, user_id, tickets_used) VALUES (?, ?, ?)',
            [drawId, userId, ticketsUsed],
            function (err) {
                if (err) reject(err);
                else resolve(this);
            }
        );
    });
}

// Çekiliş kazananını belirle
function pickDrawWinner(drawId) {
    return new Promise((resolve, reject) => {
        const database = getDB();
        database.all(
            `SELECT e.user_id, e.tickets_used 
       FROM entries e 
       WHERE e.draw_id = ?`,
            [drawId],
            (err, entries) => {
                if (err) return reject(err);
                if (!entries.length) return resolve(null);

                // Bilet sayısına göre ağırlıklı seçim
                const pool = [];
                entries.forEach(e => {
                    for (let i = 0; i < e.tickets_used; i++) pool.push(e.user_id);
                });
                const winner = pool[Math.floor(Math.random() * pool.length)];

                database.run(
                    "UPDATE draws SET status = 'finished', winner_id = ? WHERE id = ?",
                    [winner, drawId],
                    (err2) => {
                        if (err2) reject(err2);
                        else resolve(winner);
                    }
                );
            }
        );
    });
}

// Sıralama listesi
function getLeaderboard(limit = 10) {
    return new Promise((resolve, reject) => {
        const database = getDB();
        database.all(
            'SELECT telegram_id, username, first_name, points, tickets FROM users ORDER BY points DESC LIMIT ?',
            [limit],
            (err, rows) => {
                if (err) reject(err);
                else resolve(rows);
            }
        );
    });
}

// Tüm kullanıcı sayısı
function getUserCount() {
    return new Promise((resolve, reject) => {
        const database = getDB();
        database.get('SELECT COUNT(*) as count FROM users', [], (err, row) => {
            if (err) reject(err);
            else resolve(row ? row.count : 0);
        });
    });
}

module.exports = {
    initDB,
    getDB,
    upsertUser,
    getUser,
    addPoints,
    addTickets,
    getActiveDraws,
    createDraw,
    enterDraw,
    pickDrawWinner,
    getLeaderboard,
    getUserCount
};
