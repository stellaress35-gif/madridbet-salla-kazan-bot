'use strict';

// ─── Yardımcılar ──────────────────────────────────────────────────────────────
function showToast(msg, isError = false) {
    const t = document.getElementById('toast');
    t.textContent = msg;
    t.className = 'show' + (isError ? ' error' : '');
    clearTimeout(showToast._t);
    showToast._t = setTimeout(() => t.className = '', 2800);
}

function apiFetch(url, opts = {}) {
    return fetch(url, { credentials: 'include', ...opts });
}

function handleUnauth(res) {
    if (res.status === 401) { window.location.href = '/login'; return true; }
    return false;
}

function logout() {
    apiFetch('/api/logout', { method: 'POST' }).finally(() => window.location.href = '/login');
}

// ─── Onay Modalı ─────────────────────────────────────────────────────────────
let _confirmResolve = null;

function showConfirm(title, msg, icon = '⚠️') {
    document.getElementById('confirm-title').textContent = title;
    document.getElementById('confirm-msg').textContent = msg;
    document.getElementById('confirm-icon').textContent = icon;
    const modal = document.getElementById('confirm-modal');
    modal.style.display = 'flex';
    return new Promise(resolve => { _confirmResolve = resolve; });
}

function closeConfirm(result) {
    document.getElementById('confirm-modal').style.display = 'none';
    if (_confirmResolve) { _confirmResolve(result); _confirmResolve = null; }
}

// ─── Sayfa Geçişi ────────────────────────────────────────────────────────────
function showPage(name) {
    document.querySelectorAll('.page').forEach(p => p.classList.remove('active'));
    document.querySelectorAll('.nav-item').forEach(n => n.classList.remove('active'));
    document.getElementById('page-' + name).classList.add('active');
    document.querySelectorAll('.nav-item').forEach(n => {
        if (n.getAttribute('onclick')?.includes(name)) n.classList.add('active');
    });
    if (name === 'members') fetchUsers();
    if (name === 'rewards') fetchRewards();
}

// ─── Genel İstatistikler ─────────────────────────────────────────────────────
async function fetchStats() {
    try {
        const res = await apiFetch('/api/stats');
        if (handleUnauth(res)) return;
        const { data } = await res.json();
        document.getElementById('stat-users').textContent = data.totalUsers ?? '—';
        document.getElementById('stat-draws').textContent = data.activeDraws ?? '—';
        document.getElementById('stat-codes').textContent = '—';
        document.getElementById('stat-week').textContent = '—';
    } catch { }
}

async function fetchLeaderboard() {
    try {
        const res = await apiFetch('/api/leaderboard');
        if (handleUnauth(res)) return;
        const { data } = await res.json();
        const el = document.getElementById('leaderboard');
        if (!data?.length) { el.innerHTML = '<div class="empty">Henüz veri yok.</div>'; return; }
        el.innerHTML = data.slice(0, 10).map((u, i) => `
            <div class="user-row">
                <div>
                    <div class="user-name">${i + 1}. ${u.first_name || 'Kullanıcı'} ${u.username ? `<span style="color:var(--muted)">@${u.username}</span>` : ''}</div>
                </div>
                <span style="font-weight:700;color:var(--gold)">${u.points} puan</span>
            </div>`).join('');
    } catch { }
}

async function fetchDraws() {
    try {
        const res = await apiFetch('/api/draws');
        if (handleUnauth(res)) return;
        const { data } = await res.json();
        const el = document.getElementById('draws-list');
        if (!data?.length) { el.innerHTML = '<div class="empty">Aktif çekiliş yok.</div>'; return; }
        el.innerHTML = data.map(d => `
            <div class="user-row">
                <div>
                    <div class="user-name">${d.title}</div>
                    <div class="user-meta">Ödül: ${d.prize}</div>
                </div>
                <span class="badge badge-green">Aktif</span>
            </div>`).join('');
    } catch { }
}

// ─── Üyeler ──────────────────────────────────────────────────────────────────
let allUsers = [];

async function fetchUsers() {
    try {
        const res = await apiFetch('/api/admin/users');
        if (handleUnauth(res)) return;
        const { data } = await res.json();
        allUsers = data || [];
        renderUsers(allUsers);
    } catch {
        document.getElementById('users-list').innerHTML = '<div class="empty">Yüklenemedi.</div>';
    }
}

