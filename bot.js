'use strict';

require('dotenv').config();
const TelegramBot = require('node-telegram-bot-api');
const winston = require('winston');
const db = require('./database');
const codes = require('./codes');

const logger = winston.createLogger({
    level: 'info',
    format: winston.format.combine(
        winston.format.timestamp(),
        winston.format.colorize(),
        winston.format.printf(({ timestamp, level, message }) =>
            `${timestamp} [BOT][${level}] ${message}`)
    ),
    transports: [new winston.transports.Console()]
});

const TOKEN = process.env.TELEGRAM_BOT_TOKEN;

if (!TOKEN || TOKEN === 'YOUR_BOT_TOKEN_HERE') {
    logger.warn('⚠️  TELEGRAM_BOT_TOKEN ayarlanmamış! .env dosyasını güncelleyin.');
}

// Bot'u polling modunda başlat (webhook yerine)
const bot = new TelegramBot(TOKEN || 'placeholder', {
    polling: TOKEN && TOKEN !== 'YOUR_BOT_TOKEN_HERE'
});

// ─── Yardımcı Fonksiyonlar ────────────────────────────────────────────────────

function getUserName(from) {
    if (from.username) return `@${from.username}`;
    return from.first_name + (from.last_name ? ` ${from.last_name}` : '');
}

function isAdmin(userId) {
    return String(userId) === String(process.env.ADMIN_CHAT_ID);
}

// Bilet fiyatı (puan cinsinden)
const TICKET_PRICE = 100;

// ─── Kayıt Durum Makinesi ────────────────────────────────────────────────────
// step: 'username' | 'tc' | 'phone'
const regState = new Map(); // userId → { step, site_username, tc_no }

function dbRunPromise(sql, params) {
    return new Promise((resolve, reject) =>
        db.getDB().run(sql, params, (err) => err ? reject(err) : resolve())
    );
}

function getWebAppUrl() {
    return process.env.WEBAPP_URL || `http://localhost:${process.env.PORT || 3000}/webapp.html`;
}

// Bot başladığında menu butonunu otomatik ayarla
async function setupMenuButton() {
    try {
        const url = getWebAppUrl();
        await bot.setMyCommands([
            { command: 'start', description: '⚽ MadridBet Salla Kazan\'ı başlat' },
            { command: 'kod', description: '🎁 Promo kod al' },
            { command: 'yardim', description: '❓ Yardım' }
        ]);
        // Menu butonunu WebApp olarak ayarla (sol alttaki ☰ ikonu)
        await bot.setChatMenuButton({
            menu_button: {
                type: 'web_app',
                text: '🎁 Kodu Al',
                web_app: { url }
            }
        });
        logger.info(`🎀 Menu butonu ayarlandı: ${url}`);
    } catch (err) {
        logger.warn('Menu butonu ayarlanamadı: ' + err.message);
    }
}

// Bot hazır olduğunda setup yap
setTimeout(setupMenuButton, 2000);

// /start
bot.onText(/\/start/, async (msg) => {
    const { id, username, first_name, last_name } = msg.from;
    const chatId = msg.chat.id;

    try {
        // Kullanıcıyı DB'ye ekle/güncelle (sessizce)
        await db.upsertUser(id, username, first_name, last_name);

        // Kalıcı klavye butonu ile gönder — her zaman altta görünür
        const webAppUrl = `${getWebAppUrl()}?uid=${id}`;
        bot.sendMessage(chatId,
            `⚽ *MadridBet Salla Kazan'a Hoş Geldin, ${first_name}!*\n\n` +
            `🎁 Haftada 1 kez ücretsiz promo kod kazanabilirsin.\n` +
            `Aşağıdaki butona bas ve kutunu aç! ✨`,
            {
                parse_mode: 'Markdown',
                reply_markup: {
                    keyboard: [[
                        { text: '🎁 Hediye Kutusunu Aç!', web_app: { url: webAppUrl } }
                    ]],
                    resize_keyboard: true,
                    persistent: true
                }
            }
        );
    } catch (err) {
        logger.error('Start hatası: ' + err.message);
        bot.sendMessage(chatId, '❌ Bir hata oluştu. Lütfen tekrar deneyin.');
    }
});

