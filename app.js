const DAILY_TOKEN_KEY = 'pinplay_daily_token';
const BACK_NAV_FLAG_KEY = 'pinplay_is_back_nav';
const POST_LOGIN_REDIRECT_KEY = 'pinplay_post_login_redirect';
const NAV_STACK_KEY = 'pinplay_nav_stack';
const PENDING_ACTION_KEY = 'pinplay_pending_action';
const JUST_CHECKED_IN_KEY = 'pinplay_just_checked_in';
const CACHE_KEY_STATE = 'pinplay_state_cache_v19';
const ACTIVE_PART_CTX_KEY = 'pinplay_active_part_context';
const CACHE_TTL_MS = 15 * 1000;
const LIVE_SYNC_INTERVAL_MS = 15 * 1000;
const ROOT_ACCOUNT_EMAIL = 'technik@pinandplay.de';

const ROOM_NAMES = {
    0: 'Nicht zugewiesen',
    1: 'Gameroom 1',
    2: 'Gameroom 2',
    3: 'Werkstatt'
};

(function ensureFavicon() {
    if (!document.querySelector('link[rel="icon"]')) {
        const link = document.createElement('link');
        link.rel = 'icon';
        link.type = 'image/png';
        link.href = '/favicon.png';
        document.head.appendChild(link);
    }
    if (!document.querySelector('link[rel="apple-touch-icon"]')) {
        const apple = document.createElement('link');
        apple.rel = 'apple-touch-icon';
        apple.href = '/apple-touch-icon.png';
        document.head.appendChild(apple);
    }
})();

(function extractDailyToken() {
    const pathMatch = window.location.pathname.match(/^\/(?:l|c|checkin)\/([^/]+)\/?$/i);
    if (pathMatch && pathMatch[1]) {
        localStorage.setItem(DAILY_TOKEN_KEY, decodeURIComponent(pathMatch[1]).trim().toUpperCase());
        sessionStorage.setItem(JUST_CHECKED_IN_KEY, '1');
        window.history.replaceState({}, '', '/');
        return;
    }
    const params = new URLSearchParams(window.location.search);
    const legacyToken = params.get('token');
    if (legacyToken && legacyToken.trim()) {
        localStorage.setItem(DAILY_TOKEN_KEY, legacyToken.trim().toUpperCase());
        sessionStorage.setItem(JUST_CHECKED_IN_KEY, '1');
        window.history.replaceState({}, '', window.location.pathname);
    }
})();

const wasBackNavigation = (function detectBackNav() {
    const nav = performance.getEntriesByType && performance.getEntriesByType('navigation');
    const browserBack = !!(nav && nav.length > 0 && nav[0].type === 'back_forward');
    const customBack = sessionStorage.getItem(BACK_NAV_FLAG_KEY) === 'true';
    return browserBack || customBack;
})();

document.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    const t = e.target;
    if (!t || t.tagName !== 'INPUT') return;
    const id = String(t.id || '').toLowerCase();
    const isSearchField = t.type === 'search' || id.includes('search') || !!t.closest('.search-input-wrap');
    if (isSearchField) {
        e.preventDefault();
        t.blur();
    }
});

// Supabase Client
const supabaseUrl = 'https://gwvxctkowtiyfrhoozhj.supabase.co';
const supabaseKey = 'sb_publishable__H6Yjq1-Tift6S7NHxSGcw_ihus2Zbw';
const currentDailyToken = (localStorage.getItem(DAILY_TOKEN_KEY) || '').trim();
const supabaseOptions = currentDailyToken
? { global: { headers: { 'x-pinplay-token': currentDailyToken } } }
: {};
const db = window.supabase.createClient(supabaseUrl, supabaseKey, supabaseOptions);

// Globale Datenspeicher
let pinballs = [];
let designersDB = [];
let reportsDB = [];
let userTodosDB = [];
let shellySlotsDB = [];
let flipperPartsDB = [];
let highscoresDB = [];
let feedbackDB = [];
let playerTagsDB = [];
let partsOrdersDB = [];
let partsBatchesDB = [];
let partsCatalogDB = [];
let partsVariantsDB = [];
let partsShopsDB = [];
let partsTagsDB = [];
let accountsDB = [];
let rolesDB = [];
let publicTournamentsDB = [];
let currentUserAccount = null;
let isLoggedIn = false;
let hasValidDailyToken = false;
let isPinPlayClosed = false;
let currentPageUpdateCallback = null;
let liveSyncTimer = null;
let lastAutoPublishCheck = 0;
let isRestoringScroll = true;
const privateMediaBlobCache = new Map();

// --- HILFSFUNKTIONEN FÜR FORMATIERUNG, VERSION-1-QR & STANDORTE ---