function filterUsers() {
    const q = (document.getElementById('user-search')?.value || '').toLowerCase();
    renderUsers(q ? allUsers.filter(u =>
        (u.site_username || '').toLowerCase().includes(q) ||
        (u.username || '').toLowerCase().includes(q) ||
        (u.tc_no || '').includes(q) ||
        (u.first_name || '').toLowerCase().includes(q)
    ) : allUsers);
}

function renderUsers(data) {
    const el = document.getElementById('users-list');
    if (!data.length) { el.innerHTML = '<div class="empty">Kullanıcı bulunamadı.</div>'; return; }
    const HAFTA = 7 * 24 * 60 * 60 * 1000;
    el.innerHTML = data.map(u => {
        const siteUser = u.site_username || '—';
        const tgName = u.username ? `@${u.username}` : `#${u.telegram_id}`;
        let badge, canReset;
        if (!u.last_code_at) {
            badge = '<span class="badge badge-green">✅ Hakkı var</span>';
            canReset = false;
        } else {
            const gecen = Date.now() - new Date(u.last_code_at).getTime();
            if (gecen >= HAFTA) {
                badge = '<span class="badge badge-green">✅ Hakkı var</span>';
                canReset = false;
            } else {
                const g = Math.floor((HAFTA - gecen) / 86400000);
                const h = Math.floor(((HAFTA - gecen) % 86400000) / 3600000);
                badge = `<span class="badge badge-amber">⏳ ${g}g ${h}s</span>`;
                canReset = true;
            }
        }
        return `
        <div class="user-row">
          <div style="flex:1">
            <div class="user-name">${siteUser} <span style="color:var(--muted);font-weight:400;font-size:.8rem">${tgName}</span></div>
            <div class="user-meta">TC: ${u.tc_no || '—'} &nbsp;|&nbsp; Tel: ${u.phone || '—'}</div>
            <div style="margin-top:5px">${badge}</div>
          </div>
          <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;justify-content:flex-end">
            <button class="btn-reset" onclick='openEditModal(${JSON.stringify(u)})'>✏️ Düzenle</button>
            ${canReset ? `<button class="btn-reset" onclick="resetUser(${u.telegram_id}, this)">🔄 Sıfırla</button>` : ''}
          </div>
        </div>`;
    }).join('');
}

// ─── Kullanıcı Düzenleme Modalı ───────────────────────────────────────────────
function openEditModal(u) {
    document.getElementById('edit-id').value = u.telegram_id;
    document.getElementById('edit-username').value = u.site_username || '';
    document.getElementById('edit-tc').value = u.tc_no || '';
    document.getElementById('edit-phone').value = u.phone || '';
    document.getElementById('edit-points').value = u.points ?? '';
    document.getElementById('edit-tickets').value = u.tickets ?? '';
    document.getElementById('edit-error').textContent = '';
    document.getElementById('edit-save-btn').disabled = false;
    document.getElementById('edit-save-btn').textContent = '💾 Değişiklikleri Kaydet';
    document.getElementById('edit-modal').style.display = 'flex';
}

function closeEditModal() {
    document.getElementById('edit-modal').style.display = 'none';
}

async function saveUser() {
    const id = document.getElementById('edit-id').value;
    const site_username = document.getElementById('edit-username').value.trim();
    const tc_no = document.getElementById('edit-tc').value.trim();
    const phone = document.getElementById('edit-phone').value.trim();
    const points = document.getElementById('edit-points').value;
    const tickets = document.getElementById('edit-tickets').value;
    const errEl = document.getElementById('edit-error');
    const btn = document.getElementById('edit-save-btn');

    errEl.textContent = '';

    // Validasyon
    if (tc_no && !/^\d{11}$/.test(tc_no)) {
        errEl.textContent = '❌ TC kimlik no 11 rakam olmalıdır.'; return;
    }

    btn.disabled = true;
    btn.textContent = '⏳ Kaydediliyor...';

    try {
        const res = await apiFetch(`/api/admin/users/${id}`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                site_username: site_username || null,
                tc_no: tc_no || null,
                phone: phone || null,
                points: points !== '' ? Number(points) : null,
                tickets: tickets !== '' ? Number(tickets) : null
            })
        });
        if (handleUnauth(res)) return;
        const json = await res.json();
        if (json.success) {
            closeEditModal();
            showToast('✅ Kullanıcı bilgileri güncellendi.');
            fetchUsers();
        } else {
            errEl.textContent = '❌ ' + json.error;
            btn.disabled = false;
            btn.textContent = '💾 Değişiklikleri Kaydet';
        }
    } catch {
        errEl.textContent = '❌ Sunucuya bağlanılamadı.';
        btn.disabled = false;
        btn.textContent = '💾 Değişiklikleri Kaydet';
    }
}