// Kayıt adımlarını yakala
bot.on('message', async (msg) => {
    if (!msg.text || msg.text.startsWith('/')) return;
    const userId = msg.from.id;
    const chatId = msg.chat.id;
    const state = regState.get(userId);
    if (!state) return;

    const text = msg.text.trim();

    // ── Adım 1: Kullanıcı adı ──
    if (state.step === 'username') {
        if (text.length < 2 || text.length > 50) {
            bot.sendMessage(chatId, '❌ Geçersiz kullanıcı adı (2-50 karakter). Tekrar yaz:');
            return;
        }
        state.site_username = text;
        state.step = 'tc';
        bot.sendMessage(chatId,
            `✅ Kullanıcı adı kaydedildi.\n\n` +
            `*2/3 — TC Kimlik Numaranı gir:*\n` +
            `_(11 haneli TC kimlik no)_`,
            { parse_mode: 'Markdown' }
        );
        return;
    }

    // ── Adım 2: TC Kimlik No ──
    if (state.step === 'tc') {
        const tcClean = text.replace(/\s/g, '');
        if (!/^\d{11}$/.test(tcClean)) {
            bot.sendMessage(chatId, '❌ TC kimlik no 11 rakam olmalıdır. Tekrar gir:');
            return;
        }
        state.tc_no = tcClean;
        state.step = 'phone';
        bot.sendMessage(chatId,
            `✅ TC kaydedildi.\n\n` +
            `*3/3 — Telefon numaranı gir:*\n` +
            `_(Siteye kayıtlı numara, örn: 05xxxxxxxxx)_`,
            { parse_mode: 'Markdown' }
        );
        return;
    }

    // ── Adım 3: Telefon ──
    if (state.step === 'phone') {
        const phoneClean = text.replace(/[\s\-()]/g, '');
        if (!/^(\+90|0)?[5][0-9]{9}$/.test(phoneClean)) {
            bot.sendMessage(chatId, '❌ Geçersiz telefon numarası. Tekrar gir (örn: 05xxxxxxxxx):');
            return;
        }
        regState.delete(userId);

        try {
            await dbRunPromise(
                'UPDATE users SET site_username=?, tc_no=?, phone=? WHERE telegram_id=?',
                [state.site_username, state.tc_no, phoneClean, userId]
            );
            bot.sendMessage(chatId,
                `✅ *Kayıt Tamamlandı!*\n\n` +
                `👤 Kullanıcı: *${state.site_username}*\n\n` +
                `🎁 Haftada 1 ücretsiz MadridBet promo kod kazanabilirsin.\n` +
                `Aşağıdaki butona bas, hediye kutusunu aç! ✨`,
                {
                    parse_mode: 'Markdown',
                    reply_markup: {
                        inline_keyboard: [[
                            { text: '🎁 Hediye Kutusunu Aç!', web_app: { url: getWebAppUrl() } }
                        ]]
                    }
                }
            );
            logger.info(`Yeni kayıt: ${userId} → ${state.site_username} / ${state.tc_no}`);
        } catch (err) {
            logger.error('Kayıt hatası: ' + err.message);
            bot.sendMessage(chatId, '❌ Kaydedilemedi. Lütfen /start yazıp tekrar dene.');
        }
    }
});

// /puan veya "Puanım"
bot.onText(/\/(puan|bakiye)|💰 Puanım|🎟 Biletlerim/i, async (msg) => {
    const chatId = msg.chat.id;
    const userId = msg.from.id;

    try {
        const user = await db.getUser(userId);
        if (!user) {
            return bot.sendMessage(chatId, '❌ Hesap bulunamadı. /start yazın.');
        }

        bot.sendMessage(chatId,
            `📊 *Hesap Bilgileriniz*\n\n` +
            `👤 İsim: ${getUserName(msg.from)}\n` +
            `💰 Puan: *${user.points}* puan\n` +
            `🎟 Bilet: *${user.tickets}* bilet\n\n` +
            `💡 ${TICKET_PRICE} puan = 1 bilet\n` +
            `Bilet almak için: /bilet`,
            { parse_mode: 'Markdown' }
        );
    } catch (err) {
        logger.error('Puan hatası: ' + err.message);
        bot.sendMessage(chatId, '❌ Bir hata oluştu.');
    }
});