function escHtml(s) {
    return String(s || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function escJsArg(s) {
    return String(s || '').replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

function getPathSegments() {
    return window.location.pathname
    .replace(/\.html$/i, '')
    .split('/')
    .filter(Boolean);
}

function getFlipperUrl(id, techView = false) {
    return techView ? `/F/${id}/technik` : `/F/${id}`;
}

function getCompactCheckinUrl(token) {
    const clean = String(token || '').trim().toUpperCase();
    return `${window.location.host.toUpperCase()}/L/${clean}`;
}

function getPartQrUrl(id) {
    return `${window.location.host.toUpperCase()}/T/${id}`;
}

function getBagCode(pnpCode, shopCode) {
    const num = String(pnpCode || '').replace(/[^0-9]/g, '').padStart(5, '0');
    const shop = String(shopCode || 'XX').trim().toUpperCase().slice(0, 2);
    return `${num}${shop}`;
}

function getBagQrUrl(pnpCode, shopCode) {
    // 25 Zeichen (I.PINANDPLAY.DE/T/00042PU) -> kleinste QR-Version 1 (21x21)
    return `${window.location.host.toUpperCase()}/T/${getBagCode(pnpCode, shopCode)}`;
}

function getQualityBadgeHtml(q) {
    const n = Number(q || 0);
    if (n > 0) return '<span class="qual-badge qual-plus" title="Qualität: Gut (+)">+</span>';
    if (n < 0) return '<span class="qual-badge qual-minus" title="Qualität: Schlecht (−)">−</span>';
    return '<span class="qual-badge qual-neutral" title="Qualität: Neutral">Neutral</span>';
}

function getPartTotalStock(partId) {
    const vars = partsVariantsDB.filter((v) => v.partId === Number(partId));
    if (vars.length > 0) return vars.reduce((acc, v) => acc + Number(v.stockQty || 0), 0);
    const cat = partsCatalogDB.find((c) => c.id === Number(partId));
    return cat ? Number(cat.stockQty || 0) : 0;
}

function getMaterialBadgeHtml(material) {
    const clean = String(material || '').trim();
    if (!clean) return '';
    const low = clean.toLowerCase();
    let cls = 'material-pill';
    if (low.includes('silikon') || low.includes('silicone')) cls += ' mat-silikon';
    else if (low.includes('super-band') || low.includes('superband')) cls += ' mat-superbands';
    else if (low.includes('gummi') || low.includes('rubber')) cls += ' mat-gummi';
    else if (low.includes('polyurethan') || low === 'pu') cls += ' mat-pu';
    return `<span class="${cls}">${escHtml(clean)}</span>`;
}

function getCompatibleParts(partId) {
    const src = partsCatalogDB.find((c) => c.id === Number(partId));
    const grp = String(src?.compatGroup || '').trim().toLowerCase();
    if (!grp) return [];
    return partsCatalogDB
        .filter((c) => c.id !== Number(partId) && String(c.compatGroup || '').trim().toLowerCase() === grp)
        .sort((a, b) => (getPartTotalStock(b.id) - getPartTotalStock(a.id)) || a.pnpCode.localeCompare(b.pnpCode));
}

function setActivePartContext(ctx) {
    if (!ctx || (!ctx.flipperId && !ctx.reportId)) {
        clearActivePartContext();
        return;
    }
    try {
        localStorage.setItem(ACTIVE_PART_CTX_KEY, JSON.stringify({
            flipperId: ctx.flipperId ? Number(ctx.flipperId) : null,
            reportId: ctx.reportId ? Number(ctx.reportId) : null,
            ts: Date.now()
        }));
    } catch (e) {}
}

function getActivePartContext(maxAgeMs = 45 * 60 * 1000) {
    try {
        const raw = localStorage.getItem(ACTIVE_PART_CTX_KEY);
        if (!raw) return null;
        const parsed = JSON.parse(raw);
        if (!parsed || (Date.now() - (parsed.ts || 0)) > maxAgeMs) {
            localStorage.removeItem(ACTIVE_PART_CTX_KEY);
            return null;
        }
        return parsed;
    } catch (e) {
        return null;
    }
}

function clearActivePartContext() {
    try { localStorage.removeItem(ACTIVE_PART_CTX_KEY); } catch (e) {}
}

function getFlipperQrUrl(id) {
    return `${window.location.host.toUpperCase()}/F/${id}`;
}

function renderCompactQr(containerEl, rawText, sizePx = 160) {
    if (!containerEl) return;
    const text = String(rawText || '').trim();
    containerEl.innerHTML = '';
    if (!text) return;

    if (typeof window.qrcode === 'function') {
        const upper = text.toUpperCase();
        const isAlnum = /^[0-9A-Z $%*+\-./:]+$/.test(upper);
        const qr = window.qrcode(0, 'L');
        qr.addData(isAlnum ? upper : text, isAlnum ? 'Alphanumeric' : 'Byte');
        qr.make();

        const count = qr.getModuleCount();
        let pathData = '';
        for (let r = 0; r < count; r++) {
            for (let c = 0; c < count; c++) {
                if (qr.isDark(r, c)) pathData += `M${c},${r}h1v1h-1z`;
            }
        }
        containerEl.innerHTML = `
        <svg xmlns="http://www.w3.org/2000/svg" width="${sizePx}" height="${sizePx}" viewBox="0 0 ${count} ${count}" shape-rendering="crispEdges" style="display:block;">
        <rect width="${count}" height="${count}" fill="#ffffff"/>
        <path d="${pathData}" fill="#000000"/>
        </svg>`;
        return;
    }

    if (typeof window.QRCode === 'function') {
        new window.QRCode(containerEl, {
            text, width: sizePx, height: sizePx, correctLevel: window.QRCode.CorrectLevel.L
        });
    }
}

function normalizeMakerName(raw) {
    const m = String(raw || '').trim();
    if (!m) return '-';
    if (/^stern\b/i.test(m)) return 'Stern';
    return m;
}

function getPinSortName(name) {
    return String(name || '').trim().replace(/^the\s+/i, '');
}

function getRoomLabel(room) {
    return ROOM_NAMES[Number(room || 0)] || 'Nicht zugewiesen';
}

function getLocationLabel(pin, compact = false) {
    if (!pin) return '';
    const r = Number(pin.room || 0);
    if (r === 0) return compact ? '-' : 'Nicht zugewiesen';
    const name = getRoomLabel(r);
    if (pin.slot) return compact ? `R${r} • ${pin.slot}` : `${name} • Platz ${pin.slot}`;
    return compact ? `R${r}` : name;
}

function getEffortLabel(val) {
    const n = Number(val || 0);
    if (!n || n < 1 || n > 5) return '';
    return `⏱ ${n}/5`;
}

function getFlipperImageUrl(rawValue) {
    const trimmed = String(rawValue || '').trim();
    if (!trimmed) return null;
    if (/^https?:\/\//i.test(trimmed) || trimmed.startsWith('/')) return trimmed;
        const clean = trimmed.replace(/^flipper\//i, '');
    return '/media/flipper/' + encodeURIComponent(clean);
}

function getManualUrl(rawValue) {
    const trimmed = String(rawValue || '').trim();
    if (!trimmed) return null;
    if (/^https?:\/\//i.test(trimmed) || trimmed.startsWith('/')) return trimmed;
        const clean = trimmed.replace(/^manuals\//i, '');
    return '/media/manuals/' + encodeURIComponent(clean);
}

// --- VERLAUFS-STACK FÜR ZUVERLÄSSIGE ZURÜCK-NAVIGATION ---

function normalizeNavPath(url) {
    const clean = String(url || '/').trim();
    if (!clean) return '/';
    return clean.length > 1 ? clean.replace(/\/+$/, '') : clean;
}

function getNavStack() {
    try {
        const raw = sessionStorage.getItem(NAV_STACK_KEY);
        const arr = raw ? JSON.parse(raw) : [];
        return Array.isArray(arr) ? arr : [];
    } catch (e) {
        return [];
    }
}

function saveNavStack(stack) {
    try {
        sessionStorage.setItem(NAV_STACK_KEY, JSON.stringify(stack.slice(-25)));
    } catch (e) {}
}

function clearNavStack() {
    try { sessionStorage.removeItem(NAV_STACK_KEY); } catch (e) {}
}

function setNavOrigin(url) {
    const target = normalizeNavPath(url || window.location.pathname);
    const stack = getNavStack();
    if (stack[stack.length - 1] !== target) {
        stack.push(target);
        saveNavStack(stack);
    }
}

function getNavOrigin(fallback = '/') {
    const cur = normalizeNavPath(window.location.pathname);
    const stack = getNavStack();
    for (let i = stack.length - 1; i >= 0; i--) {
        if (stack[i] && stack[i] !== cur) return stack[i];
    }
    return fallback;
}

function popNavOrigin(fallback = '/') {
    const cur = normalizeNavPath(window.location.pathname);
    const stack = getNavStack();
    while (stack.length > 0 && stack[stack.length - 1] === cur) {
        stack.pop();
    }
    const prev = stack.length > 0 ? stack.pop() : fallback;
    saveNavStack(stack);
    return (prev && prev !== cur) ? prev : fallback;
}

function goBackSmart(fallback = '/') {
    navigateBackTo(popNavOrigin(fallback));
}

function formatScore(num) {
    return Number(num || 0).toLocaleString('de-DE');
}

function formatEuro(val) {
    if (val === null || val === undefined || val === '' || isNaN(Number(val))) return '';
    return Number(val).toLocaleString('de-DE', { style: 'currency', currency: 'EUR' });
}

function formatDateTime(isoStr) {
    if (!isoStr) return '-';
    const d = new Date(isoStr);
    if (isNaN(d.getTime())) return '-';
    return d.toLocaleDateString('de-DE') + ' um ' + d.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' }) + ' Uhr';
}

function normalizeReportStatus(raw) {
    const l = String(raw || '').trim().toLowerCase();
    return (l === 'behoben' || l === 'erledigt' || l === 'geschlossen') ? 'behoben' : 'offen';
}

function getStatusColorClass(status) {
    if (status.includes('Defekt')) return 'status-rot';
    if (status === 'Aktiv' || status.includes('Spielbereit')) return 'status-grün';
    return 'status-orange';
}

function stylePowerButton(btn, state) {
    if (!btn) return;
    btn.disabled = false;
    btn.classList.remove('btn-busy');
    btn.style.display = 'inline-block';
    btn.innerText = state;
    btn.style.backgroundColor = state === 'ON' ? '#16261b' : '#3b1818';
    btn.style.color = state === 'ON' ? '#3fb950' : '#ff7b72';
    btn.style.borderColor = state === 'ON' ? '#2ea043' : '#cf3432';
}

function matchesPinballSearch(pin, rawQuery) {
    const q = String(rawQuery || '').trim().toLowerCase();
    if (!q) return true;
    const hay = [pin.name, pin.short, pin.year, pin.maker, pin.designer, pin.prod, String(pin.id)].join(' ').toLowerCase();
    return q.split(/\s+/).every((token) => hay.includes(token));
}

function getVisiblePinballHighscores(pinballId) {
    const raw = highscoresDB
    .filter((h) => h.pinballId === pinballId)
    .sort((a, b) => (b.score - a.score) || (new Date(a.date) - new Date(b.date)));

    const kept = [];
    for (const entry of raw) {
        const alreadyHasHigher = kept.some((k) => isSamePlayerIdentity(k.initials, entry.initials, pinballId));
        if (!alreadyHasHigher) kept.push(entry);
    }
    return kept;
}

// --- RECHTESYSTEM ---

function isRootAccount(acc = currentUserAccount) {
    return !!(acc && String(acc.email || '').trim().toLowerCase() === ROOT_ACCOUNT_EMAIL);
}

function hasPerm(permKey) {
    if (!isLoggedIn || !currentUserAccount) return false;
    if (isRootAccount(currentUserAccount) || currentUserAccount.perm_manage_accounts === true) return true;

    switch (permKey) {
        case 'admin':
        case 'manage_accounts':
            return false;
        case 'no_qr':
            return currentUserAccount.perm_no_qr === true;
        case 'power_off':
            return currentUserAccount.perm_power_off === true;
        case 'auto_verify_reports':
            return currentUserAccount.perm_auto_verify_reports === true;
        case 'view_reports':
            return currentUserAccount.perm_view_reports === true || currentUserAccount.perm_manage_reports === true;
        case 'manage_reports':
            return currentUserAccount.perm_manage_reports === true;
        case 'auto_verify_highscores':
            return currentUserAccount.perm_auto_verify_highscores === true;
        case 'verify_highscores':
            return currentUserAccount.perm_verify_highscores === true;
        case 'request_parts':
            return currentUserAccount.perm_request_parts === true || currentUserAccount.perm_manage_parts === true;
        case 'manage_parts':
            return currentUserAccount.perm_manage_parts === true;
        case 'view_feedback':
            return currentUserAccount.perm_view_feedback === true;
        case 'manage_qr':
        case 'manage_players_qr':
            return currentUserAccount.perm_manage_players_qr === true;
        case 'manage_flippers':
            return currentUserAccount.perm_manage_flippers === true;
        case 'manage_tournaments':
            return currentUserAccount.perm_manage_tournaments === true;
        case 'view_expenses':
            return currentUserAccount.perm_request_parts === true
            || currentUserAccount.perm_manage_parts === true
            || currentUserAccount.perm_view_reports === true
            || currentUserAccount.perm_manage_reports === true;
        case 'view_logs':
            return !!(
                currentUserAccount.perm_power_off ||
                currentUserAccount.perm_view_reports ||
                currentUserAccount.perm_manage_reports ||
                currentUserAccount.perm_verify_highscores ||
                currentUserAccount.perm_request_parts ||
                currentUserAccount.perm_manage_parts ||
                currentUserAccount.perm_view_feedback ||
                currentUserAccount.perm_manage_flippers ||
                currentUserAccount.perm_manage_tournaments
            );
        default:
            return false;
    }
}

function hasAnyTechCenterAccess() {
    return hasPerm('power_off') || hasPerm('manage_flippers') || hasPerm('view_reports') || hasPerm('view_logs');
}

function hasPinballTechViewAccess() {
    return hasPerm('view_reports') || hasPerm('verify_highscores') || hasPerm('view_expenses') || hasPerm('manage_flippers');
}

function getDefaultTechUrl() {
    if (hasPerm('power_off') || hasPerm('manage_flippers') || hasPerm('view_reports')) return '/technik';
    return '/technik/logs';
}

// --- SERVICE-WORKER SYNC ---

function getAllowedPagesForCurrentUser() {
    const urls = ['/', '/highscores', '/login', '/timeline'];
    const hasPublicTourney = publicTournamentsDB.some((t) => (t.status === 'active' || t.status === 'published') && !t.is_test);
    if (hasPublicTourney || hasPerm('manage_tournaments')) urls.push('/turnier');

    if (isLoggedIn) {
        urls.push('/konto');
        if (hasPerm('power_off') || hasPerm('manage_flippers') || hasPerm('view_reports')) urls.push('/technik');
        if (hasPerm('view_reports')) urls.push('/technik/eingang', '/technik/defekte', '/technik/archiv');
        if (hasAnyTechCenterAccess()) urls.push('/technik/todo');
        if (hasPerm('view_feedback')) urls.push('/technik/feedback');
        if (hasPerm('view_logs')) urls.push('/technik/logs');
        if (hasPerm('request_parts') || hasPerm('manage_parts') || hasPerm('view_reports')) urls.push('/lager');
        if (hasPerm('manage_qr')) urls.push('/qr');
        if (hasPerm('manage_accounts')) urls.push('/accounts');
    }
    return urls;
}

function syncAllowedPagesWithSw() {
    if (!('serviceWorker' in navigator)) return;
    const urls = getAllowedPagesForCurrentUser();
    const send = (target) => { if (target) target.postMessage({ type: 'SYNC_ALLOWED_PAGES', urls }); };
    if (navigator.serviceWorker.controller) send(navigator.serviceWorker.controller);
    else navigator.serviceWorker.ready.then((reg) => send(reg.active)).catch(() => {});
}

// --- LOGIN / CHECK-IN WEITERLEITUNG ---

function setPendingAction(actionObj) { try { sessionStorage.setItem(PENDING_ACTION_KEY, JSON.stringify(actionObj)); } catch (e) {} }
function getPendingAction() { try { const r = sessionStorage.getItem(PENDING_ACTION_KEY); return r ? JSON.parse(r) : null; } catch (e) { return null; } }
function clearPendingAction() { try { sessionStorage.removeItem(PENDING_ACTION_KEY); } catch (e) {} }

function redirectToLogin(pendingAction = null) {
    const currentPath = window.location.pathname || '/';
    setPendingAction(pendingAction ? { backUrl: currentPath, ...pendingAction } : { type: 'navigate', returnUrl: currentPath, backUrl: currentPath });
    window.location.href = '/login';
}
function redirectToCheckin(pendingAction = null) { redirectToLogin(pendingAction); }
function redirectToLoginWithReturn() {
    redirectToLogin({ type: 'navigate', returnUrl: window.location.pathname, backUrl: '/', requireAccount: true, label: 'Anmeldung erforderlich' });
}

function ensureWritePermission(pendingAction = null) {
    if (hasPerm('no_qr') || hasValidDailyToken) return true;
    redirectToLogin(pendingAction || { type: 'navigate', returnUrl: window.location.pathname, backUrl: window.location.pathname, label: 'Bitte einchecken oder einloggen' });
    return false;
}

function showCheckinPopup(title, bodyText, isError = false) {
    let modal = document.getElementById('pinplay-checkin-popup');
    if (!modal) {
        modal = document.createElement('div');
        modal.id = 'pinplay-checkin-popup';
        modal.className = 'modal-overlay';
        modal.innerHTML = `
        <div class="modal-box" style="max-width: 440px; text-align: center;">
        <div class="detail-header" style="justify-content:center; border-bottom:1px solid var(--border); padding-bottom:10px; margin-bottom:14px;">
        <h3 id="cp-title" style="margin:0;"></h3>
        </div>
        <p id="cp-body" style="font-size:15px; line-height:1.55; color:var(--text); margin:0 0 18px 0;"></p>
        <button class="btn-green" style="width:100%; padding:12px;" onclick="document.getElementById('pinplay-checkin-popup').classList.add('hidden')">Alles klar</button>
        </div>`;
        document.body.appendChild(modal);
    }
    const titleEl = document.getElementById('cp-title');
    titleEl.innerText = title;
    titleEl.style.color = isError ? '#ff7b72' : '#7ee787';
    document.getElementById('cp-body').innerText = bodyText;
    modal.classList.remove('hidden');
}

async function handlePostCheckinFlow() {
    const justCheckedIn = sessionStorage.getItem(JUST_CHECKED_IN_KEY) === '1';
    if (justCheckedIn) sessionStorage.removeItem(JUST_CHECKED_IN_KEY);
    clearPendingAction();

    if (justCheckedIn && !hasValidDailyToken && !hasPerm('no_qr')) {
        showCheckinPopup('Check-In fehlgeschlagen', 'Der Tages-Code ist ungültig oder abgelaufen.', true);
    } else if (justCheckedIn && hasValidDailyToken) {
        showCheckinPopup('✓ Eingecheckt!', 'Dein Tages-Check-In ist aktiv.');
    }
}

// --- ZÄHLER (NEUIGKEITEN = NUR DEFEKTE, HIGHSCORES SEPARAT) & DUPLIKAT-ERKENNUNG ---

function isCreatedByMe(createdByUserId) {
    return !!(isLoggedIn && currentUserAccount && createdByUserId && createdByUserId === currentUserAccount.user_id);
}

function getUnseenNewsCount() {
    if (!isLoggedIn || !currentUserAccount || !hasPerm('view_reports')) return 0;
    return reportsDB.filter((r) => !isCreatedByMe(r.createdByUserId) && r.status === 'offen' && !r.verifiziert).length;
}

function getUnverifiedHighscoresCount() {
    if (!isLoggedIn || !currentUserAccount || !hasPerm('verify_highscores')) return 0;
    return highscoresDB.filter((h) => !h.verifiziert).length;
}

async function markFeedItemSeen() {}

function findSimilarOpenReports(pinballId, rawText, excludeReportId = null) {
    const stopwords = new Set([
        'der', 'die', 'das', 'ein', 'eine', 'einen', 'einem', 'einer', 'und', 'oder', 'aber',
        'nicht', 'kein', 'keine', 'mit', 'von', 'auf', 'aus', 'bei', 'ist', 'sind', 'war',
        'wird', 'geht', 'funktioniert', 'flipper', 'kugel', 'ball', 'etwas', 'sehr', 'immer', 'manchmal'
    ]);
    const tokenize = (s) => new Set(
        String(s || '').toLowerCase().replace(/[^a-z0-9äöüß\s]/g, ' ').split(/\s+/).filter((w) => w.length >= 3 && !stopwords.has(w))
    );
    const srcTokens = tokenize(rawText);
    const candidates = reportsDB.filter((r) => r.pinballId === pinballId && r.status === 'offen' && r.id !== excludeReportId);

    return candidates.map((r) => {
        const tgtTokens = tokenize(`${r.text} ${r.ursache || ''}`);
        let overlap = 0;
        srcTokens.forEach((w) => {
            if (tgtTokens.has(w)) overlap += 2;
            else {
                for (const tw of tgtTokens) {
                    if (w.length >= 4 && (tw.includes(w) || w.includes(tw))) { overlap += 1; break; }
                }
            }
        });
        return { report: r, score: overlap };
    }).sort((a, b) => {
        if (b.score !== a.score) return b.score - a.score;
        if (a.report.verifiziert !== b.report.verifiziert) return a.report.verifiziert ? -1 : 1;
        return (new Date(b.report.date) - new Date(a.report.date));
    });
}

// --- INDIVIDUELLE TO-DO-LISTE ---

function isReportInTodo(reportId) { return userTodosDB.some((t) => t.reportId === Number(reportId)); }

function getActiveTodoCount() {
    const openIds = new Set(reportsDB.filter((r) => r.status === 'offen').map((r) => r.id));
    return userTodosDB.filter((t) => !t.reportId || openIds.has(t.reportId)).length;
}

async function toggleReportTodo(reportId) {
    if (!isLoggedIn || !currentUserAccount) return false;
    const id = Number(reportId);
    const existing = userTodosDB.find((t) => t.reportId === id);

    if (existing) {
        const { error } = await db.from('user_todos').delete().eq('id', existing.id);
        if (error) { showActionToast('Fehler: ' + error.message, 'error'); return false; }
        userTodosDB = userTodosDB.filter((t) => t.id !== existing.id);
        saveStateToCache();
        showActionToast('Aus To-Do entfernt.', 'info');
        return true;
    }

    const nextOrder = userTodosDB.length > 0 ? Math.max(...userTodosDB.map((t) => t.sortOrder)) + 1 : 1;
    const { data, error } = await db.from('user_todos').insert([{
        user_id: currentUserAccount.user_id, report_id: id, sort_order: nextOrder
    }]).select().single();
    if (error) { showActionToast('Fehler: ' + error.message, 'error'); return false; }

    userTodosDB.push({
        id: Number(data.id), userId: data.user_id, reportId: id,
                     customTitle: '', customNotes: '', sortOrder: nextOrder, date: data.created_at
    });
    saveStateToCache();
    showActionToast('✓ Zur To-Do-Liste hinzugefügt.', 'success');
    return true;
}

// --- BUCHHALTUNG ---

function getOrderRawLineTotal(o) {
    if (o.finalLineTotal !== null && o.finalLineTotal !== undefined && !isNaN(o.finalLineTotal)) return Number(o.finalLineTotal);
    const v = o.variantId ? partsVariantsDB.find((x) => x.id === o.variantId) : null;
    const cat = o.partId ? partsCatalogDB.find((c) => c.id === o.partId) : null;
    const unit = (o.unitPrice !== null && o.unitPrice !== undefined)
        ? o.unitPrice
        : (v && v.price !== null && v.price !== undefined ? v.price : (cat ? cat.price : null));
    if (unit === null || unit === undefined || isNaN(unit)) return 0;
    return Math.round(Number(unit) * Number(o.quantity || 1) * 100) / 100;
}

function computePinballAccounting() {
    const relevantOrders = partsOrdersDB.filter((o) => o.status === 'bestellt' || o.status === 'geliefert');
    const installedOrders = partsOrdersDB.filter((o) => o.status === 'verbaut' || o.status === 'aus_lager');
    const batchMap = new Map();
    partsBatchesDB.forEach((b) => batchMap.set(b.id, b));

    const ordersByBatch = new Map();
    relevantOrders.forEach((o) => {
        if (o.batchId) {
            if (!ordersByBatch.has(o.batchId)) ordersByBatch.set(o.batchId, []);
            ordersByBatch.get(o.batchId).push(o);
        }
    });

    const perPin = new Map();
    const ensureBucket = (key) => {
        if (!perPin.has(key)) perPin.set(key, { total: 0, subtotal: 0, adjustment: 0, orders: [], installed: [] });
        return perPin.get(key);
    };

    let grandTotal = 0, loanerTotal = 0, ownTotal = 0, lagerTotal = 0;

    relevantOrders.forEach((o) => {
        const lineSub = getOrderRawLineTotal(o);
        let extra = 0;
        if (o.batchId && batchMap.has(o.batchId)) {
            const b = batchMap.get(o.batchId);
            const peers = ordersByBatch.get(o.batchId) || [o];
            const peersSub = peers.reduce((acc, x) => acc + getOrderRawLineTotal(x), 0);
            const targetBatchTotal = (b.finalBatchTotal !== null && b.finalBatchTotal !== undefined)
                ? Number(b.finalBatchTotal)
                : (peersSub + Number(b.shippingCost || 0) - Number(b.discountAmount || 0));
            const netAdj = targetBatchTotal - peersSub;
            extra = peersSub > 0 ? (netAdj * (lineSub / peersSub)) : (netAdj / peers.length);
        }
        const effectiveTotal = Math.round((lineSub + extra) * 100) / 100;
        const key = o.pinballId ? String(o.pinballId) : 'lager';
        const bucket = ensureBucket(key);
        bucket.subtotal = Math.round((bucket.subtotal + lineSub) * 100) / 100;
        bucket.adjustment = Math.round((bucket.adjustment + extra) * 100) / 100;
        bucket.total = Math.round((bucket.total + effectiveTotal) * 100) / 100;
        bucket.orders.push({ ...o, lineSub, extra, effectiveTotal, isUsage: false });

        grandTotal = Math.round((grandTotal + effectiveTotal) * 100) / 100;
        if (!o.pinballId) lagerTotal = Math.round((lagerTotal + effectiveTotal) * 100) / 100;
        else {
            const pin = pinballs.find((p) => p.id === o.pinballId);
            if (pin && pin.isLoaner) loanerTotal = Math.round((loanerTotal + effectiveTotal) * 100) / 100;
            else ownTotal = Math.round((ownTotal + effectiveTotal) * 100) / 100;
        }
    });

    installedOrders.forEach((o) => {
        const effectiveTotal = getOrderRawLineTotal(o);
        const key = o.pinballId ? String(o.pinballId) : 'lager';
        const bucket = ensureBucket(key);
        const entry = { ...o, lineSub: effectiveTotal, extra: 0, effectiveTotal, isUsage: true };
        bucket.installed.push(entry);

        if (o.pinballId) {
            bucket.subtotal = Math.round((bucket.subtotal + effectiveTotal) * 100) / 100;
            bucket.total = Math.round((bucket.total + effectiveTotal) * 100) / 100;
            bucket.orders.push(entry);

            const pin = pinballs.find((p) => p.id === o.pinballId);
            if (pin && pin.isLoaner) loanerTotal = Math.round((loanerTotal + effectiveTotal) * 100) / 100;
            else ownTotal = Math.round((ownTotal + effectiveTotal) * 100) / 100;

            const lagerBucket = ensureBucket('lager');
            lagerBucket.total = Math.round((lagerBucket.total - effectiveTotal) * 100) / 100;
            lagerTotal = Math.round((lagerTotal - effectiveTotal) * 100) / 100;
        }
    });

    return { perPin, grandTotal, ownTotal, loanerTotal, lagerTotal };
}

// --- ACCOUNT-INITIALEN (3 KATEGORIEN: 3-ZEICHEN, INSIDER CONNECTED, REST) ---

function resolveAccountTag(rawInput, pinballId = null) {
    const norm = String(rawInput || '').trim().toUpperCase();
    if (!norm) return null;
    const pinKey = pinballId !== null && pinballId !== undefined ? String(pinballId) : null;

    return playerTagsDB.find((t) => {
        if (t.shortTag && t.shortTag === norm) return true;
        if (t.icTag && t.icTag === norm) return true;
        if (t.otherTag && t.otherTag === norm) return true;
        if (pinKey && t.flipperTags && String(t.flipperTags[pinKey] || '').toUpperCase() === norm) return true;
        if (!pinKey && t.flipperTags && Object.values(t.flipperTags).some((v) => String(v).toUpperCase() === norm)) return true;
        return false;
    }) || null;
}

function getAccountInitialsForPinball(acc, pin) {
    if (!acc || !pin) return '';
    const maxLen = pin.hsMaxLength === 0 ? 3 : pin.hsMaxLength;
    const shortTag = String(acc.short_tag || acc.shortTag || '').trim().toUpperCase();
    const icTag = String(acc.ic_tag || acc.icTag || '').trim().toUpperCase();
    const otherTag = String(acc.other_tag || acc.otherTag || '').trim().toUpperCase();

    if (maxLen > 3) {
        if (pin.isInsiderConnected && icTag) return icTag.substring(0, maxLen);
        if (!pin.isInsiderConnected && otherTag) return otherTag.substring(0, maxLen);
    }
    return shortTag.substring(0, Math.min(3, maxLen));
}

function isSamePlayerIdentity(nameA, nameB, pinballId = null) {
    const a = String(nameA || '').trim().toUpperCase();
    const b = String(nameB || '').trim().toUpperCase();
    if (!a || !b) return false;
    if (a === b) return true;
    const accA = resolveAccountTag(a, pinballId);
    const accB = resolveAccountTag(b, pinballId);
    return !!(accA && accB && accA.userId === accB.userId);
}

function getFormattedPlayerDisplay(rawInitials) {
    return String(rawInitials || '').trim().toUpperCase();
}

function isInitialsReservedByOther(rawInitials, pinballId) {
    const acc = resolveAccountTag(rawInitials, pinballId);
    if (!acc) return null;
    if (isLoggedIn && currentUserAccount && acc.userId === currentUserAccount.user_id) return null;
    return acc;
}

// --- SCROLL-POSITION, BACK-TO-TOP & TOASTS ---

function getScrollKey() { return 'pinplay_scroll_' + (window.location.pathname || '/'); }
function saveCurrentScrollPos() { try { sessionStorage.setItem(getScrollKey(), String(window.scrollY || 0)); } catch (e) {} }

window.addEventListener('scroll', () => {
    if (!isRestoringScroll) saveCurrentScrollPos();
    updateBackToTopVisibility();
}, { passive: true });

function navigateBackTo(targetUrl) {
    sessionStorage.setItem(BACK_NAV_FLAG_KEY, 'true');
    window.location.href = targetUrl;
}

function restoreScrollPositionIfNeeded() {
    if (wasBackNavigation) {
        sessionStorage.removeItem(BACK_NAV_FLAG_KEY);
        const y = parseInt(sessionStorage.getItem(getScrollKey()) || '0', 10);
        if (y > 0) {
            isRestoringScroll = true;
            requestAnimationFrame(() => {
                window.scrollTo({ top: y, behavior: 'instant' });
                setTimeout(() => { window.scrollTo({ top: y, behavior: 'instant' }); isRestoringScroll = false; }, 70);
            });
            return;
        }
    }
    setTimeout(() => { isRestoringScroll = false; }, 70);
}

function ensureBackToTopButton() {
    if (document.body.classList.contains('tv-display-mode')) return;
    if (document.getElementById('pinplay-back-to-top')) return;
    const btn = document.createElement('button');
    btn.id = 'pinplay-back-to-top';
    btn.type = 'button';
    btn.title = 'Nach oben scrollen';
    btn.setAttribute('aria-label', 'Nach oben scrollen');
    btn.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="M12 19V5"/><path d="M5 12l7-7 7 7"/></svg>`;
    btn.onclick = () => window.scrollTo({ top: 0, behavior: 'smooth' });
    document.body.appendChild(btn);
}

function updateBackToTopVisibility() {
    const btn = document.getElementById('pinplay-back-to-top');
    if (!btn) return;
    btn.classList.toggle('visible', (window.scrollY || 0) > 320);
}

function showActionToast(message, type = 'success', durationMs = 3500) {
    let box = document.getElementById('pinplay-toast-container');
    if (!box) {
        box = document.createElement('div');
        box.id = 'pinplay-toast-container';
        document.body.appendChild(box);
    }
    const toast = document.createElement('div');
    toast.className = `pinplay-toast ${type === 'error' ? 'toast-error' : (type === 'info' ? 'toast-info' : '')}`;
    toast.innerText = message;
    box.appendChild(toast);
    setTimeout(() => {
        toast.style.transition = 'opacity 0.25s ease';
        toast.style.opacity = '0';
        setTimeout(() => toast.remove(), 260);
    }, durationMs);
}

// --- LIVE-SYNC-SCHUTZ: VERHINDERT SCHLIESSEN VON FOTOS, DROPDOWNS & MODALS ---

function hasOpenInteractiveUi() {
    if (document.querySelector('.modal-overlay:not(.hidden), #photo-lightbox:not(.hidden)')) return true;
    if (document.querySelector('.nav-dropdown-menu:not(.hidden), .tech-subnav-menu:not(.hidden), .dango-menu:not(.hidden), .search-suggest-box:not(.hidden), .pin-picker-list:not(.hidden)')) return true;
    if (document.querySelector('[data-photo-open="true"]')) return true;
    const ae = document.activeElement;
    if (ae && (ae.tagName === 'TEXTAREA' || ae.tagName === 'SELECT' || (ae.tagName === 'INPUT' && ae.type !== 'button' && ae.type !== 'submit'))) {
        return true;
    }
    return false;
}

// --- MODAL-BACKDROP-CLOSE (DESKTOP: KLICK/ESC, MOBILE: DOPPELTIPP) ---

(function initGlobalModalBackdropClose() {
    let downOverlay = null;
    let lastTouchTapTime = 0;
    let lastTouchOverlay = null;

    function triggerOverlayClose(overlay) {
        if (!overlay || overlay.classList.contains('hidden')) return;
        const closeBtn = overlay.querySelector('.detail-header button');
        if (closeBtn) closeBtn.click();
        else overlay.classList.add('hidden');
    }

    document.addEventListener('pointerdown', (e) => {
        downOverlay = (e.target && e.target.classList && e.target.classList.contains('modal-overlay')) ? e.target : null;
    });

    document.addEventListener('pointerup', (e) => {
        if (!downOverlay || e.target !== downOverlay) { downOverlay = null; return; }
        const overlay = downOverlay;
        downOverlay = null;
        const isMouseDesktop = e.pointerType === 'mouse'
        || (e.pointerType !== 'touch' && window.matchMedia && window.matchMedia('(hover: hover) and (pointer: fine)').matches);
        if (isMouseDesktop) { triggerOverlayClose(overlay); return; }

        const now = Date.now();
        if (lastTouchOverlay === overlay && (now - lastTouchTapTime) < 420) {
            lastTouchTapTime = 0; lastTouchOverlay = null;
            triggerOverlayClose(overlay);
        } else {
            lastTouchTapTime = now; lastTouchOverlay = overlay;
        }
    });

    document.addEventListener('keydown', (e) => {
        if (e.key !== 'Escape') return;
        const visibleOverlays = Array.from(document.querySelectorAll('.modal-overlay:not(.hidden)'));
        if (visibleOverlays.length > 0) triggerOverlayClose(visibleOverlays[visibleOverlays.length - 1]);
    });
})();

// --- HEADER, GESCHLOSSEN-THEME & TECHNIK-NAVIGATION (OHNE DEFEKTE-DROPDOWN) ---

function applyClosedTheme() {
    if (document.body.classList.contains('tv-display-mode')) return;
    document.body.classList.toggle('pinplay-closed-theme', isPinPlayClosed && !hasPerm('no_qr'));
}

function getActiveTopSection() {
    const segs = getPathSegments();
    const seg = (segs[0] || '').toLowerCase();
    if (seg === 'highscores') return 'highscores';
    if (seg === 'turnier') return 'turnier';
    if (seg === 'technik' && (segs[1] || '').toLowerCase() === 'feedback') return 'overview';
    if (seg === 'technik') return 'technik';
    if (seg === 'lager' || seg === 'ersatzteile' || seg === 't') return 'lager';
    if (seg === 'qr' || seg === 'accounts') return 'verwaltung';
    if (seg === 'konto') return 'konto';
    if (seg === 'checkin' || seg === 'login') return 'login';
    return 'overview';
}

function closeAllHeaderDropdowns() {
    document.querySelectorAll('.nav-dropdown-menu, .tech-subnav-menu, .dango-menu').forEach((m) => m.classList.add('hidden'));
}

function toggleHeaderDropdown(menuId, event) {
    if (event) event.stopPropagation();
    const target = document.getElementById(menuId);
    if (!target) return;
    const wasHidden = target.classList.contains('hidden');
    closeAllHeaderDropdowns();
    if (wasHidden) target.classList.remove('hidden');
}

document.addEventListener('click', () => closeAllHeaderDropdowns());

function renderSharedHeader() {
    applyClosedTheme();
    const header = document.getElementById('main-header');
    if (!header) return;
    if (header.querySelector('.nav-dropdown-menu:not(.hidden)')) return;

    const isStaff = isLoggedIn && (hasAnyTechCenterAccess() || hasPerm('request_parts') || hasPerm('manage_qr') || hasPerm('manage_accounts') || hasPerm('manage_tournaments'));
    header.classList.toggle('staff-header', isStaff);

    const active = getActiveTopSection();
    const cls = (key) => (active === key ? 'btn-nav-page btn-nav-active' : 'btn-nav-page');

    const hasPublicTourney = publicTournamentsDB.some((t) => (t.status === 'active' || t.status === 'published') && !t.is_test);
    const hasRunningTourney = publicTournamentsDB.some((t) => t.status === 'active' && !t.is_test);
    const tourneyTopHtml = hasPublicTourney
    ? `<a href="/turnier" class="${cls('turnier')}" onclick="clearNavStack()">Turnier${hasRunningTourney ? '<span class="badge-live-dot" title="Turnier läuft"></span>' : ''}</a>`
    : '';

    const hsUnvCnt = getUnverifiedHighscoresCount();
    const hsBadge = hsUnvCnt > 0 ? `<span class="badge-nav-count">${hsUnvCnt}</span>` : '';

    let navHtml = '';
    if (isLoggedIn) {
        if (hasAnyTechCenterAccess()) {
            const newsCnt = getUnseenNewsCount();
            const badge = newsCnt > 0 ? `<span class="badge-nav-count">${newsCnt}</span>` : '';
            navHtml += `<a href="${getDefaultTechUrl()}" class="${cls('technik')}" onclick="clearNavStack()">Technik${badge}</a>`;
        }

        if (hasPerm('request_parts') || hasPerm('manage_parts') || hasPerm('view_reports')) {
            const openParts = partsOrdersDB.filter((p) => p.status === 'benoetigt').length;
            const badge = openParts > 0 ? `<span class="badge-nav-count count-gold">${openParts}</span>` : '';
            navHtml += `<a href="/lager" class="${cls('lager')}" onclick="clearNavStack()">Lager${badge}</a>`;
        }

        const manageItems = [];
        const seg = (getPathSegments()[0] || '').toLowerCase();
        if (!hasPublicTourney && hasPerm('manage_tournaments')) {
            manageItems.push(`<a href="/turnier" class="nav-dropdown-item ${seg === 'turnier' ? 'item-active' : ''}" onclick="clearNavStack()"><span>Turnier</span></a>`);
        }
        if (hasPerm('manage_qr')) {
            manageItems.push(`<a href="/qr" class="nav-dropdown-item ${seg === 'qr' ? 'item-active' : ''}" onclick="clearNavStack()"><span>Tages-QR</span></a>`);
            manageItems.push(`<a href="/tv" target="_blank" rel="noopener noreferrer" class="nav-dropdown-item"><span>TV-Display</span><span>↗</span></a>`);
        }
        if (hasPerm('manage_accounts')) {
            manageItems.push(`<a href="/accounts" class="nav-dropdown-item ${seg === 'accounts' ? 'item-active' : ''}" onclick="clearNavStack()"><span>Accounts</span></a>`);
        }
        if (manageItems.length > 0) {
            const manageActive = active === 'verwaltung' || (!hasPublicTourney && active === 'turnier');
            navHtml += `
            <div class="nav-dropdown">
            <button type="button" class="${manageActive ? 'btn-nav-page btn-nav-active' : 'btn-nav-page'}" onclick="toggleHeaderDropdown('header-manage-menu', event)">Verwaltung ▾</button>
            <div id="header-manage-menu" class="nav-dropdown-menu hidden" onclick="event.stopPropagation()">
            ${manageItems.join('')}
            </div>
            </div>`;
        }

        const name = escHtml((currentUserAccount && currentUserAccount.display_name) || 'Account');
        const role = escHtml((currentUserAccount && currentUserAccount.role_label) || 'Eingeloggt');
        navHtml += `
        <div class="nav-dropdown">
        <button type="button" class="btn-nav-util" onclick="toggleHeaderDropdown('header-account-menu', event)">${name} ▾</button>
        <div id="header-account-menu" class="nav-dropdown-menu hidden" onclick="event.stopPropagation()">
        <div class="nav-dropdown-header">
        <strong>${name}</strong>
        <span>${role}</span>
        </div>
        <a href="/konto" class="nav-dropdown-item ${active === 'konto' ? 'item-active' : ''}"><span>Initialen</span></a>
        <button type="button" class="nav-dropdown-item item-danger" onclick="doLogout()"><span>Logout</span></button>
        </div>
        </div>`;
    } else {
        const loginLabel = hasValidDailyToken ? 'Login' : 'Check-In / Login';
        navHtml += `<a href="/login" class="${active === 'login' ? 'btn-nav-page btn-nav-active' : 'btn-nav-util'}">${loginLabel}</a>`;
    }

    header.innerHTML = `
    <a href="/" class="logo" title="Pin&Play Übersicht" onclick="clearNavStack()">
    <img src="/logo.png" alt="Pin & Play Retro Gaming" class="logo-img">
    </a>
    <div class="quick-actions">
    <a href="/" class="${cls('overview')}" onclick="clearNavStack()">Übersicht</a>
    <a href="/highscores" class="${cls('highscores')}" onclick="clearNavStack()">Highscores${hsBadge}</a>
    ${tourneyTopHtml}
    ${navHtml}
    </div>`;
}

function renderTechSubnav(containerId, activeKey) {
    const el = document.getElementById(containerId);
    if (!el) return;

    const container = el.closest('.container');
    if (container) {
        container.classList.add('page-accent');
        ['dashboard', 'eingang', 'defekte', 'archiv', 'highscores', 'feedback', 'todo', 'logs'].forEach((k) => container.classList.remove(`tcolor-${k}`));
        container.classList.add(`tcolor-${activeKey}`);
    }

    el.className = 'tech-subnav-bar';

    const canRep = hasPerm('view_reports');
    const canDash = hasPerm('power_off') || hasPerm('manage_flippers') || canRep;
    const canLogs = hasPerm('view_logs');

    const newsCnt = getUnseenNewsCount();
    const openVerifiedCnt = canRep ? reportsDB.filter((r) => r.status === 'offen' && r.verifiziert).length : 0;
    const todoCnt = getActiveTodoCount();

    let html = '';
    if (canDash) html += `<a href="/technik" class="tech-tab-link tcolor-dashboard ${activeKey === 'dashboard' ? 'tab-active' : ''}">Flipper</a>`;
    if (canRep) html += `<a href="/technik/eingang" class="tech-tab-link tcolor-eingang ${activeKey === 'eingang' ? 'tab-active' : ''}">Neuigkeiten (${newsCnt})</a>`;
    if (canRep) {
        const isDefOrArch = activeKey === 'defekte' || activeKey === 'archiv';
        html += `<a href="/technik/defekte" class="tech-tab-link ${activeKey === 'archiv' ? 'tcolor-archiv' : 'tcolor-defekte'} ${isDefOrArch ? 'tab-active' : ''}">Defekte (${openVerifiedCnt})</a>`;
    }
    if (hasAnyTechCenterAccess()) html += `<a href="/technik/todo" class="tech-tab-link tcolor-todo ${activeKey === 'todo' ? 'tab-active' : ''}">To-Do (${todoCnt})</a>`;
    if (canLogs) html += `<a href="/technik/logs" class="tech-tab-link tcolor-logs ${activeKey === 'logs' ? 'tab-active' : ''}">Logs</a>`;

    el.innerHTML = html;
}

// --- PIN&PLAY SCHLIESSEN / ÖFFNEN ---

async function togglePinPlayClosed(turnClosed) {
    if (!hasPerm('power_off')) { showActionToast('Keine Berechtigung.', 'error'); return false; }
    const { error } = await db.rpc('set_pinplay_closed', { p_closed: turnClosed });
    if (error) { showActionToast('Fehler: ' + error.message, 'error'); return false; }
    isPinPlayClosed = turnClosed;
    applyClosedTheme();
    saveStateToCache();
    showActionToast(turnClosed ? '🔒 Pin&Play geschlossen.' : '✓ Pin&Play geöffnet.', turnClosed ? 'info' : 'success');
    return true;
}

function getClosedBannerHtml() {
    if (!isPinPlayClosed) return '';
    return isLoggedIn
    ? `<div class="closed-notice-banner"><span>🔒 <strong>Pin&amp;Play ist aktuell geschlossen.</strong></span></div>`
    : `<div class="closed-notice-banner"><span>🔒 <strong>Pin&amp;Play ist aktuell geschlossen.</strong></span></div>`;
}

// --- LOGOUT ---

async function doLogout() {
    if (!confirm('Wirklich ausloggen?')) return;
    if ('serviceWorker' in navigator && navigator.serviceWorker.controller) {
        navigator.serviceWorker.controller.postMessage({ type: 'CLEAR_PRIVATE_CACHE' });
    }
    await db.auth.signOut();
    localStorage.removeItem('pinplay_logged_in');
    localStorage.removeItem(CACHE_KEY_STATE);
    clearNavStack();
    window.location.href = '/';
}

window.addEventListener('hashchange', () => {
    if (window.location.hash === '#login') window.location.href = '/login';
});

// --- CACHE, ERST-LOAD & 15-SEKUNDEN-SYNC ---

function saveStateToCache() {
    if (!Array.isArray(pinballs) || pinballs.length === 0) return;
    try {
        localStorage.setItem(CACHE_KEY_STATE, JSON.stringify({
            pinballs, designersDB, reportsDB, userTodosDB, shellySlotsDB, flipperPartsDB, highscoresDB,
            feedbackDB, playerTagsDB, partsOrdersDB, partsBatchesDB, partsCatalogDB, partsVariantsDB, partsShopsDB, partsTagsDB,
            accountsDB, rolesDB, publicTournamentsDB, currentUserAccount, hasValidDailyToken,
            isPinPlayClosed, timestamp: Date.now()
        }));
    } catch (e) {}
}

function restoreStateFromCache() {
    try {
        const raw = localStorage.getItem(CACHE_KEY_STATE);
        if (!raw) return { loaded: false, isFresh: false };
        const p = JSON.parse(raw);
        if (!Array.isArray(p.pinballs) || p.pinballs.length === 0) return { loaded: false, isFresh: false };
        pinballs = p.pinballs;
        designersDB = p.designersDB || [];
        reportsDB = p.reportsDB || [];
        userTodosDB = p.userTodosDB || [];
        shellySlotsDB = p.shellySlotsDB || [];
        flipperPartsDB = p.flipperPartsDB || [];
        highscoresDB = p.highscoresDB || [];
        feedbackDB = p.feedbackDB || [];
        playerTagsDB = p.playerTagsDB || [];
        partsOrdersDB = p.partsOrdersDB || [];
        partsBatchesDB = p.partsBatchesDB || [];
        partsCatalogDB = p.partsCatalogDB || [];
        partsVariantsDB = p.partsVariantsDB || [];
        partsShopsDB = p.partsShopsDB || [];
        partsTagsDB = p.partsTagsDB || [];
        accountsDB = p.accountsDB || [];
        rolesDB = p.rolesDB || [];
        publicTournamentsDB = p.publicTournamentsDB || [];
        currentUserAccount = p.currentUserAccount || null;
        hasValidDailyToken = p.hasValidDailyToken === true;
        isPinPlayClosed = p.isPinPlayClosed === true;
        applyClosedTheme();
        return { loaded: true, isFresh: (Date.now() - (p.timestamp || 0)) < CACHE_TTL_MS };
    } catch (e) {
        return { loaded: false, isFresh: false };
    }
}

async function verifyDailyTokenStatus() {
    if (isLoggedIn && hasPerm('no_qr')) { hasValidDailyToken = true; return; }
    const token = localStorage.getItem(DAILY_TOKEN_KEY) || '';
    if (!token) { hasValidDailyToken = false; return; }
    try {
        const { data, error } = await db.rpc('check_my_daily_token', { p_token: token });
        hasValidDailyToken = !error && data === true;
        if (!hasValidDailyToken) localStorage.removeItem(DAILY_TOKEN_KEY);
    } catch (e) { hasValidDailyToken = false; }
}

async function loadCurrentUserAccount(explicitUid = null) {
    if (!isLoggedIn) { currentUserAccount = null; return; }
    try {
        let uid = explicitUid;
        if (!uid) {
            const { data } = await db.auth.getSession();
            uid = data?.session?.user?.id || null;
        }
        if (!uid) { currentUserAccount = null; return; }
        const { data: acc, error } = await db.from('user_accounts').select('*').eq('user_id', uid).maybeSingle();
        currentUserAccount = (!error && acc) ? acc : null;
    } catch (e) {}
}

function startLiveSyncPolling() {
    if (liveSyncTimer) clearInterval(liveSyncTimer);
    liveSyncTimer = setInterval(async () => {
        if (document.hidden || hasOpenInteractiveUi()) return;
        try {
            await loadAllDatabaseData();
            if (hasOpenInteractiveUi()) return;
            renderSharedHeader();
            if (typeof currentPageUpdateCallback === 'function') currentPageUpdateCallback();
        } catch (e) {}
    }, LIVE_SYNC_INTERVAL_MS);
}

async function initSharedApp(onBackgroundUpdate = null) {
    currentPageUpdateCallback = onBackgroundUpdate;
    ensureBackToTopButton();
    if (window.location.hash === '#login') { window.location.href = '/login'; return; }

    isLoggedIn = localStorage.getItem('pinplay_logged_in') === 'true';
    const cacheStatus = restoreStateFromCache();
    renderSharedHeader();

    const needsFreshCheckin = sessionStorage.getItem(JUST_CHECKED_IN_KEY) === '1';

    if (cacheStatus.loaded && !needsFreshCheckin) {
        if (isLoggedIn && !currentUserAccount) { await loadCurrentUserAccount(); renderSharedHeader(); }
        if (!hasValidDailyToken && (hasPerm('no_qr') || localStorage.getItem(DAILY_TOKEN_KEY))) {
            await verifyDailyTokenStatus();
            saveStateToCache();
            renderSharedHeader();
        }
        syncAllowedPagesWithSw();
        startLiveSyncPolling();
        setTimeout(restoreScrollPositionIfNeeded, 20);

        if (!cacheStatus.isFresh) {
            (async () => {
                await syncSessionInBackground();
                await loadAllDatabaseData();
                await verifyDailyTokenStatus();
                if (!hasOpenInteractiveUi()) {
                    renderSharedHeader();
                    if (typeof currentPageUpdateCallback === 'function') currentPageUpdateCallback();
                }
                syncAllowedPagesWithSw();
            })();
        } else {
            syncSessionInBackground();
        }
        return;
    }

    await syncSessionInBackground();
    await loadAllDatabaseData();
    if (pinballs.length === 0) {
        await new Promise((r) => setTimeout(r, 450));
        await loadAllDatabaseData();
    }
    await verifyDailyTokenStatus();
    renderSharedHeader();
    syncAllowedPagesWithSw();
    await handlePostCheckinFlow();
    setTimeout(restoreScrollPositionIfNeeded, 20);
    startLiveSyncPolling();
}

async function syncSessionInBackground() {
    try {
        const { data } = await db.auth.getSession();
        const real = data?.session !== null;
        if (real !== isLoggedIn) {
            isLoggedIn = real;
            if (!isLoggedIn) {
                localStorage.removeItem('pinplay_logged_in');
                currentUserAccount = null;
                feedbackDB = []; reportsDB = []; userTodosDB = []; shellySlotsDB = []; flipperPartsDB = [];
                partsOrdersDB = []; partsBatchesDB = []; partsCatalogDB = []; partsVariantsDB = []; partsShopsDB = []; partsTagsDB = []; accountsDB = []; rolesDB = [];
            } else {
                localStorage.setItem('pinplay_logged_in', 'true');
                await loadCurrentUserAccount(data.session.user.id);
                if (hasPerm('no_qr')) hasValidDailyToken = true;
            }
            if (!hasOpenInteractiveUi()) renderSharedHeader();
            syncAllowedPagesWithSw();
        } else if (isLoggedIn && !currentUserAccount && data?.session) {
            await loadCurrentUserAccount(data.session.user.id);
            if (!hasOpenInteractiveUi()) renderSharedHeader();
            syncAllowedPagesWithSw();
        }
    } catch (e) {}
}

function settledData(settledResult, fallback = []) {
    if (!settledResult || settledResult.status !== 'fulfilled') return fallback;
    const val = settledResult.value;
    if (!val || val.error) return fallback;
    return val.data !== null && val.data !== undefined ? val.data : fallback;
}

async function loadAllDatabaseData() {
    if (isLoggedIn) await loadCurrentUserAccount();

    const nowTs = Date.now();
    if (nowTs - lastAutoPublishCheck > 30000) {
        lastAutoPublishCheck = nowTs;
        try { await db.rpc('publish_due_tournaments'); } catch (e) {}
    }

    const canRep = hasPerm('view_reports');
    const canFb = hasPerm('view_feedback');
    const canParts = hasPerm('request_parts') || hasPerm('manage_parts') || hasPerm('view_reports');
    const canAcc = hasPerm('manage_accounts');
    const canShelly = hasPerm('power_off') || hasPerm('manage_flippers');
    const canFlipParts = canRep || canParts || hasPerm('manage_flippers');

    const res = await Promise.allSettled([
        db.from('flipper').select('*').order('name', { ascending: true }),
                                         db.from('designer').select('*').order('designer', { ascending: true }),
                                         db.from('highscore').select('*').order('score', { ascending: false }),
                                         db.rpc('get_public_player_tags'),
                                         db.rpc('is_pinplay_closed'),
                                         db.from('tournaments').select('id, name, status, is_test, starts_at').in('status', ['published', 'active']).eq('is_test', false),
                                         canRep ? db.from('reports').select('*') : Promise.resolve({ data: [] }),
                                         isLoggedIn ? db.from('user_todos').select('*').order('sort_order', { ascending: true }) : Promise.resolve({ data: [] }),
                                         canShelly ? db.from('room_shelly_slots').select('*').order('room', { ascending: true }).order('slot', { ascending: true }) : Promise.resolve({ data: [] }),
                                         canFlipParts ? db.from('flipper_parts').select('*').order('part_group', { ascending: true }).order('part_name', { ascending: true }) : Promise.resolve({ data: [] }),
                                         canFb ? db.from('feedback').select('*').order('created_at', { ascending: false }) : Promise.resolve({ data: [] }),
                                         canParts ? db.from('parts_orders').select('*').order('created_at', { ascending: false }) : Promise.resolve({ data: [] }),
                                         canParts ? db.from('parts_order_batches').select('*').order('created_at', { ascending: false }) : Promise.resolve({ data: [] }),
                                         canParts ? db.from('parts_catalog').select('*').order('part_name', { ascending: true }) : Promise.resolve({ data: [] }),
                                         canParts ? db.from('parts_tags').select('*').order('name', { ascending: true }) : Promise.resolve({ data: [] }),
                                         canAcc ? db.from('user_accounts').select('*').order('display_name', { ascending: true }) : Promise.resolve({ data: [] }),
                                         canAcc ? db.from('roles').select('*').order('id', { ascending: true }) : Promise.resolve({ data: [] })
    ,
        canParts ? db.from('parts_variants').select('*').order('shop_code', { ascending: true }) : Promise.resolve({ data: [] }),
        canParts ? db.from('parts_shops').select('*').order('pref_rank', { ascending: true }) : Promise.resolve({ data: [] })
    ]);

    const dbPins = settledData(res[0], null);
    const dbDes = settledData(res[1], []);
    const dbHs = settledData(res[2], []);
    const dbTags = settledData(res[3], []);
    isPinPlayClosed = settledData(res[4], false) === true;
    publicTournamentsDB = settledData(res[5], []);
    const dbReps = settledData(res[6], []);
    const dbTodos = settledData(res[7], []);
    const dbShelly = settledData(res[8], []);
    const dbFlipParts = settledData(res[9], []);
    const dbFb = settledData(res[10], []);
    const dbOrders = settledData(res[11], []);
    const dbBatches = settledData(res[12], []);
    const dbCatalog = settledData(res[13], []);
    const dbPartTags = settledData(res[14], []);
    const dbAccs = settledData(res[15], []);
    const dbRoles = settledData(res[16], []);
    const dbVariants = settledData(res[res.length - 2], []);
    const dbShops = settledData(res[res.length - 1], []);

    designersDB = dbDes.map((d) => ({ id: d.designer_id, name: d.designer || '' }));

    playerTagsDB = dbTags.map((t) => ({
        userId: t.user_id,
        displayName: t.display_name || '',
        shortTag: String(t.short_tag || '').trim().toUpperCase(),
                                      icTag: String(t.ic_tag || '').trim().toUpperCase(),
                                      otherTag: String(t.other_tag || '').trim().toUpperCase(),
                                      flipperTags: (t.flipper_tags && typeof t.flipper_tags === 'object') ? t.flipper_tags : {}
    }));

    highscoresDB = dbHs.map((h) => ({
        id: h.id,
        pinballId: h.flipper_id,
        initials: String(h.initials || '???').toUpperCase(),
                                    score: Number(h.score || 0),
                                    verifiziert: h.verifiziert === true,
                                    beweisfoto: h.beweisfoto || '',
                                    createdByUserId: h.created_by_user_id || null,
                                    date: h.created_at
    }));

    reportsDB = dbReps.map((r) => {
        const p = parseInt(r.intensitaet, 10);
        const mc = parseInt(r.merge_count, 10);
        const z = parseInt(r.zeitaufwand, 10);
        return {
            id: r.id, pinballId: r.flipper_id, date: r.created_at, behobenAm: r.behoben_am || null,
            prio: (p >= 1 && p <= 3) ? p : 0, zeitaufwand: (!isNaN(z) && z >= 1 && z <= 5) ? z : 0,
                           status: normalizeReportStatus(r.status), verifiziert: r.verifiziert === true, email: r.email || '',
                           createdByUserId: r.created_by_user_id || null, createdByName: r.created_by_name || '',
                           foto_url: r.foto_url || '', text: r.meldung || '', ursache: r.ursache || '',
                           loesungsweg: r.loesungsweg || '', loesung_foto_url: r.loesung_foto_url || '',
                           mergeCount: (!isNaN(mc) && mc >= 1) ? mc : 1
        };
    });

    userTodosDB = dbTodos.map((t) => ({
        id: Number(t.id), userId: t.user_id, reportId: t.report_id ? Number(t.report_id) : null,
                                      customTitle: t.custom_title || '', customNotes: t.custom_notes || '',
                                      sortOrder: Number(t.sort_order || 0), date: t.created_at
    }));

    shellySlotsDB = dbShelly.map((s) => ({
        room: Number(s.room), slot: Number(s.slot), shellyHost: s.shelly_host || '',
                                         shellyChannel: Number(s.shelly_channel || 0), shellyGen: Number(s.shelly_gen || 2), notes: s.notes || ''
    }));

    flipperPartsDB = dbFlipParts.map((fp) => ({
        id: Number(fp.id), pinballId: Number(fp.flipper_id), partGroup: fp.part_group || 'Allgemein',
                                              partId: fp.part_id ? Number(fp.part_id) : null, partName: fp.part_name || '',
                                              partNumber: fp.part_number || '', quantityInstalled: fp.quantity_installed || '',
                                              shopUrl: fp.shop_url || '', notes: fp.notes || '', date: fp.created_at
    }));

    feedbackDB = dbFb.map((f) => ({
        id: f.id, date: f.created_at, text: f.nachricht || '', email: f.email || '',
        foto: f.foto || '', createdByUserId: f.created_by_user_id || null
    }));

    partsOrdersDB = dbOrders.map((o) => ({
        id: o.id, partId: o.part_id || null, variantId: o.variant_id || null, shopCode: o.shop_code || '', pinballId: o.flipper_id || null, reportId: o.report_id || null,
        batchId: o.batch_id || null, partName: o.part_name || '', quantity: Number(o.quantity || 1),
                                         unitPrice: (o.unit_price !== null && o.unit_price !== undefined) ? Number(o.unit_price) : null,
                                         finalLineTotal: (o.final_line_total !== null && o.final_line_total !== undefined) ? Number(o.final_line_total) : null,
                                         shopName: o.shop_name || '', shopUrl: o.shop_url || '', status: o.status || 'benoetigt',
                                         notes: o.notes || '', createdBy: o.created_by || '', date: o.created_at,
                                         orderedAt: o.ordered_at || null, deliveredAt: o.delivered_at || null
    }));

    partsBatchesDB = dbBatches.map((b) => ({
        id: b.id, date: b.created_at, shopName: b.shop_name || '',
        shippingCost: Number(b.shipping_cost || 0), discountAmount: Number(b.discount_amount || 0),
                                           finalBatchTotal: (b.final_batch_total !== null && b.final_batch_total !== undefined) ? Number(b.final_batch_total) : null,
                                           notes: b.notes || '', orderNumber: b.order_number || '', orderDate: b.order_date || b.created_at, createdBy: b.created_by || ''
    }));

    partsCatalogDB = dbCatalog.map((c) => ({
        id: c.id, pnpCode: c.pnp_code || '00000', partName: c.part_name || '',
        dimensions: c.dimensions || '', oemNumbers: c.oem_numbers || '', isBundle: c.is_bundle === true, material: c.material || '', compatGroup: c.compat_group || '', storageLocation: c.storage_location || '',
        autoReorderEnabled: c.auto_reorder_enabled === true,
        reorderThreshold: Number(c.reorder_threshold || 0),
        reorderQty: Number(c.reorder_qty || 0),
        tags: Array.isArray(c.tags) ? c.tags.filter(Boolean) : [],
        shopName: c.shop_name || '', shopUrl: c.shop_url || '', partNumber: c.part_number || '',
        price: (c.price !== null && c.price !== undefined) ? Number(c.price) : null,
        stockQty: Number(c.stock_qty || 0), notes: c.notes || ''
    }));

    partsVariantsDB = dbVariants.map((v) => ({
        id: Number(v.id), partId: Number(v.part_id), shopCode: String(v.shop_code || 'XX').toUpperCase(),
        shopSku: v.shop_sku || '', shopUrl: v.shop_url || '',
        price: (v.price !== null && v.price !== undefined) ? Number(v.price) : null,
        stockQty: Number(v.stock_qty || 0),
        quality: Number(v.quality || 0),
        outOfStock: v.out_of_stock === true,
        notes: v.notes || ''
    }));

    partsShopsDB = dbShops.map((s) => ({
        code: String(s.code || '').toUpperCase(), name: s.name || s.code,
        baseUrl: s.base_url || '',
        shippingCost: Number(s.shipping_cost || 0),
        freeShippingMin: (s.free_shipping_min !== null && s.free_shipping_min !== undefined) ? Number(s.free_shipping_min) : null,
        minOrderAmount: (s.min_order_amount !== null && s.min_order_amount !== undefined) ? Number(s.min_order_amount) : null,
        smallOrderFee: Number(s.small_order_fee || 0),
        prefRank: Number(s.pref_rank ?? 50)
    }));

    partsTagsDB = dbPartTags.map((t) => ({ id: t.id, name: t.name || '' }));
    accountsDB = dbAccs;
    rolesDB = dbRoles;

    if (Array.isArray(dbPins) && dbPins.length > 0) {
        pinballs = dbPins.map((p) => {
            const designerList = p.designer_id
            ? p.designer_id.map((id) => dbDes.find((d) => d.designer_id == id)?.designer).filter(Boolean)
            : [];
            const designers = designerList.length ? designerList.join(', ') : 'Unbekannt';
            const isAktiv = p.aktiv === true;
            const visibleScores = getVisiblePinballHighscores(p.id);
            const topScore = visibleScores.length > 0
            ? `${formatScore(visibleScores[0].score)} (${getFormattedPlayerDisplay(visibleScores[0].initials)})`
            : 'Noch kein Rekord';
            const maxLen = (p.hs_max_length !== null && p.hs_max_length !== undefined && p.hs_max_length !== '') ? Number(p.hs_max_length) : 3;
            const rawImg = p.bild || p.foto_url || p.foto || '';
            const roomNum = Number(p.room || 0);
            const slotNum = (roomNum > 0 && p.slot !== null && p.slot !== undefined && p.slot !== '') ? Number(p.slot) : null;

            return {
                id: p.id,
                short: p.abbreviation || p.name.substring(0, 3),
                              name: p.name,
                              year: p['manufacture year'] || '-',
                              maker: normalizeMakerName(p.manufacturer),
                              designer: designers,
                              designerList,
                              designerIds: Array.isArray(p.designer_id) ? p.designer_id : [],
                              prod: p.production || '-',
                              score: topScore,
                              status: isAktiv ? 'Aktiv' : 'Passiv',
                              power: p.an ? 'ON' : 'OFF',
                              desc: p['georgs text'] || '',
                              isAktiv,
                              isLoaner: p.is_loaner === true,
                              isInsiderConnected: p.is_insider_connected === true && maxLen > 3,
                              room: roomNum,
                              slot: slotNum,
                              manual: p.manual || '',
                              manualUrl: getManualUrl(p.manual),
                              rawImg,
                              imgUrl: getFlipperImageUrl(rawImg),
                              hsMaxLength: (!isNaN(maxLen) && maxLen >= 0) ? maxLen : 3,
                              hsAllowNumbers: p.hs_allow_numbers === true,
                              hsAllowSpecial: p.hs_allow_special === true
            };
        });
    }

    applyClosedTheme();
    saveStateToCache();
}

// --- VPS-MEDIEN-API & PERSISTENTER FOTO-CACHE ---

async function getCurrentJwt() {
    try { const { data } = await db.auth.getSession(); return data?.session?.access_token || ''; } catch (e) { return ''; }
}

async function compressImageFile(file, maxDim = 1600, quality = 0.78) {
    if (!file || !file.type || !file.type.startsWith('image/')) return file;
    return new Promise((resolve) => {
        const reader = new FileReader();
        reader.onload = (ev) => {
            const img = new Image();
            img.onload = () => {
                let { width: w, height: h } = img;
                if (w > maxDim || h > maxDim) {
                    if (w >= h) { h = Math.round((h * maxDim) / w); w = maxDim; }
                    else { w = Math.round((w * maxDim) / h); h = maxDim; }
                }
                const c = document.createElement('canvas');
                c.width = w; c.height = h;
                c.getContext('2d').drawImage(img, 0, 0, w, h);
                c.toBlob((blob) => {
                    if (!blob) { resolve(file); return; }
                    const base = file.name.replace(/\.[^/.]+$/, '').replace(/[^a-zA-Z0-9._-]/g, '_');
                    resolve(new File([blob], `${base}.jpg`, { type: 'image/jpeg', lastModified: Date.now() }));
                }, 'image/jpeg', quality);
            };
            img.onerror = () => resolve(file);
            img.src = ev.target.result;
        };
        reader.onerror = () => resolve(file);
        reader.readAsDataURL(file);
    });
}

async function uploadMediaFile(folder, file) {
    if (!file) return null;
    const isManual = folder === 'manuals';
    const payloadFile = isManual ? file : await compressImageFile(file, 1600, 0.78);
    const jwt = await getCurrentJwt();
    const token = (localStorage.getItem(DAILY_TOKEN_KEY) || '').trim();

    const headers = {
        'Content-Type': 'application/octet-stream',
        'X-Media-Folder': folder,
        'X-File-Name': encodeURIComponent(payloadFile.name)
    };
    if (jwt) headers['Authorization'] = `Bearer ${jwt}`;
    if (token) headers['X-Pinplay-Token'] = token;

    const resp = await fetch('/api/media/upload', { method: 'POST', headers, body: payloadFile });
    const json = await resp.json().catch(() => ({}));
    if (!resp.ok) throw new Error(json.error || `Upload fehlgeschlagen (HTTP ${resp.status})`);
    return json;
}

async function uploadIncomingPhoto(folder, file) {
    if (!file) return '';
    const res = await uploadMediaFile(folder, file);
    return res ? res.path : '';
}

function normalizeMediaRelPath(filePath, defaultFolder = '') {
    let p = String(filePath || '').trim();
    if (!p || /^https?:\/\//i.test(p)) return '';
        p = p.replace(/^\/?(api\/media\/file|media)\//i, '').replace(/^\/+/, '');
    if (!p.includes('/') && defaultFolder) p = `${defaultFolder}/${p}`;
    return p;
}

async function deleteMediaFile(filePath, defaultFolder = '') {
    const rel = normalizeMediaRelPath(filePath, defaultFolder);
    if (!rel || !rel.includes('/')) return;
    const [folder, ...rest] = rel.split('/');
    const fname = rest.join('/');
    if (!folder || !fname) return;

    const jwt = await getCurrentJwt();
    if (!jwt) return;
    try {
        await fetch(`/api/media/file/${encodeURIComponent(folder)}/${encodeURIComponent(fname)}`, {
            method: 'DELETE', headers: { Authorization: `Bearer ${jwt}` }
        });
    } catch (e) {}
}

async function deleteMediaFiles(paths, defaultFolder = '') {
    const list = (Array.isArray(paths) ? paths : [paths]).filter(Boolean);
    await Promise.all(list.map((p) => deleteMediaFile(p, defaultFolder)));
}

async function fetchPrivateMediaBlobUrl(filePath) {
    const rel = normalizeMediaRelPath(filePath);
    if (!rel || !rel.includes('/')) throw new Error('Ungültiger Dateipfad');
    if (privateMediaBlobCache.has(rel)) return privateMediaBlobCache.get(rel);

    const [folder, ...rest] = rel.split('/');
    const fname = rest.join('/');
    const jwt = await getCurrentJwt();

    const resp = await fetch(`/api/media/file/${encodeURIComponent(folder)}/${encodeURIComponent(fname)}`, {
        headers: jwt ? { Authorization: `Bearer ${jwt}` } : {}
    });
    if (!resp.ok) {
        const errJson = await resp.json().catch(() => ({}));
        throw new Error(errJson.error || `HTTP ${resp.status}`);
    }
    const blob = await resp.blob();
    const url = URL.createObjectURL(blob);
    privateMediaBlobCache.set(rel, url);
    return url;
}

async function togglePrivatePhoto(boxId, btnId, filePath, showText, hideText, labelText = '') {
    if (!filePath) return;
    const box = document.getElementById(boxId);
    const btn = document.getElementById(btnId);
    if (!box) return;

    if (box.style.display === 'block') {
        box.style.display = 'none';
        box.dataset.photoOpen = 'false';
        if (btn) btn.innerText = showText;
        return;
    }

    box.style.display = 'block';
    box.dataset.photoOpen = 'true';
    if (btn) btn.innerText = hideText;
    if (box.dataset.loaded === 'true') return;

    box.innerHTML = '<i>Lade Foto...</i>';
    try {
        const blobUrl = await fetchPrivateMediaBlobUrl(filePath);
        box.dataset.loaded = 'true';
        const label = labelText ? `<div style="font-size:12px; font-weight:bold; color:var(--muted); margin-bottom:4px;">${escHtml(labelText)}:</div>` : '';
        box.innerHTML = `${label}<a href="${blobUrl}" target="_blank" title="In voller Größe öffnen"><img src="${blobUrl}" style="max-width:100%; max-height:360px; border-radius:6px; border:1px solid var(--border-l); margin-top:4px;"></a>`;
    } catch (err) {
        box.innerHTML = `<span style="color:var(--red);">Fehler beim Laden: ${escHtml(err.message)}</span>`;
    }
}

// --- POWER & SCORE-BEREINIGUNG ---

async function togglePinballPower(pinballId, btnEl, onDone = null) {
    const pin = pinballs.find((p) => p.id === pinballId);
    if (!pin) return;

    const canPowerOff = hasPerm('power_off');
    if (!isLoggedIn && isPinPlayClosed) {
        redirectToLogin({ type: 'navigate', returnUrl: window.location.pathname, backUrl: window.location.pathname, requireAccount: true, label: `Account-Login erforderlich` });
        return;
    }
    if (!canPowerOff && !pin.isAktiv) { showActionToast('Passive Flipper können nicht eingeschaltet werden.', 'error'); return; }
    if (!canPowerOff && !hasPerm('no_qr') && !hasValidDailyToken) {
        redirectToLogin({ type: 'navigate', returnUrl: window.location.pathname, backUrl: window.location.pathname, label: `Bitte einchecken` });
        return;
    }

    const isOn = pin.power === 'ON';
    if (isOn && !canPowerOff) { showActionToast(`„${pin.name}“ ist bereits an.`, 'info'); return; }

    const next = !isOn;
    if (btnEl) { btnEl.disabled = true; btnEl.classList.add('btn-busy'); btnEl.innerText = '⏳ ...'; }

    const { error } = await db.from('flipper').update({ an: next }).eq('id', pin.id);
    if (error) {
        if (btnEl) { btnEl.disabled = false; btnEl.classList.remove('btn-busy'); }
        showActionToast('Fehler: ' + error.message, 'error');
        if (typeof onDone === 'function') onDone(pin);
        return;
    }

    pin.power = next ? 'ON' : 'OFF';
    saveStateToCache();
    showActionToast(next ? `✓ „${pin.name}“ AN` : `„${pin.name}“ AUS`, next ? 'success' : 'info');
    if (typeof onDone === 'function') onDone(pin);
}

async function removeOldLowerPlayerScores(pinballId, playerInitials, keepScoreId, newScoreValue) {
    if (hasPerm('verify_highscores')) {
        const old = highscoresDB.filter(
            (h) => h.pinballId === pinballId && h.id !== keepScoreId && isSamePlayerIdentity(h.initials, playerInitials, pinballId) && h.score <= newScoreValue
        );
        for (const item of old) {
            if (item.beweisfoto) await deleteMediaFile(item.beweisfoto, 'highscore');
            await db.from('highscore').delete().eq('id', item.id);
        }
    } else if (hasPerm('auto_verify_highscores') && keepScoreId) {
        await db.rpc('cleanup_lower_scores_for_entry', { p_keep_id: keepScoreId });
    }
}

if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => {
        navigator.serviceWorker.register('/sw.js').then(() => syncAllowedPagesWithSw()).catch(() => {});
    });
}