// ─── Reset Fonksiyonları ──────────────────────────────────────────────────────
async function resetUser(userId, btn) {
    const ok = await showConfirm(
        'Süreyi Sıfırla',
        'Bu kullanıcının haftalık kod hakkını sıfırlamak istediğinize emin misiniz? Kullanıcı hemen yeni kod alabilecek.',
        '🔄'
    );
    if (!ok) return;

    btn.textContent = '...'; btn.disabled = true;
    try {
        const res = await apiFetch(`/api/admin/users/${userId}/reset-code`, { method: 'POST' });
        if (handleUnauth(res)) return;
        const json = await res.json();
        if (json.success) { showToast('✅ Kullanıcı sıfırlandı.'); fetchUsers(); }
        else showToast('❌ ' + json.error, true);
    } catch { showToast('❌ Hata', true); btn.textContent = '🔄 Sıfırla'; btn.disabled = false; }
}

async function resetAll() {
    const ok = await showConfirm(
        'Tümünü Sıfırla',
        'TÜM kullanıcıların haftalık kod hakkını sıfırlamak üzeresiniz. Bu işlem geri alınamaz. Devam etmek istiyor musunuz?',
        '⚠️'
    );
    if (!ok) return;
    try {
        const res = await apiFetch('/api/admin/reset-all-codes', { method: 'POST' });
        if (handleUnauth(res)) return;
        const json = await res.json();
        if (json.success) { showToast(`✅ ${json.data.reset} kullanıcı sıfırlandı.`); fetchUsers(); }
        else showToast('❌ ' + json.error, true);
    } catch { showToast('❌ Hata', true); }
}

// ─── Ödüller ─────────────────────────────────────────────────────────────────
let allRewards = [];

async function fetchRewards() {
    try {
        const res = await apiFetch('/api/admin/rewards');
        if (handleUnauth(res)) return;
        const { data } = await res.json();
        allRewards = data || [];
        renderRewards(allRewards);
    } catch {
        document.getElementById('rewards-list').innerHTML = '<div class="empty">Yüklenemedi.</div>';
    }
}

function filterRewards() {
    const q = (document.getElementById('reward-search')?.value || '').toLowerCase();
    renderRewards(q ? allRewards.filter(r =>
        (r.code || '').toLowerCase().includes(q) ||
        (r.site_username || '').toLowerCase().includes(q) ||
        (r.site_name || '').toLowerCase().includes(q)
    ) : allRewards);
}

function renderRewards(data) {
    const el = document.getElementById('rewards-list');
    if (!data.length) { el.innerHTML = '<div class="empty">Henüz dağıtılan ödül yok.</div>'; return; }
    el.innerHTML = data.map(r => {
        const uName = r.site_username || (r.username ? `@${r.username}` : r.telegram_id ? `#${r.telegram_id}` : '—');
        const date = r.used_at ? new Date(r.used_at).toLocaleString('tr-TR', { day: '2-digit', month: '2-digit', year: '2-digit', hour: '2-digit', minute: '2-digit' }) : '—';
        return `
        <div class="reward-row">
          <span class="reward-code">${r.code || '—'}</span>
          <span class="reward-site">${r.site_name || '—'}</span>
          <span class="reward-user">${uName}</span>
          <span class="reward-date">${date}</span>
        </div>`;
    }).join('');
}

// ─── İlk Yükleme ─────────────────────────────────────────────────────────────
fetchStats();
fetchLeaderboard();
fetchDraws();
setInterval(() => { fetchStats(); fetchLeaderboard(); fetchDraws(); }, 30000);