// /cekilis veya "Aktif Çekilişler"
bot.onText(/\/cekilis|🎯 Aktif Çekilişler/i, async (msg) => {
    const chatId = msg.chat.id;

    try {
        const draws = await db.getActiveDraws();
        if (!draws.length) {
            return bot.sendMessage(chatId, '😔 Şu anda aktif çekiliş yok.\nYakında yeni çekilişler eklenecek! 🎁');
        }

        let text = '🎯 *Aktif Çekilişler*\n\n';
        draws.forEach((draw, i) => {
            text += `*${i + 1}. ${draw.title}*\n`;
            text += `🏆 Ödül: ${draw.prize}\n`;
            if (draw.description) text += `📝 ${draw.description}\n`;
            text += `👥 Katılımcı: ${draw.entry_count}\n`;
            if (draw.ends_at) {
                text += `⏰ Bitiş: ${new Date(draw.ends_at).toLocaleString('tr-TR')}\n`;
            }
            text += `🆔 ID: \`${draw.id}\`\n\n`;
        });

        text += '✅ Katılmak için: /katil [ÇEKİLİŞ_ID]';

        bot.sendMessage(chatId, text, { parse_mode: 'Markdown' });
    } catch (err) {
        logger.error('Çekiliş hatası: ' + err.message);
        bot.sendMessage(chatId, '❌ Bir hata oluştu.');
    }
});

// /katil [draw_id]
bot.onText(/\/katil(?:\s+(\d+))?/, async (msg, match) => {
    const chatId = msg.chat.id;
    const userId = msg.from.id;
    const drawId = match[1];

    try {
        if (!drawId) {
            const draws = await db.getActiveDraws();
            if (!draws.length) return bot.sendMessage(chatId, '😔 Aktif çekiliş yok.');
            return bot.sendMessage(chatId,
                '🎯 Katılmak için:\n/katil [ÇEKİLİŞ_ID]\n\nÖrnek: /katil 1\n\nAktif çekilişler için: /cekilis'
            );
        }

        const user = await db.getUser(userId);
        if (!user) return bot.sendMessage(chatId, '❌ Önce /start yazın.');

        if (user.tickets < 1) {
            return bot.sendMessage(chatId,
                `❌ Yeterli biletiniz yok!\n\n🎟 Mevcut bilet: *${user.tickets}*\n\n💡 Bilet almak için: /bilet`,
                { parse_mode: 'Markdown' }
            );
        }

        const draws = await db.getActiveDraws();
        const draw = draws.find(d => d.id == drawId);
        if (!draw) return bot.sendMessage(chatId, '❌ Geçersiz çekiliş ID\'si.');

        // Bilet düş
        await db.addTickets(userId, -1, `Çekiliş #${drawId} katılım`);
        await db.enterDraw(drawId, userId, 1);

        bot.sendMessage(chatId,
            `✅ *${draw.title}* çekilişine başarıyla katıldınız!\n\n` +
            `🎟 Kalan bilet: *${user.tickets - 1}*\n` +
            `🏆 Ödül: ${draw.prize}\n\n` +
            `Şansınız bol olsun! 🍀`,
            { parse_mode: 'Markdown' }
        );
    } catch (err) {
        logger.error('Katılım hatası: ' + err.message);
        bot.sendMessage(chatId, '❌ Bir hata oluştu.');
    }
});

// /bilet - Puan → Bilet çevir
bot.onText(/\/bilet/, async (msg) => {
    const chatId = msg.chat.id;
    const userId = msg.from.id;

    try {
        const user = await db.getUser(userId);
        if (!user) return bot.sendMessage(chatId, '❌ Önce /start yazın.');

        const maxBilet = Math.floor(user.points / TICKET_PRICE);

        if (maxBilet < 1) {
            return bot.sendMessage(chatId,
                `❌ Yeterli puanınız yok!\n\n💰 Mevcut puan: *${user.points}*\n💡 1 bilet = ${TICKET_PRICE} puan`,
                { parse_mode: 'Markdown' }
            );
        }

        // 1 bilet al
        await db.addPoints(userId, -TICKET_PRICE, 'Bilet satın alındı');
        await db.addTickets(userId, 1, 'Puan ile satın alındı');

        bot.sendMessage(chatId,
            `✅ *1 bilet satın alındı!*\n\n` +
            `💰 Kalan puan: *${user.points - TICKET_PRICE}*\n` +
            `🎟 Toplam bilet: *${user.tickets + 1}*\n\n` +
            `Çekilişlere katılmak için: /cekilis`,
            { parse_mode: 'Markdown' }
        );
    } catch (err) {
        logger.error('Bilet hatası: ' + err.message);
        bot.sendMessage(chatId, '❌ Bir hata oluştu.');
    }
});

// /siralama
bot.onText(/\/siralama|🏆 Sıralama/i, async (msg) => {
    const chatId = msg.chat.id;

    try {
        const leaders = await db.getLeaderboard(10);
        if (!leaders.length) return bot.sendMessage(chatId, '📊 Henüz sıralama oluşmadı.');

        const medals = ['🥇', '🥈', '🥉'];
        let text = '🏆 *Puan Sıralaması (Top 10)*\n\n';

        leaders.forEach((u, i) => {
            const medal = medals[i] || `${i + 1}.`;
            const name = u.username ? `@${u.username}` : u.first_name;
            text += `${medal} ${name} — *${u.points} puan*\n`;
        });

        bot.sendMessage(chatId, text, { parse_mode: 'Markdown' });
    } catch (err) {
        logger.error('Sıralama hatası: ' + err.message);
        bot.sendMessage(chatId, '❌ Bir hata oluştu.');
    }
});

// /yardim
bot.onText(/\/yardim|ℹ️ Yardım/i, (msg) => {
    const chatId = msg.chat.id;
    bot.sendMessage(chatId,
        `ℹ️ *MadridBet Salla Kazan Bot - Yardım*\n\n` +
        `📋 *Komutlar:*\n` +
        `/start - Botu başlat\n` +
        `/puan - Puan ve bilet bilgisi\n` +
        `/cekilis - Aktif çekilişleri gör\n` +
        `/katil [ID] - Çekilişe katıl\n` +
        `/bilet - Puan ile bilet al\n` +
        `/siralama - En yüksek puanlar\n\n` +
        `💡 *Nasıl Puan Kazanılır?*\n` +
        `• Bota katılım: 50 puan\n` +
        `• Yakında daha fazla...\n\n` +
        `🎟 *Bilet Fiyatı:* ${TICKET_PRICE} puan = 1 bilet`,
        { parse_mode: 'Markdown' }
    );
});

// ─── Kod Üretme (Haftada 1, Rastgele Site) ───────────────────────────────────

const HAFTA_MS = 7 * 24 * 60 * 60 * 1000; // 7 gün

bot.onText(/\/kod|🎰 Kod Al/i, async (msg) => {
    const chatId = msg.chat.id;
    const userId = msg.from.id;
    const database = require('./database');

    try {
        const user = await db.getUser(userId);
        if (!user) return bot.sendMessage(chatId, '❌ Önce /start yazın.');

        // Haftalık limit kontrolü
        if (user.last_code_at) {
            const gecen = Date.now() - new Date(user.last_code_at).getTime();
            if (gecen < HAFTA_MS) {
                const kalanMs = HAFTA_MS - gecen;
                const kalanGun = Math.floor(kalanMs / (24 * 60 * 60 * 1000));
                const kalanSaat = Math.floor((kalanMs % (24 * 60 * 60 * 1000)) / (60 * 60 * 1000));
                return bot.sendMessage(chatId,
                    `⏰ *Haftada 1 kod alabilirsiniz!*\n\n` +
                    `Bir sonraki kodunuz için:\n` +
                    `📅 *${kalanGun} gün ${kalanSaat} saat* beklemeniz gerekiyor.`,
                    { parse_mode: 'Markdown' }
                );
            }
        }

        // Sadece MadridBet sitesi (site ID 2)
        bot.sendMessage(chatId, `⏳ MadridBet promo kod hazırlanıyor...`);

        // DB'de last_code_at güncelle
        await new Promise((res, rej) => {
            db.getDB().run(
                'UPDATE users SET last_code_at = CURRENT_TIMESTAMP WHERE telegram_id = ?',
                [userId],
                (err) => err ? rej(err) : res()
            );
        });

        const result = await codes.generateCode(2);

        bot.sendMessage(chatId,
            `🎉 *MadridBet Promo Kodunuz Hazır!*\n\n` +
            `⚽ Site: *${result.site}*\n` +
            `🎁 Kod: \`${result.code}\`\n\n` +
            `Bu kodu MadridBet sitesinde kullanabilirsiniz.\n` +
            `📅 Bir sonraki kodunuz 7 gün sonra!`,
            { parse_mode: 'Markdown' }
        );

    } catch (err) {
        logger.error('Kod üretme hatası: ' + err.message);
        // last_code_at'ı geri al (hata olduğunda)
        db.getDB().run(
            'UPDATE users SET last_code_at = NULL WHERE telegram_id = ? AND last_code_at > datetime("now", "-1 minute")',
            [userId]
        );
        bot.sendMessage(chatId,
            `❌ Kod üretilemedi: ${err.message}\n\n🔄 Tekrar deneyebilirsiniz.`
        );
    }
});

// ─── Admin Komutları ──────────────────────────────────────────────────────────

// /admin_yeni [başlık] | [ödül] | [açıklama]
bot.onText(/\/admin_yeni (.+)/, async (msg, match) => {
    const chatId = msg.chat.id;
    if (!isAdmin(msg.from.id)) return;

    const parts = match[1].split('|').map(s => s.trim());
    if (parts.length < 2) {
        return bot.sendMessage(chatId, '❌ Kullanım: /admin_yeni Başlık | Ödül | Açıklama');
    }

    const [title, prize, description = ''] = parts;
    try {
        const drawId = await db.createDraw(title, description, prize, null);
        bot.sendMessage(chatId, `✅ Çekiliş oluşturuldu!\n🆔 ID: ${drawId}\n🏆 Ödül: ${prize}`);
    } catch (err) {
        bot.sendMessage(chatId, '❌ Çekiliş oluşturulamadı: ' + err.message);
    }
});

// /admin_son [draw_id] - Çekilişi bitir ve kazananı seç
bot.onText(/\/admin_son (\d+)/, async (msg, match) => {
    const chatId = msg.chat.id;
    if (!isAdmin(msg.from.id)) return;

    const drawId = match[1];
    try {
        const winnerId = await db.pickDrawWinner(drawId);
        if (!winnerId) {
            return bot.sendMessage(chatId, '❌ Katılımcı bulunamadı.');
        }

        const winner = await db.getUser(winnerId);
        const winnerName = winner
            ? (winner.username ? `@${winner.username}` : winner.first_name)
            : String(winnerId);

        // Kazanana puan ver
        await db.addPoints(winnerId, 500, `Çekiliş #${drawId} galibiyeti`);

        bot.sendMessage(chatId,
            `🎉 *Çekiliş #${drawId} Tamamlandı!*\n\n` +
            `🏆 Kazanan: *${winnerName}*\n` +
            `🎁 +500 bonus puan verildi!`,
            { parse_mode: 'Markdown' }
        );

        // Kazanana DM gönder
        if (winner) {
            bot.sendMessage(winnerId,
                `🎉 *TEBRİKLER!*\n\nÇekiliş #${drawId} çekilişini KAZANDINIZ! 🏆\n+500 bonus puan hesabınıza eklendi!`,
                { parse_mode: 'Markdown' }
            );
        }
    } catch (err) {
        bot.sendMessage(chatId, '❌ Hata: ' + err.message);
    }
});

// /admin_puan [user_id] [miktar]
bot.onText(/\/admin_puan (\d+) (\d+)/, async (msg, match) => {
    const chatId = msg.chat.id;
    if (!isAdmin(msg.from.id)) return;

    const [, userId, amount] = match;
    try {
        await db.addPoints(Number(userId), Number(amount), 'Admin tarafından eklendi');
        bot.sendMessage(chatId, `✅ ${amount} puan kullanıcı ${userId}'ye eklendi.`);
    } catch (err) {
        bot.sendMessage(chatId, '❌ Hata: ' + err.message);
    }
});

// /admin_istat - İstatistikler
bot.onText(/\/admin_istat/, async (msg) => {
    const chatId = msg.chat.id;
    if (!isAdmin(msg.from.id)) return;

    try {
        const userCount = await db.getUserCount();
        const draws = await db.getActiveDraws();
        bot.sendMessage(chatId,
            `📊 *Bot İstatistikleri*\n\n` +
            `👥 Toplam kullanıcı: *${userCount}*\n` +
            `🎯 Aktif çekiliş: *${draws.length}*`,
            { parse_mode: 'Markdown' }
        );
    } catch (err) {
        bot.sendMessage(chatId, '❌ Hata: ' + err.message);
    }
});

// Bilinmeyen mesajları yakala
bot.on('message', (msg) => {
    if (msg.text && !msg.text.startsWith('/') &&
        !['💰 Puanım', '🎟 Biletlerim', '🎯 Aktif Çekilişler', '🏆 Sıralama', 'ℹ️ Yardım'].includes(msg.text)) {
        // Sessizce görmezden gel
    }
});

// Hata yönetimi
bot.on('polling_error', (err) => {
    if (err.code !== 'EFATAL') {
        logger.error('Polling hatası: ' + err.message);
    }
});

logger.info('⚽ MadridBet Salla Kazan Telegram bot modülü yüklendi.');

module.exports = bot;