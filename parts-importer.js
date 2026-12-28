/* ============================================================================
 * Pin&Play Lager v2.2 — Multi-Format & Multi-Rechnungs-Importer
 * Unterstützt: mehrere .pdf / .eml gleichzeitig, PayPal-HTML, Klartext, CSV.
 * Läuft 100 % lokal im Browser (PDF.js on-demand, kein externer Upload).
 * ============================================================================ */

let pdfJsLoadPromise = null;
let importQueue = [];
let activeImportIdx = 0;
let parsedImportItems = [];

const SHOP_DETECT_RULES = [
    { code: 'PW', patterns: [/thepinwitch/i, /pinwitch/i, /karin@thepinwitch/i] },
    { code: 'PP', patterns: [/pinball-parts\.shop/i, /hengstebeck/i, /fuball\s*parts/i, /pinball\s+parts/i] },
    { code: 'PC', patterns: [/pinball\.center/i, /pinballcenter/i, /pinball\s+center/i, /noflix/i] },
    { code: 'PU', patterns: [/pu-parts/i, /pinball\s+universe/i, /pu\s+parts/i, /daimlerstra(?:ß|ss)e\s*41/i] },
    { code: 'FP', patterns: [/freddys?-pinball/i, /freddy'?s\s+pinball/i] },
    { code: 'MB', patterns: [/multiball\.de/i, /\bmultiball\b/i] },
    { code: 'KM', patterns: [/kms-handel/i, /kms\s+handels/i] }
];

const FLIPPER_DIRECT_KEYWORDS = [
    /plastic\s*set/i, /slingshot\s*plastic/i, /\bplastic\b/i, /\bplastik\b/i,
    /decal/i, /sticker/i, /sideboard/i, /apron/i, /translite/i, /backglass/i,
    /led[\s-]*set/i, /targetsti/i, /rampe/i, /playfield/i
];

const BULK_SPLIT_KEYWORDS = [
    /\b(?:50|60|80|100|120|150|200|250|500|1000)\s*(?:er|pcs|stk|premium|teilig)?\b/i,
    /sortiment/i, /assortment/i, /gummi\s*set/i, /gummiset/i
];

const BUNDLE_KIT_KEYWORDS = [
    /rebuild\s*kit/i, /\bkit\b/i, /\bset\b/i, /komplett/i, /assembly/i, /mechanik/i
];

const SHIPPING_LINE_RE = /^(?:versandkosten|versand|porto|dhl\b|dpd\b|ups\b|paketversand|mindermengenzuschlag|lieferkosten)/i;

function getActiveImport() {
    if (!importQueue.length) return null;
    if (activeImportIdx < 0 || activeImportIdx >= importQueue.length) activeImportIdx = 0;
    return importQueue[activeImportIdx];
}

// --- HILFSFUNKTIONEN FÜR ZAHLEN, DATEN, OEM, MASSE & MATERIAL ---

function impParseEuro(raw) {
    if (raw === null || raw === undefined) return null;
    let s = String(raw).replace(/\u00A0/g, ' ').replace(/EUR|€/gi, '').trim();
    if (!s) return null;
    if (s.includes(',') && s.includes('.')) {
        s = s.lastIndexOf(',') > s.lastIndexOf('.')
            ? s.replace(/\./g, '').replace(',', '.')
            : s.replace(/,/g, '');
    } else if (s.includes(',')) {
        s = s.replace(',', '.');
    }
    const m = s.match(/-?\d+(?:\.\d+)?/);
    if (!m) return null;
    const v = parseFloat(m[0]);
    return isNaN(v) ? null : v;
}

function impRound2(n) {
    return Math.round((Number(n) || 0) * 100) / 100;
}

function impFormatDateInput(dateObj) {
    if (!dateObj || isNaN(dateObj.getTime())) return '';
    const y = dateObj.getFullYear();
    const m = String(dateObj.getMonth() + 1).padStart(2, '0');
    const d = String(dateObj.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
}

function impParseGermanDate(str) {
    const m = String(str || '').match(/\b(\d{1,2})\.(\d{1,2})\.(\d{4})\b/);
    if (!m) return null;
    const d = parseInt(m[1], 10), mo = parseInt(m[2], 10), y = parseInt(m[3], 10);
    if (y < 2000 || y > 2099 || mo < 1 || mo > 12 || d < 1 || d > 31) return null;
    return `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

function impDetectShop(text) {
    const s = String(text || '');
    for (const rule of SHOP_DETECT_RULES) {
        if (rule.patterns.some((re) => re.test(s))) return rule.code;
    }
    if (/\d+\s*[x×]\s*\[\d{4,6}\]/.test(s)) return 'PC';
    return null;
}

function impDetectDate(text, headerDateIso = '') {
    const s = String(text || '');
    const labeled = [
        /(?:bestell|rechnungs|transaktions|auftrags|beleg)[\s-]*datum\s*[:|\-]?\s*(\d{1,2}\.\d{1,2}\.\d{4})/i,
        /\bdatum\s*[:|\-]?\s*(\d{1,2}\.\d{1,2}\.\d{4})/i
    ];
    for (const re of labeled) {
        const m = s.match(re);
        if (m) {
            const iso = impParseGermanDate(m[1]);
            if (iso) return iso;
        }
    }
    if (headerDateIso) return headerDateIso;
    const anyDate = impParseGermanDate(s);
    return anyDate || impFormatDateInput(new Date());
}

function impDetectOrderNumber(text) {
    const s = String(text || '');
    const patterns = [
        /rechnung(?:s)?[\s.-]*nr\.?\s*[:|#\-]*\s*([A-Z0-9][A-Z0-9\-/]{2,24})/i,
        /bestell(?:ungs)?[\s.-]*(?:nr\.?|nummer)\s*[:|#\-]*\s*([A-Z0-9][A-Z0-9\-/]{2,24})/i,
        /auftrag(?:s)?[\s.-]*(?:nr\.?|nummer)\s*[:|#\-]*\s*([A-Z0-9][A-Z0-9\-/]{2,24})/i
    ];
    for (const re of patterns) {
        const m = s.match(re);
        if (m && m[1]) return m[1].trim();
    }
    return '';
}

function impExtractOemNumbers(name, sku = '') {
    const found = new Set();
    const sources = [String(sku || ''), String(name || '')];
    const patterns = [
        /\b[A-Z]{1,2}-\d{3,5}(?:-[A-Z0-9]{1,3})?\b/g,
        /\b\d{2,3}-\d{4,5}(?:-[A-Z0-9]{1,4})?\b/g,
        /\b\d{4}-\d{5}-\d{2}\b/g,
        /\b(?:BT\d{3}[A-Z0-9-]*|KBPC\d{4}|TIP\d{2,3}[A-Z]?|78\d{2}[A-Z]{0,2}|IRL\d{3,4}[A-Z]?)\b/gi
    ];
    sources.forEach((src) => {
        patterns.forEach((re) => {
            const matches = src.match(re) || [];
            matches.forEach((tok) => {
                const up = tok.trim().toUpperCase();
                if (/^\d{2}-(19|20)\d{2}$/.test(up)) return;
                if (up.length >= 4) found.add(up);
            });
        });
    });
    return Array.from(found).join(', ');
}

function impExtractDimensions(name) {
    const s = String(name || '');
    const hits = new Set();
    const patterns = [
        /\b\d+\s+\d+\/\d+\s*(?:zoll|")/gi,
        /\b\d+(?:[.,]\d+)?\s*(?:mm|cm|zoll|")\b/gi,
        /\b\d+\s*[x×]\s*\d+(?:[.,]\d+)?(?:\s*mm)?\b/gi,
        /\b\d+\s*pin\b/gi,
        /#\d{1,2}\b/g
    ];
    patterns.forEach((re) => {
        const m = s.match(re) || [];
        m.forEach((tok) => hits.add(tok.replace(/\s+/g, ' ').trim()));
    });
    return Array.from(hits).slice(0, 3).join(', ');
}

function impDetectMaterial(name, sku = '') {
    const hay = `${name || ''} ${sku || ''}`;
    if (/super[\s-]*bands?/i.test(hay)) return 'Super-Bands';
    if (/silikon|silicone|\bsr[bwtr]\d|\bssrb\b/i.test(hay)) return 'Silikon';
    if (/polyurethan|\bpu[\s-]*gummi/i.test(hay)) return 'Polyurethan';
    if (/pertinax/i.test(hay)) return 'Pertinax';
    if (/gummi|rubber/i.test(hay)) return 'Gummi';
    return '';
}

function impSuggestCompatGroup(name, dimensions = '', oemNumbers = '') {
    const s = String(name || '');
    const low = s.toLowerCase();
    const dimClean = String(dimensions || '').replace(/zoll/gi, '"').replace(/\s+/g, ' ').trim();

    if (/gummihülse|gummihuelse|post\s*sleeve/i.test(low)) {
        return /23-6556/i.test(`${s} ${oemNumbers}`) ? 'Gummihülse 23-6556' : 'Gummihülse';
    }
    if (/abschussstange|shooter\s*tip/i.test(low)) return 'Gummi Abschussstange';
    if (/flippergummi|flipper\s*rubber/i.test(low) && !/\b\d{2,4}\b.*set/i.test(low)) return 'Flippergummi';

    if (/(?:gummi|silikon|rubber|ring|super[\s-]*band)/i.test(low)) {
        const normName = s.replace(/\$/g, '').replace(/\\prime\\prime/g, '"').replace(/21\/2/g, '2 1/2');
        const szM = normName.match(/\b(\d+\s+\d+\/\d+|\d+\/\d+|\d+(?:[.,]\d+)?)\s*(?:zoll|")/i);
        if (szM) return `Ring ${szM[1].replace(/\s+/g, ' ')}"`;
        if (dimClean && /"|mm/i.test(dimClean)) return `Ring ${dimClean.split(',')[0].trim()}`;
    }

    if (/star\s*post/i.test(low)) return 'Star Post';
    if (/mini\s*post/i.test(low)) return dimClean ? `Mini Post ${dimClean.split(',')[0].trim()}` : 'Mini Post';
    return '';
}

function impMaterialsCompatible(matA, matB) {
    const a = String(matA || '').trim().toLowerCase();
    const b = String(matB || '').trim().toLowerCase();
    if (!a || !b) return true;
    return a === b;
}

function impDetectFlipperId(name, sku = '') {
    const hay = `${name || ''} ${sku || ''}`;
    const low = hay.toLowerCase();
    const ordered = [...pinballs].sort((a, b) => b.name.length - a.name.length);
    for (const p of ordered) {
        const cleanName = p.name.trim().toLowerCase();
        if (cleanName.length >= 4 && low.includes(cleanName)) return p.id;
        const noThe = cleanName.replace(/^the\s+/, '');
        if (noThe.length >= 5 && low.includes(noThe)) return p.id;
    }
    for (const p of ordered) {
        const sh = String(p.short || '').trim();
        if (sh.length >= 2 && sh.length <= 6) {
            const esc = sh.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
            if (new RegExp(`(?:^|[\\s\\-_(/])${esc}(?:$|[\\s\\-_)/])`, 'i').test(hay)) {
                if (sh.length >= 3 || FLIPPER_DIRECT_KEYWORDS.some((re) => re.test(hay))) return p.id;
            }
        }
    }
    return null;
}

function impMatchExistingPart(it, shopCode) {
    if (it.sku) {
        const skuLow = it.sku.toLowerCase();
        const byShopSku = partsVariantsDB.find((v) => v.shopCode === shopCode && v.shopSku.toLowerCase() === skuLow);
        if (byShopSku) return byShopSku.partId;
    }
    const itemOems = String(it.oemNumbers || '')
        .split(',').map((s) => s.trim().toUpperCase()).filter((s) => s.length >= 4);
    if (itemOems.length > 0) {
        for (const c of partsCatalogDB) {
            if (!impMaterialsCompatible(it.material, c.material)) continue;
            const catOems = String(c.oemNumbers || '').split(',').map((s) => s.trim().toUpperCase()).filter(Boolean);
            if (itemOems.some((o) => catOems.includes(o))) return c.id;
        }
        for (const v of partsVariantsDB) {
            const vSku = String(v.shopSku || '').trim().toUpperCase();
            if (!vSku || !itemOems.includes(vSku)) continue;
            const c = partsCatalogDB.find((x) => x.id === v.partId);
            if (c && impMaterialsCompatible(it.material, c.material)) return c.id;
        }
    }
    const nameLow = String(it.name || '').trim().toLowerCase();
    const byName = partsCatalogDB.find((c) => c.partName.trim().toLowerCase() === nameLow && impMaterialsCompatible(it.material, c.material));
    return byName ? byName.id : null;
}

function impBuildItemObj(raw, shopCode) {
    const cleanName = String(raw.name || '').replace(/\s+/g, ' ').replace(/\s*-\s*$/, '').trim();
    const cleanSku = String(raw.sku || '').trim();
    const oemNumbers = impExtractOemNumbers(cleanName, cleanSku);
    const dimensions = impExtractDimensions(cleanName);
    const material = impDetectMaterial(cleanName, cleanSku);
    const compatGroup = impSuggestCompatGroup(cleanName, dimensions, oemNumbers);
    const detectedFlipperId = impDetectFlipperId(cleanName, cleanSku);
    const isBulk = BULK_SPLIT_KEYWORDS.some((re) => re.test(cleanName));
    const isFlipperSpecific = detectedFlipperId !== null && FLIPPER_DIRECT_KEYWORDS.some((re) => re.test(cleanName));
    const isBundle = BUNDLE_KIT_KEYWORDS.some((re) => re.test(cleanName));

    let destMode = 'lager';
    if (isBulk) destMode = 'split';
    else if (isFlipperSpecific) destMode = 'direct';

    const item = {
        selected: true,
        qty: Math.max(1, parseInt(raw.qty, 10) || 1),
        sku: cleanSku,
        name: cleanName,
        price: (raw.price !== null && raw.price !== undefined && !isNaN(raw.price)) ? impRound2(raw.price) : null,
        quality: 0,
        oemNumbers,
        dimensions,
        material,
        compatGroup,
        isBundle,
        destMode,
        flipperId: detectedFlipperId,
        splitParts: [],
        matchPartId: null
    };
    item.matchPartId = impMatchExistingPart(item, shopCode);
    return item;
}

// ============================================================================
// PDF.JS LOADER & KOORDINATENBASIERTER TABELLEN-EXTRAKTOR
// ============================================================================

function ensurePdfJsLoaded() {
    if (window.pdfjsLib) return Promise.resolve(window.pdfjsLib);
    if (!pdfJsLoadPromise) {
        pdfJsLoadPromise = new Promise((resolve, reject) => {
            const sc = document.createElement('script');
            sc.src = 'https://cdn.jsdelivr.net/npm/pdfjs-dist@3.11.174/build/pdf.min.js';
            sc.onload = () => {
                if (!window.pdfjsLib) { reject(new Error('PDF.js konnte nicht geladen werden')); return; }
                window.pdfjsLib.GlobalWorkerOptions.workerSrc =
                    'https://cdn.jsdelivr.net/npm/pdfjs-dist@3.11.174/build/pdf.worker.min.js';
                resolve(window.pdfjsLib);
            };
            sc.onerror = () => { pdfJsLoadPromise = null; reject(new Error('PDF.js Netzwerkfehler')); };
            document.head.appendChild(sc);
        });
    }
    return pdfJsLoadPromise;
}

async function extractPdfTextFromBytes(uint8Array) {
    const pdfjsLib = await ensurePdfJsLoaded();
    const doc = await pdfjsLib.getDocument({ data: uint8Array }).promise;
    const allLines = [];

    for (let pageNum = 1; pageNum <= doc.numPages; pageNum++) {
        const page = await doc.getPage(pageNum);
        const content = await page.getTextContent();
        const rows = [];

        content.items.forEach((item) => {
            const str = String(item.str || '').trim();
            if (!str) return;
            const x = item.transform[4];
            const y = item.transform[5];
            const w = item.width || 0;

            let row = rows.find((r) => Math.abs(r.y - y) <= 3.5);
            if (!row) {
                row = { y, cells: [] };
                rows.push(row);
            }
            row.cells.push({ x, w, str });
        });

        rows.sort((a, b) => b.y - a.y);
        rows.forEach((row) => {
            row.cells.sort((a, b) => a.x - b.x);
            let line = '';
            let prevEnd = null;
            row.cells.forEach((c) => {
                if (prevEnd !== null) {
                    const gap = c.x - prevEnd;
                    line += gap > 11 ? ' | ' : ' ';
                }
                line += c.str;
                prevEnd = c.x + c.w;
            });
            if (line.trim()) allLines.push(line.trim());
        });
    }
    return allLines.join('\n');
}

// ============================================================================
// EML / MIME / QUOTED-PRINTABLE / BASE64-ANHANG DECODER
// ============================================================================

function decodeQuotedPrintableUtf8(raw) {
    const unfolded = String(raw || '').replace(/=\r?\n/g, '');
    const bytes = [];
    for (let i = 0; i < unfolded.length; i++) {
        if (unfolded[i] === '=' && i + 2 < unfolded.length && /^[0-9A-Fa-f]{2}$/.test(unfolded.slice(i + 1, i + 3))) {
            bytes.push(parseInt(unfolded.slice(i + 1, i + 3), 16));
            i += 2;
        } else {
            const code = unfolded.charCodeAt(i);
            if (code <= 0xFF) bytes.push(code);
            else {
                const enc = new TextEncoder().encode(unfolded[i]);
                enc.forEach((b) => bytes.push(b));
            }
        }
    }
    try { return new TextDecoder('utf-8').decode(new Uint8Array(bytes)); }
    catch (e) { return unfolded; }
}

function base64ToUint8Array(b64) {
    const clean = String(b64 || '').replace(/[^A-Za-z0-9+/=]/g, '');
    const bin = atob(clean);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
}

function decodeRfc2047(val) {
    return String(val || '').replace(/=\?([^?]+)\?([QB])\?([^?]*)\?=/gi, (_, _cs, enc, data) => {
        if (enc.toUpperCase() === 'B') {
            try { return new TextDecoder('utf-8').decode(base64ToUint8Array(data)); } catch (e) { return data; }
        }
        return decodeQuotedPrintableUtf8(data.replace(/_/g, ' '));
    });
}

function parseMimePartRecursive(rawPart, out) {
    const splitIdx = rawPart.search(/\r?\n\r?\n/);
    if (splitIdx === -1) return;
    const rawHdrs = rawPart.slice(0, splitIdx).replace(/\r?\n[ \t]+/g, ' ');
    const body = rawPart.slice(splitIdx).replace(/^\r?\n\r?\n/, '');

    const getHdr = (name) => {
        const m = rawHdrs.match(new RegExp(`^${name}:\\s*(.+)$`, 'im'));
        return m ? decodeRfc2047(m[1].trim()) : '';
    };

    const ct = getHdr('Content-Type') || 'text/plain';
    const cte = (getHdr('Content-Transfer-Encoding') || '').toLowerCase();
    const disp = getHdr('Content-Disposition') || '';

    if (/^multipart\//i.test(ct)) {
        const bm = ct.match(/boundary=(?:"([^"]+)"|([^\s;]+))/i);
        if (!bm) return;
        const boundary = bm[1] || bm[2];
        const parts = body.split('--' + boundary);
        for (let i = 1; i < parts.length; i++) {
            const p = parts[i].trim();
            if (!p || p.startsWith('--')) continue;
            parseMimePartRecursive(p, out);
        }
        return;
    }

    if (/application\/pdf/i.test(ct) || /\.pdf\b/i.test(disp) || /\.pdf\b/i.test(ct)) {
        if (cte.includes('base64')) {
            try { out.pdfs.push(base64ToUint8Array(body)); } catch (e) {}
        }
        return;
    }

    let decoded = body;
    if (cte.includes('quoted-printable')) decoded = decodeQuotedPrintableUtf8(body);
    else if (cte.includes('base64')) {
        try { decoded = new TextDecoder('utf-8').decode(base64ToUint8Array(body)); } catch (e) {}
    }

    if (/text\/html/i.test(ct)) out.htmlParts.push(decoded);
    else if (/text\/plain/i.test(ct)) out.textParts.push(decoded);
}

function parseEmlRaw(rawText) {
    const splitIdx = rawText.search(/\r?\n\r?\n/);
    const rawHdrs = (splitIdx !== -1 ? rawText.slice(0, splitIdx) : rawText).replace(/\r?\n[ \t]+/g, ' ');
    const getTopHdr = (name) => {
        const m = rawHdrs.match(new RegExp(`^${name}:\\s*(.+)$`, 'im'));
        return m ? decodeRfc2047(m[1].trim()) : '';
    };

    const dateHdr = getTopHdr('Date');
    const parsedHdrDate = dateHdr ? new Date(dateHdr) : null;
    const headerDateIso = (parsedHdrDate && !isNaN(parsedHdrDate.getTime())) ? impFormatDateInput(parsedHdrDate) : '';

    const out = {
        subject: getTopHdr('Subject'),
        from: getTopHdr('From'),
        headerDateIso,
        htmlParts: [],
        textParts: [],
        pdfs: []
    };
    parseMimePartRecursive(rawText, out);
    return out;
}

// ============================================================================
// SPEZIALISIERTE PARSER (PAYPAL-HTML, PINBALL CENTER, PDF-TABELLEN, GENERISCH)
// ============================================================================

function parsePayPalHtmlDocument(htmlStr) {
    const doc = new DOMParser().parseFromString(htmlStr, 'text/html');
    const plainText = (doc.body ? (doc.body.innerText || doc.body.textContent || '') : '')
        .replace(/\u00A0/g, ' ')
        .replace(/[ \t]+/g, ' ');

    const rows = Array.from(doc.querySelectorAll('tr'));
    const rawItems = [];
    let subtotal = null, shipping = 0, discount = 0, total = null;
    let merchant = '', txDate = '', orderNo = '';

    rows.forEach((tr) => {
        if (tr.querySelector('tr')) return;
        const cells = Array.from(tr.children).filter((el) => el.tagName === 'TD' || el.tagName === 'TH');
        if (cells.length < 2) return;

        const c0 = (cells[0].innerText || cells[0].textContent || '').replace(/\u00A0/g, ' ').trim();
        const c1 = (cells[cells.length - 1].innerText || cells[cells.length - 1].textContent || '').replace(/\u00A0/g, ' ').trim();
        if (!c0 || !c1) return;

        if (/^händler$/i.test(c0)) { merchant = c1; return; }
        if (/^transaktionsdatum$/i.test(c0)) { txDate = impParseGermanDate(c1) || txDate; return; }
        if (/^bestellnummer$/i.test(c0)) { orderNo = c1; return; }
        if (/^zwischensumme$/i.test(c0)) { subtotal = impParseEuro(c1); return; }
        if (/^versand(?:kosten)?$/i.test(c0)) { shipping = impParseEuro(c1) || 0; return; }
        if (/^rabatt$/i.test(c0)) { discount = Math.abs(impParseEuro(c1) || 0); return; }
        if (/^gesamtbetrag$/i.test(c0)) { total = impParseEuro(c1); return; }

        const qtyM = c0.match(/Menge\s*:\s*(\d+)/i);
        const priceVal = impParseEuro(c1);
        if (qtyM && priceVal !== null) {
            const skuM = c0.match(/(?:Produkt-ID|Artikelnummer|Art\.?-?Nr\.?)\s*:\s*([^\n\r]+)/i);
            const titleSpan = cells[0].querySelector('[aria-label]');
            let name = titleSpan ? titleSpan.getAttribute('aria-label') : '';
            if (!name) name = c0.split(/\r?\n/)[0].replace(/Menge\s*:.*$/i, '').trim();
            rawItems.push({
                qty: parseInt(qtyM[1], 10) || 1,
                sku: skuM ? skuM[1].trim() : '',
                name: name.trim(),
                rawPrice: priceVal
            });
        }
    });

    if (!rawItems.length) return null;

    let pricesAreTotals = false;
    if (subtotal !== null && subtotal > 0) {
        const sumAsUnit = rawItems.reduce((acc, r) => acc + r.qty * r.rawPrice, 0);
        const sumAsLine = rawItems.reduce((acc, r) => acc + r.rawPrice, 0);
        if (Math.abs(sumAsLine - subtotal) < Math.abs(sumAsUnit - subtotal) - 0.05) pricesAreTotals = true;
    }

    const items = rawItems.map((r) => ({
        qty: r.qty,
        sku: r.sku,
        name: r.name,
        price: pricesAreTotals ? impRound2(r.rawPrice / r.qty) : impRound2(r.rawPrice)
    }));

    return {
        items,
        shopCode: impDetectShop(`${merchant}\n${plainText}`),
        orderDate: txDate || impDetectDate(plainText),
        orderNumber: orderNo || impDetectOrderNumber(plainText),
        shipping,
        discount,
        total,
        isNetto: false,
        rawText: plainText
    };
}

function parseInvoiceAndPlaintext(rawText, extraMeta = {}) {
    const text = String(rawText || '').replace(/\u00A0/g, ' ');
    const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);

    const rawItems = [];
    let shipping = 0;
    let discount = 0;
    let total = null;
    let nettoHint = false;

    if (/enthaltene\s+mwst|inkl\.?\s*(?:\d+\s*%\s*)?mwst|brutto\s*preis/i.test(text)) {
        nettoHint = false;
    } else if (/alle\s+preise\s+netto|nettopreise|einzelpreis\s+netto|e-?preis\s+netto/i.test(text)) {
        nettoHint = true;
    }

    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];

        // 0. Summen / Versand / Rabatt
        if (/versandkostenfrei/i.test(line)) { shipping = 0; continue; }
        const discM = line.match(/(?:rabatt|skonto|gutschein|nachlass)[^0-9-]*-?\s*([0-9.,]+)\s*(?:€|EUR)/i);
        if (discM) { discount = Math.abs(impParseEuro(discM[1]) || 0); continue; }
        const totM = line.match(/(?:rechnungsbetrag|gesamtkosten|gesamtsumme|gesamtbetrag|endbetrag)\s*(?:brutto)?\s*[:|]?\s*([0-9.,]+)\s*(?:€|EUR)/i);
        if (totM && !/netto/i.test(line)) { total = impParseEuro(totM[1]); continue; }

        // 1. Pinball Center: "3 x [15210] Schlagturmhalter ... - (3 x 6,49 € = 19,47 €)"
        const pcM = line.match(/^(\d+)\s*[x×]\s*\[([^\]]+)\]\s*(.+?)\s*(?:-\s*)?\(\s*\d+\s*[x×]\s*([0-9.,]+)\s*€\s*=\s*([0-9.,]+)\s*€\s*\)$/i);
        if (pcM) {
            const name = pcM[3].replace(/\s*-\s*$/, '').trim();
            const price = impParseEuro(pcM[4]);
            if (SHIPPING_LINE_RE.test(name)) shipping = impRound2(shipping + (impParseEuro(pcM[5]) || price || 0));
            else rawItems.push({ qty: parseInt(pcM[1], 10) || 1, sku: pcM[2].trim(), name, price });
            continue;
        }

        // 2. PDF-Tabellenzeile (Pinball Parts, PU-Parts, Freddy's etc.: pipe-/tab-getrennt mit >= 2 Euro-Beträgen)
        if (line.includes('|') || line.includes('\t')) {
            const prices = [...line.matchAll(/([0-9]+(?:\.[0-9]{3})*,[0-9]{2})\s*(?:€|EUR)/gi)].map((m) => impParseEuro(m[1]));
            if (prices.length >= 2 && !/^(?:gesamt|summe|zwischensumme|netto|brutto|mwst|ust|pos\.?\s*\|)/i.test(line)) {
                const lineTotal = prices[prices.length - 1];
                let unitPrice = prices[prices.length - 2];

                const beforePrices = line
                    .replace(/([0-9]+(?:\.[0-9]{3})*,[0-9]{2})\s*(?:€|EUR)/gi, '')
                    .replace(/\b(?:19|7|0)(?:[.,]0+)?\s*%/g, '')
                    .replace(/\|\s*\|/g, '|')
                    .trim();

                const cols = beforePrices.split(/\s*(?:\||\t)\s*/).map((s) => s.trim()).filter(Boolean);
                let qty = 1;
                let qtyExtracted = false;

                // Prüfe erst Pos-Nummer vorne (z. B. "1 | 01-5493 | Name | 10" oder "1 | 10 Stk. | ...")
                if (cols.length >= 3 && /^\d{1,3}\.?$/.test(cols[0])) {
                    const posCandidate = parseInt(cols[0], 10);
                    // Wenn hinten eine eigene Menge (z. B. "10" oder "10 Stk.") steht -> vorne ist Pos
                    const lastM = cols[cols.length - 1].match(/^(\d+)(?:\s*(?:stk\.?|stück|x|st\.?|set|pack|m))?$/i);
                    const secondM = cols[1].match(/^(\d+)(?:\s*(?:stk\.?|stück|x|st\.?|set|pack|m))$/i);
                    if (lastM) {
                        cols.shift(); // Pos weg
                        qty = parseInt(lastM[1], 10) || 1;
                        cols.pop();
                        qtyExtracted = true;
                    } else if (secondM) {
                        cols.shift(); // Pos weg
                        qty = parseInt(secondM[1], 10) || 1;
                        cols.shift();
                        qtyExtracted = true;
                    } else if (posCandidate > 0 && unitPrice > 0 && Math.abs(posCandidate * unitPrice - lineTotal) <= 0.05) {
                        // Vorne war gar keine Pos, sondern direkt die Menge!
                        qty = posCandidate;
                        cols.shift();
                        qtyExtracted = true;
                    } else {
                        cols.shift(); // Pos weg
                    }
                }

                // Falls Menge noch nicht gefunden, nach Spalte wie "10 Stk." oder rein numerischer Spalte suchen
                if (!qtyExtracted) {
                    const unitIdx = cols.findIndex((c) => /^(\d+)\s*(?:stk\.?|stück|st\.?|x|set|pack|m)$/i.test(c));
                    if (unitIdx !== -1) {
                        qty = parseInt(cols[unitIdx].match(/^(\d+)/)[1], 10) || 1;
                        cols.splice(unitIdx, 1);
                        qtyExtracted = true;
                    } else if (cols.length >= 2 && /^\d+$/.test(cols[cols.length - 1])) {
                        qty = parseInt(cols.pop(), 10) || 1;
                        qtyExtracted = true;
                    } else if (cols.length >= 2 && /^\d+$/.test(cols[0])) {
                        qty = parseInt(cols.shift(), 10) || 1;
                        qtyExtracted = true;
                    }
                }

                // Standalone-Einheiten wie "Stk." entfernen
                while (cols.length > 1 && /^(?:stk\.?|stück|st\.?|set|pack|m)$/i.test(cols[0])) cols.shift();
                while (cols.length > 1 && /^(?:stk\.?|stück|st\.?|set|pack|m)$/i.test(cols[cols.length - 1])) cols.pop();

                let sku = '', name = '';
                if (cols.length >= 2 && !/\s{2,}/.test(cols[0]) && cols[0].length <= 26 && /[0-9]/.test(cols[0])) {
                    sku = cols.shift();
                    name = cols.join(' ');
                } else {
                    name = cols.join(' ');
                }

                // Wenn Menge noch 1 war, aber lineTotal ein ganzzahliges Vielfaches von unitPrice ist, korrigieren
                if (!qtyExtracted && unitPrice > 0 && lineTotal > unitPrice) {
                    const est = Math.round(lineTotal / unitPrice);
                    if (est >= 2 && Math.abs(est * unitPrice - lineTotal) <= 0.05) qty = est;
                }
                if (qty > 0 && lineTotal !== null && unitPrice !== null && Math.abs(unitPrice * qty - lineTotal) > 0.05) {
                    unitPrice = impRound2(lineTotal / qty);
                }

                if (SHIPPING_LINE_RE.test(name)) {
                    shipping = impRound2(shipping + (lineTotal || unitPrice || 0));
                } else if (name && !/^(?:zwischensumme|gesamtkosten|rechnungsbetrag|mwst)/i.test(name)) {
                    rawItems.push({ qty, sku, name, price: unitPrice });
                }
                continue;
            }
        }

        // 3. Eigenständige Versandkostenzeile
        const shipM = line.match(/(?:zzgl\.?\s*)?(?:versandkosten|versand|porto|mindermengenzuschlag)[^0-9]*([0-9.,]+)\s*(?:€|EUR)/i);
        if (shipM && !/gesamt|summe/i.test(line)) {
            shipping = impParseEuro(shipM[1]) || shipping;
            continue;
        }

        // 4. Kopierter PayPal-Klartext (Mehrzeiler)
        if (i + 1 < lines.length && /^Menge\s*:\s*(\d+)/i.test(lines[i + 1])) {
            const qty = parseInt(lines[i + 1].match(/^Menge\s*:\s*(\d+)/i)[1], 10) || 1;
            let sku = '', price = null, advance = 1;
            for (let k = i + 2; k <= Math.min(lines.length - 1, i + 4); k++) {
                const l = lines[k];
                const sm = l.match(/(?:Produkt-ID|Artikelnummer)\s*:\s*(.+)/i);
                if (sm) { sku = sm[1].trim(); advance = k - i; continue; }
                const pm = l.match(/^([0-9.,]+)\s*€$/);
                if (pm) { price = impParseEuro(pm[1]); advance = k - i; break; }
                if (/^Menge\s*:/i.test(l)) break;
            }
            if (!SHIPPING_LINE_RE.test(line)) rawItems.push({ qty, sku, name: line, price });
            i += advance;
            continue;
        }

        // 5. Generisch: "Menge x Bezeichnung ... Preis €"
        const genM = line.match(/^(\d+)\s*[x×]\s+(.+?)(?:\s+([0-9]+[.,][0-9]{2})\s*(?:€|EUR))?$/i);
        if (genM && !/^---+/.test(line)) {
            const name = genM[2].replace(/\s*-\s*$/, '').trim();
            const price = genM[3] ? impParseEuro(genM[3]) : null;
            if (SHIPPING_LINE_RE.test(name)) shipping = impRound2(shipping + (price || 0));
            else rawItems.push({ qty: parseInt(genM[1], 10) || 1, sku: '', name, price });
            continue;
        }

        // 6. Semikolon-CSV
        if (line.includes(';')) {
            const sep = line.split(';').map((s) => s.trim());
            if (sep.length >= 2 && /^\d+$/.test(sep[0])) {
                const name = sep.length >= 4 ? sep[2] : sep[1];
                const price = impParseEuro(sep[sep.length - 1]);
                if (SHIPPING_LINE_RE.test(name)) shipping = impRound2(shipping + (price || 0));
                else rawItems.push({ qty: parseInt(sep[0], 10) || 1, sku: sep.length >= 4 ? sep[1] : '', name, price });
            }
        }
    }

    // Mathematische Netto-Gegenprüfung falls Rechnungsbetrag bekannt
    if (!nettoHint && total !== null && rawItems.length > 0) {
        const sub = rawItems.reduce((acc, r) => acc + (r.price || 0) * r.qty, 0);
        const asBrutto = Math.abs((sub + shipping - discount) - total);
        const asNetto = Math.abs(((sub + shipping - discount) * 1.19) - total);
        if (asNetto < 0.25 && asBrutto > 1.0) nettoHint = true;
    }

    return {
        items: rawItems,
        shopCode: extraMeta.shopCode || impDetectShop(text),
        orderDate: extraMeta.orderDate || impDetectDate(text, extraMeta.headerDateIso || ''),
        orderNumber: extraMeta.orderNumber || impDetectOrderNumber(text),
        shipping: impRound2(shipping),
        discount: impRound2(discount),
        total,
        isNetto: nettoHint,
        rawText: text
    };
}

// ============================================================================
// MULTI-RECHNUNGS-QUEUE & DATEI-HANDLING (.pdf, .eml, .html, .txt)
// ============================================================================

function buildInvoiceEntry(res, label) {
    const shopCode = res.shopCode || 'XX';
    const items = (res.items || []).map((r) => impBuildItemObj(r, shopCode));
    const entry = {
        id: `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        label: label || 'Bestellung',
        rawText: res.rawText || '',
        shopCode,
        orderDate: res.orderDate || impFormatDateInput(new Date()),
        orderNumber: res.orderNumber || '',
        shipping: impRound2(res.shipping || 0),
        discount: impRound2(res.discount || 0),
        total: (res.total !== null && res.total !== undefined && !isNaN(res.total)) ? impRound2(res.total) : null,
        isNetto: false,
        items
    };
    if (res.isNetto) {
        entry.isNetto = true;
        entry.items.forEach((it) => { if (it.price !== null) it.price = impRound2(it.price * 1.19); });
    }
    return entry;
}

function addEntryToImportQueue(entry) {
    // Gleiche Shop + Bestellnr. innerhalb derselben Queue zusammenführen (z. B. EML + PDF derselben Bestellung)
    if (entry.orderNumber) {
        const dupIdx = importQueue.findIndex(
            (q) => q.shopCode === entry.shopCode && q.orderNumber.toLowerCase() === entry.orderNumber.toLowerCase()
        );
        if (dupIdx !== -1) {
            if (entry.items.length > importQueue[dupIdx].items.length) {
                importQueue[dupIdx] = entry;
            }
            return dupIdx;
        }
    }
    importQueue.push(entry);
    return importQueue.length - 1;
}

function syncActiveImportMetaFromDom() {
    const cur = getActiveImport();
    if (!cur) return;
    cur.shopCode = document.getElementById('imp-shop')?.value || cur.shopCode;
    cur.orderDate = document.getElementById('imp-date')?.value || cur.orderDate;
    cur.orderNumber = (document.getElementById('imp-order-no')?.value || '').trim();
    cur.shipping = Math.max(0, parseFloat(document.getElementById('imp-shipping')?.value || '0') || 0);
    cur.discount = Math.max(0, parseFloat(document.getElementById('imp-discount')?.value || '0') || 0);
    const manRaw = (document.getElementById('imp-total')?.value || '').trim();
    cur.total = manRaw !== '' ? impRound2(parseFloat(manRaw)) : null;
}

function loadActiveImportIntoDom() {
    const cur = getActiveImport();
    if (!cur) {
        parsedImportItems = [];
        document.getElementById('imp-preview-wrap').classList.add('hidden');
        return;
    }
    parsedImportItems = cur.items;
    fillShopSelect(document.getElementById('imp-shop'), cur.shopCode || 'XX', true);
    document.getElementById('imp-date').value = cur.orderDate || impFormatDateInput(new Date());
    document.getElementById('imp-order-no').value = cur.orderNumber || '';
    document.getElementById('imp-shipping').value = String(cur.shipping || 0);
    document.getElementById('imp-discount').value = String(cur.discount || 0);
    document.getElementById('imp-total').value = (cur.total !== null && cur.total !== undefined) ? String(cur.total) : '';
    document.getElementById('imp-is-netto').checked = cur.isNetto === true;
    document.getElementById('imp-raw').value = cur.rawText || '';

    document.getElementById('imp-preview-wrap').classList.remove('hidden');
    renderImportQueueBar();
    refreshImportWarnings();
    renderImportPreview();
}

function switchImportInvoice(idx) {
    syncActiveImportMetaFromDom();
    if (idx >= 0 && idx < importQueue.length) {
        activeImportIdx = idx;
        loadActiveImportIntoDom();
    }
}

function removeImportInvoice(idx, event) {
    if (event) event.stopPropagation();
    syncActiveImportMetaFromDom();
    importQueue.splice(idx, 1);
    if (activeImportIdx >= importQueue.length) activeImportIdx = Math.max(0, importQueue.length - 1);
    loadActiveImportIntoDom();
}

function clearImportQueue() {
    importQueue = [];
    activeImportIdx = 0;
    parsedImportItems = [];
    document.getElementById('imp-raw').value = '';
    document.getElementById('imp-file-status').classList.add('hidden');
    document.getElementById('imp-preview-wrap').classList.add('hidden');
}

function renderImportQueueBar() {
    let bar = document.getElementById('imp-queue-bar');
    const warnBox = document.getElementById('imp-warnings-box');
    if (!bar && warnBox) {
        bar = document.createElement('div');
        bar.id = 'imp-queue-bar';
        warnBox.parentNode.insertBefore(bar, warnBox);
    }
    if (!bar) return;

    if (importQueue.length <= 1) {
        bar.className = 'hidden';
        bar.innerHTML = '';
        return;
    }

    bar.className = '';
    bar.style.cssText = 'display:flex; gap:6px; flex-wrap:wrap; align-items:center; margin-bottom:10px; padding:8px 10px; background:rgba(212,175,55,0.08); border:1px solid var(--gold-b); border-radius:6px;';

    const tabsHtml = importQueue.map((inv, idx) => {
        const active = idx === activeImportIdx;
        const selCnt = inv.items.filter((x) => x.selected).length;
        const tag = `${inv.shopCode}${inv.orderNumber ? ` #${inv.orderNumber}` : ''}`;
        return `
            <button type="button" class="subtab-btn ${active ? 'active' : ''}" style="display:inline-flex; align-items:center; gap:6px;" onclick="switchImportInvoice(${idx})">
                <span>📄 ${idx + 1}. ${escHtml(tag)} (${selCnt})</span>
                <span onclick="removeImportInvoice(${idx}, event)" style="color:#ff7b72; font-weight:900; padding:0 2px;" title="Rechnung entfernen">×</span>
            </button>`;
    }).join('');

    bar.innerHTML = `<strong style="font-size:12px; color:var(--gold-l); margin-right:4px;">${importQueue.length} Rechnungen:</strong>`
        + tabsHtml
        + `<button type="button" class="btn-switch" style="margin-left:auto; padding:4px 9px; font-size:11px;" onclick="clearImportQueue()">Alle leeren</button>`;
}

function openImportModal() {
    importQueue = [];
    activeImportIdx = 0;
    parsedImportItems = [];
    fillShopSelect(document.getElementById('imp-shop'), 'PC', true);
    document.getElementById('imp-no-qty').checked = false;
    document.getElementById('imp-is-netto').checked = false;
    document.getElementById('imp-raw').value = '';
    document.getElementById('imp-file-input').value = '';
    document.getElementById('imp-file-status').classList.add('hidden');
    document.getElementById('imp-preview-wrap').classList.add('hidden');

    const dateInp = document.getElementById('imp-date');
    if (dateInp && !dateInp.dataset.boundSync) {
        dateInp.dataset.boundSync = '1';
        dateInp.addEventListener('change', () => syncActiveImportMetaFromDom());
    }
    document.getElementById('modal-import').classList.remove('hidden');
}

function closeImportModal() {
    document.getElementById('modal-import').classList.add('hidden');
}

function handleImportFileDrop(event) {
    event.preventDefault();
    document.getElementById('imp-dropzone')?.classList.remove('drag-over');
    if (event.dataTransfer?.files?.length) handleImportFileInput(event.dataTransfer.files);
}

async function parseSingleFileToResult(file) {
    const lower = file.name.toLowerCase();
    const fallbackMeta = { shopCode: null, orderDate: '', orderNumber: '', headerDateIso: '' };

    if (lower.endsWith('.pdf') || file.type === 'application/pdf') {
        const bytes = new Uint8Array(await file.arrayBuffer());
        const pdfText = await extractPdfTextFromBytes(bytes);
        return parseInvoiceAndPlaintext(pdfText, fallbackMeta);
    }

    if (lower.endsWith('.eml') || file.type === 'message/rfc822') {
        const emlRaw = await file.text();
        const eml = parseEmlRaw(emlRaw);
        fallbackMeta.shopCode = impDetectShop(`${eml.subject}\n${eml.from}`);
        fallbackMeta.headerDateIso = eml.headerDateIso;

        let best = null;
        for (const pdfBytes of eml.pdfs) {
            const pdfText = await extractPdfTextFromBytes(pdfBytes);
            const res = parseInvoiceAndPlaintext(pdfText, fallbackMeta);
            if (!best || res.items.length > best.items.length) best = res;
        }
        for (const html of eml.htmlParts) {
            const ppRes = parsePayPalHtmlDocument(html);
            if (ppRes && ppRes.items.length) {
                if (!best || ppRes.items.length > best.items.length) best = ppRes;
            } else {
                const doc = new DOMParser().parseFromString(html, 'text/html');
                const txt = (doc.body ? (doc.body.innerText || doc.body.textContent || '') : '').replace(/\u00A0/g, ' ');
                const res = parseInvoiceAndPlaintext(txt, fallbackMeta);
                if (!best || res.items.length > best.items.length) best = res;
            }
        }
        for (const txt of eml.textParts) {
            const res = parseInvoiceAndPlaintext(txt, fallbackMeta);
            if (!best || res.items.length > best.items.length) best = res;
        }
        if (best) {
            if (!best.shopCode && fallbackMeta.shopCode) best.shopCode = fallbackMeta.shopCode;
            if (!best.orderDate && fallbackMeta.headerDateIso) best.orderDate = fallbackMeta.headerDateIso;
        }
        return best;
    }

    if (lower.endsWith('.html') || lower.endsWith('.htm')) {
        const html = await file.text();
        const ppRes = parsePayPalHtmlDocument(html);
        if (ppRes && ppRes.items.length) return ppRes;
        const doc = new DOMParser().parseFromString(html, 'text/html');
        return parseInvoiceAndPlaintext(doc.body ? (doc.body.innerText || doc.body.textContent || '') : '', fallbackMeta);
    }

    return parseInvoiceAndPlaintext(await file.text(), fallbackMeta);
}

async function handleImportFileInput(fileList) {
    const files = Array.from(fileList || []);
    if (!files.length) return;

    syncActiveImportMetaFromDom();
    const statusEl = document.getElementById('imp-file-status');
    statusEl.classList.remove('hidden');
    statusEl.style.color = 'var(--gold-l)';
    statusEl.innerText = `⏳ Lese ${files.length} Datei${files.length === 1 ? '' : 'en'}...`;

    let addedCount = 0;
    let totalItems = 0;
    const failedFiles = [];
    let lastAddedIdx = activeImportIdx;

    try {
        for (const file of files) {
            const res = await parseSingleFileToResult(file);
            if (res && res.items && res.items.length > 0) {
                const entry = buildInvoiceEntry(res, file.name);
                lastAddedIdx = addEntryToImportQueue(entry);
                addedCount++;
                totalItems += entry.items.length;
            } else {
                failedFiles.push(file.name);
                if (res && res.rawText && importQueue.length === 0) {
                    document.getElementById('imp-raw').value = res.rawText;
                }
            }
        }

        if (addedCount > 0) {
            activeImportIdx = lastAddedIdx;
            loadActiveImportIntoDom();
            statusEl.style.color = failedFiles.length ? 'var(--yellow-h)' : '#7ee787';
            statusEl.innerText = `✓ ${addedCount} Rechnung${addedCount === 1 ? '' : 'en'} erkannt (${totalItems} Positionen)`
                + (failedFiles.length ? ` • ⚠️ Ohne Artikelzeilen: ${failedFiles.join(', ')}` : '.');
        } else {
            statusEl.style.color = '#ff7b72';
            statusEl.innerText = `⚠️ Keine Artikelzeilen erkannt in: ${failedFiles.join(', ')} (Text unten ggf. prüfen).`;
        }
    } catch (err) {
        statusEl.style.color = '#ff7b72';
        statusEl.innerText = `Fehler beim Lesen: ${err.message}`;
    } finally {
        document.getElementById('imp-file-input').value = '';
    }
}

function parseImportText() {
    const raw = document.getElementById('imp-raw').value || '';
    if (!raw.trim()) { showActionToast('Bitte zuerst eine Datei auswählen oder Text einfügen.', 'error'); return; }

    let res = null;
    if (/^Received:|^Delivered-To:|^MIME-Version:/m.test(raw)) {
        const eml = parseEmlRaw(raw);
        for (const html of eml.htmlParts) {
            const pp = parsePayPalHtmlDocument(html);
            if (pp && pp.items.length) { res = pp; break; }
        }
        if (!res && eml.textParts.length) {
            res = parseInvoiceAndPlaintext(eml.textParts.join('\n'), {
                shopCode: impDetectShop(`${eml.subject}\n${eml.from}`),
                headerDateIso: eml.headerDateIso
            });
        }
    } else if (/<html|<table/i.test(raw)) {
        res = parsePayPalHtmlDocument(raw);
    }

    if (!res) res = parseInvoiceAndPlaintext(raw);
    if (!res || !res.items.length) {
        showActionToast('Keine Artikelzeilen erkannt. Format prüfen.', 'error');
        return;
    }

    const entry = buildInvoiceEntry(res, 'Eingefügter Text');
    if (importQueue.length <= 1) {
        importQueue = [entry];
        activeImportIdx = 0;
    } else {
        importQueue[activeImportIdx] = entry;
    }
    loadActiveImportIntoDom();
}

// ============================================================================
// VORSCHAU, WARNUNGEN, NETTO/BRUTTO, PACKUNGS-RECHNER & 3-WEGE-BUNDLES
// ============================================================================

function rematchImportCatalog() {
    syncActiveImportMetaFromDom();
    const cur = getActiveImport();
    if (!cur) return;
    cur.items.forEach((it) => {
        if (!it.matchPartId) it.matchPartId = impMatchExistingPart(it, cur.shopCode);
    });
    renderImportQueueBar();
    refreshImportWarnings();
    renderImportPreview();
}

function onImportModeChanged() {
    if (importQueue.length > 0) renderImportPreview();
}

function toggleImportNettoPrices() {
    const cur = getActiveImport(); if (!cur) return;
    const wantBruttoConv = document.getElementById('imp-is-netto').checked;
    if (wantBruttoConv === cur.isNetto) return;
    const factor = wantBruttoConv ? 1.19 : (1 / 1.19);
    cur.items.forEach((it) => { if (it.price !== null) it.price = impRound2(it.price * factor); });
    cur.isNetto = wantBruttoConv;
    renderImportPreview();
}

function refreshImportWarnings() {
    syncActiveImportMetaFromDom();
    renderImportQueueBar();
    const box = document.getElementById('imp-warnings-box');
    const cur = getActiveImport();
    if (!cur || !box) return;

    const shop = getShop(cur.shopCode);
    const warnings = [];

    if (cur.orderNumber) {
        const dup = partsBatchesDB.find((b) =>
            (b.orderNumber && b.orderNumber.toLowerCase() === cur.orderNumber.toLowerCase())
            || (b.notes && b.notes.toLowerCase().includes(cur.orderNumber.toLowerCase()))
        );
        if (dup) {
            warnings.push(`<div class="quality-danger-banner"><strong>⚠️ Duplikat-Warnung:</strong> Bestell-/Rechnungsnummer <code>${escHtml(cur.orderNumber)}</code> existiert bereits (Bestellung #${dup.id}, ${escHtml(dup.shopName)}).</div>`);
        }
    }

    const openOrdered = partsOrdersDB.filter((o) => o.status === 'bestellt' && (o.shopCode === cur.shopCode || o.shopName === shop.name));
    if (openOrdered.length > 0) {
        warnings.push(`<div class="quality-warn-banner"><strong>ℹ️ Hinweis:</strong> Für <strong>${escHtml(shop.name)}</strong> stehen bereits <strong>${openOrdered.length} Position(en)</strong> unter <em>Bestellt</em>.</div>`);
    }

    box.innerHTML = warnings.join('');
}

function renderImportSummary() {
    syncActiveImportMetaFromDom();
    const cur = getActiveImport();
    if (!cur) return;

    const chosen = cur.items.filter((it) => it.selected);
    const itemsSum = impRound2(chosen.reduce((acc, it) => acc + (it.price !== null ? it.price * it.qty : 0), 0));
    const calc = impRound2(itemsSum + cur.shipping - cur.discount);
    const diff = cur.total !== null ? impRound2(cur.total - calc) : 0;

    document.getElementById('imp-meta-summary').innerHTML = `
        <strong>${chosen.length} / ${cur.items.length}</strong> Artikel
        • Artikelwert: <strong>${formatEuro(itemsSum)}</strong>
        • Berechnet: <strong style="color:var(--gold-l);">${formatEuro(calc)}</strong>
        ${Math.abs(diff) >= 0.05 ? ` <span style="color:var(--yellow-h);">(Diff. zu Rechnungsbetrag: ${diff > 0 ? '+' : ''}${formatEuro(diff)})</span>` : ''}`;

    const runBtn = document.getElementById('imp-run-btn');
    if (runBtn && !runBtn.disabled) {
        const totalSelectedAll = importQueue.reduce((acc, q) => acc + q.items.filter((x) => x.selected && x.name.trim()).length, 0);
        runBtn.innerText = importQueue.length > 1
            ? `✓ Alle ${importQueue.length} Rechnungen importieren (${totalSelectedAll} Positionen)`
            : `✓ Import durchführen (${chosen.length} Positionen)`;
    }
}

function unpackImportPack(idx) {
    const it = parsedImportItems[idx]; if (!it) return;
    const raw = prompt(`Wie viele Einzelteile sind in 1 Packung „${it.name}“? (Aktuell ${it.qty}× à ${it.price !== null ? formatEuro(it.price) : '?'})`, '10');
    if (raw === null) return;
    const factor = parseInt(raw, 10);
    if (isNaN(factor) || factor < 2) return;
    it.qty = it.qty * factor;
    if (it.price !== null) it.price = impRound2(it.price / factor);
    renderImportPreview();
}

function setImportDestMode(idx, mode) {
    const it = parsedImportItems[idx]; if (!it) return;
    it.destMode = mode;
    if (mode === 'split' && it.splitParts.length === 0) {
        it.splitParts.push({ name: '', qty: 1, matchPartId: null, dimensions: '' });
    }
    renderImportPreview();
}

function addSplitSubItem(idx) {
    const it = parsedImportItems[idx]; if (!it) return;
    it.splitParts.push({ name: '', qty: 1, matchPartId: null, dimensions: '' });
    renderImportPreview();
}

function removeSplitSubItem(idx, subIdx) {
    const it = parsedImportItems[idx]; if (!it) return;
    it.splitParts.splice(subIdx, 1);
    renderImportPreview();
}

function renderImportPreview() {
    if (typeof fillCompatGroupsDatalist === 'function') fillCompatGroupsDatalist();
    const cur = getActiveImport();
    if (!cur) return;
    parsedImportItems = cur.items;

    const noQty = document.getElementById('imp-no-qty').checked;
    document.getElementById('imp-mode-extra').classList.toggle('hidden', noQty);
    renderImportQueueBar();
    renderImportSummary();

    const existingOpts = '<option value="">+ Neues 5-stelliges Teil</option>'
        + partsCatalogDB.map((c) => `<option value="${c.id}">${escHtml(c.pnpCode)} — ${escHtml(c.partName.substring(0, 42))}${c.material ? ` (${escHtml(c.material)})` : ''}</option>`).join('');
    const flipperOpts = '<option value="">-- Flipper wählen --</option>'
        + sortedPinballs().map((p) => `<option value="${p.id}">${escHtml(p.name)}</option>`).join('');

    document.getElementById('imp-rows-box').innerHTML = parsedImportItems.map((it, idx) => {
        const mode = noQty ? 'lager' : it.destMode;
        const selMatchHtml = existingOpts.replace(`value="${it.matchPartId || ''}"`, `value="${it.matchPartId || ''}" selected`);
        const selPinHtml = flipperOpts.replace(`value="${it.flipperId || ''}"`, `value="${it.flipperId || ''}" selected`);

        let extraBox = '';
        if (!noQty && mode === 'direct') {
            extraBox = `
                <div class="import-bundle-box" style="display:flex; gap:8px; align-items:center; flex-wrap:wrap;">
                    <span style="font-size:12px; color:#79c0ff; font-weight:700;">🔧 Direkt verbaut an:</span>
                    <select onchange="parsedImportItems[${idx}].flipperId=this.value?Number(this.value):null" style="flex:1; min-width:180px; margin:0; padding:4px 7px; font-size:12px;">
                        ${selPinHtml}
                    </select>
                    <span style="font-size:11px; color:var(--muted);">(keine Regal-Tüte, direkt in Flipper-Ausgaben)</span>
                </div>`;
        } else if (!noQty && mode === 'split') {
            const subRows = it.splitParts.map((sp, sIdx) => {
                const subMatch = existingOpts.replace(`value="${sp.matchPartId || ''}"`, `value="${sp.matchPartId || ''}" selected`);
                return `
                    <div style="display:flex; gap:6px; flex-wrap:wrap; align-items:center; margin-bottom:5px;">
                        <input type="number" min="1" value="${sp.qty}" onchange="parsedImportItems[${idx}].splitParts[${sIdx}].qty=Math.max(1,parseInt(this.value,10)||1)" style="width:58px; margin:0; padding:4px 6px; font-size:12px;">
                        <select onchange="parsedImportItems[${idx}].splitParts[${sIdx}].matchPartId=this.value?Number(this.value):null" style="flex:1; min-width:150px; margin:0; padding:4px 6px; font-size:12px;">${subMatch}</select>
                        <input type="text" value="${escHtml(sp.name)}" placeholder="oder neuer Teilename..." onchange="parsedImportItems[${idx}].splitParts[${sIdx}].name=this.value" style="flex:1.2; min-width:140px; margin:0; padding:4px 6px; font-size:12px;">
                        <button type="button" class="btn-report" style="padding:3px 7px; font-size:11px;" onclick="removeSplitSubItem(${idx}, ${sIdx})">✕</button>
                    </div>`;
            }).join('');

            extraBox = `
                <div class="import-bundle-box">
                    <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:6px;">
                        <span style="font-size:12px; color:#79c0ff; font-weight:700;">📂 In Einzelteile aufteilen (leer = als „Noch einzusortieren“ im Lager-Topf):</span>
                        <button type="button" class="btn-switch" style="padding:3px 8px; font-size:11px;" onclick="addSplitSubItem(${idx})">+ Einzelteil</button>
                    </div>
                    ${subRows}
                </div>`;
        }

        const matCompatRow = mode === 'lager' ? `
            <div style="display:flex; gap:6px; flex-wrap:wrap; align-items:center; margin-top:5px;">
                <input type="text" list="materials-datalist" value="${escHtml(it.material || '')}" placeholder="Material (Gummi/Silikon...)" onchange="parsedImportItems[${idx}].material=this.value" style="width:145px; margin:0; padding:4px 6px; font-size:11px;">
                <input type="text" list="compat-groups-datalist" value="${escHtml(it.compatGroup || '')}" placeholder="Kompat.-Gruppe (z. B. Ring 2 1/2&quot;)" onchange="parsedImportItems[${idx}].compatGroup=this.value" style="flex:1; min-width:165px; margin:0; padding:4px 6px; font-size:11px;">
                ${it.oemNumbers ? `<span class="oem-pill">OEM: ${escHtml(it.oemNumbers)}</span>` : ''}
                ${it.dimensions ? `<span class="perm-tag-pill" style="font-size:11px; margin:0;">📏 ${escHtml(it.dimensions)}</span>` : ''}
            </div>` : ((it.oemNumbers || it.dimensions) ? `
            <div style="display:flex; gap:5px; flex-wrap:wrap; margin-top:4px;">
                ${it.oemNumbers ? `<span class="oem-pill">OEM: ${escHtml(it.oemNumbers)}</span>` : ''}
                ${it.dimensions ? `<span class="perm-tag-pill" style="font-size:11px; margin:0;">📏 ${escHtml(it.dimensions)}</span>` : ''}
            </div>` : '');

        return `
            <div class="bag-variant-row" style="align-items:flex-start; ${it.selected ? '' : 'opacity:0.45;'}">
                <input type="checkbox" ${it.selected ? 'checked' : ''} onchange="parsedImportItems[${idx}].selected=this.checked; renderImportPreview();" style="width:17px; height:17px; margin-top:4px;">
                <div style="flex:1; min-width:240px;">
                    <div style="display:flex; gap:6px; flex-wrap:wrap; margin-bottom:5px;">
                        <input type="text" value="${escHtml(it.name)}" onchange="parsedImportItems[${idx}].name=this.value" style="flex:2.2; min-width:180px; margin:0; padding:5px 7px; font-size:12px;">
                        <input type="text" value="${escHtml(it.sku)}" placeholder="SKU" onchange="parsedImportItems[${idx}].sku=this.value" style="width:92px; margin:0; padding:5px 7px; font-size:12px;">
                        <input type="number" min="1" value="${it.qty}" onchange="parsedImportItems[${idx}].qty=Math.max(1,parseInt(this.value,10)||1); renderImportSummary();" style="width:60px; margin:0; padding:5px 7px; font-size:12px;" ${noQty ? 'disabled' : ''}>
                        <input type="number" step="0.01" min="0" value="${it.price ?? ''}" placeholder="€" onchange="parsedImportItems[${idx}].price=this.value===''?null:parseFloat(this.value); renderImportSummary();" style="width:74px; margin:0; padding:5px 7px; font-size:12px;">
                        ${!noQty ? `<button type="button" class="btn-switch" style="padding:4px 7px; font-size:11px;" onclick="unpackImportPack(${idx})" title="Packung in Einzelstücke umrechnen">÷ Pack</button>` : ''}
                    </div>
                    <div style="display:flex; gap:6px; flex-wrap:wrap; align-items:center;">
                        ${!noQty ? `
                            <select onchange="setImportDestMode(${idx}, this.value)" style="width:165px; margin:0; padding:4px 6px; font-size:12px;">
                                <option value="lager" ${mode === 'lager' ? 'selected' : ''}>📦 Ins Lager (Tüte)</option>
                                <option value="direct" ${mode === 'direct' ? 'selected' : ''}>🔧 Direkt verbaut</option>
                                <option value="split" ${mode === 'split' ? 'selected' : ''}>📂 Aufteilen (Set)</option>
                            </select>` : ''}
                        ${mode === 'lager' ? `
                            <select onchange="parsedImportItems[${idx}].matchPartId=this.value?Number(this.value):null" style="flex:1.2; min-width:170px; margin:0; padding:4px 6px; font-size:12px;">
                                ${selMatchHtml}
                            </select>
                            <select onchange="parsedImportItems[${idx}].quality=parseInt(this.value,10)||0" style="width:96px; margin:0; padding:4px 6px; font-size:12px;">
                                <option value="1" ${it.quality === 1 ? 'selected' : ''}>+ Gut</option>
                                <option value="0" ${it.quality === 0 ? 'selected' : ''}>Neutral</option>
                                <option value="-1" ${it.quality === -1 ? 'selected' : ''}>− Schlecht</option>
                            </select>
                            <label style="display:inline-flex; align-items:center; gap:4px; font-size:11px; color:var(--muted); cursor:pointer;">
                                <input type="checkbox" ${it.isBundle ? 'checked' : ''} onchange="parsedImportItems[${idx}].isBundle=this.checked" style="width:14px; height:14px; margin:0;"> Kit
                            </label>` : ''}
                    </div>
                    ${matCompatRow}
                    ${extraBox}
                </div>
            </div>`;
    }).join('');
}

// ============================================================================
// IMPORT AUSFÜHREN (ALLE RECHNUNGEN IN DER QUEUE, CHRONOLOGISCH, MIT CROSS-MATCHING)
// ============================================================================

async function upsertVariantForImport(partId, shopCode, sku, price, addQty, quality) {
    const { data: exVar } = await db.from('parts_variants')
        .select('*').eq('part_id', partId).eq('shop_code', shopCode).maybeSingle();

    if (exVar) {
        const nextStock = Number(exVar.stock_qty || 0) + Math.max(0, addQty);
        const upd = { stock_qty: nextStock, quality };
        if (sku) upd.shop_sku = sku;
        if (price !== null && price !== undefined) upd.price = price;
        const { error } = await db.from('parts_variants').update(upd).eq('id', exVar.id);
        if (error) throw error;

        const loc = partsVariantsDB.find((v) => v.id === Number(exVar.id));
        if (loc) {
            loc.stockQty = nextStock;
            if (sku) loc.shopSku = sku;
            if (price !== null && price !== undefined) loc.price = price;
        }
        return exVar.id;
    }

    const { data: created, error } = await db.from('parts_variants').insert([{
        part_id: partId, shop_code: shopCode, shop_sku: sku || '',
        price: (price !== null && price !== undefined) ? price : null,
        stock_qty: Math.max(0, addQty), quality
    }]).select().single();
    if (error) throw error;

    partsVariantsDB.push({
        id: Number(created.id), partId: Number(partId), shopCode,
        shopSku: sku || '', shopUrl: '', price: created.price !== null ? Number(created.price) : null,
        stockQty: Number(created.stock_qty || 0), quality: Number(created.quality || 0),
        outOfStock: false, notes: ''
    });
    return created.id;
}

async function importSingleInvoiceEntry(inv, opts) {
    const chosen = inv.items.filter((it) => it.selected && it.name.trim());
    if (!chosen.length) return 0;

    const shopCode = inv.shopCode || 'XX';
    const shop = getShop(shopCode);
    const orderIso = inv.orderDate ? `${inv.orderDate}T12:00:00.000Z` : new Date().toISOString();

    let batchId = null;
    if (opts.logBatch) {
        const { data: b, error: bErr } = await db.from('parts_order_batches').insert([{
            shop_name: shop.name,
            shipping_cost: inv.shipping || 0,
            discount_amount: inv.discount || 0,
            final_batch_total: inv.total,
            order_number: inv.orderNumber || '',
            order_date: orderIso,
            notes: inv.orderNumber ? `Import ${shop.code} #${inv.orderNumber}` : `Import (${shop.code})`,
            created_by: opts.creator
        }]).select().single();
        if (bErr) throw bErr;
        batchId = b.id;
    }

    for (const it of chosen) {
        const mode = opts.noQty ? 'lager' : it.destMode;
        const lineTotal = it.price !== null ? impRound2(it.price * it.qty) : null;

        if (mode === 'direct') {
            if (opts.logBatch) {
                const { error } = await db.from('parts_orders').insert([{
                    part_id: it.matchPartId || null, variant_id: null, flipper_id: it.flipperId || null, report_id: null,
                    part_name: it.name.trim(), quantity: it.qty, unit_price: it.price, final_line_total: lineTotal,
                    shop_code: shopCode, shop_name: shop.name, status: 'geliefert', batch_id: batchId,
                    ordered_at: orderIso, delivered_at: orderIso,
                    notes: it.flipperId ? 'Direkt verbaut (Import)' : 'Importiert', created_by: opts.creator
                }]);
                if (error) throw error;
            }
            continue;
        }

        if (mode === 'split') {
            const validSubs = (it.splitParts || []).filter((s) => s.matchPartId || (s.name && s.name.trim()));
            const totalSubQty = validSubs.reduce((acc, s) => acc + Math.max(1, s.qty || 1), 0);
            const approxUnit = (lineTotal !== null && totalSubQty > 0) ? impRound2(lineTotal / totalSubQty) : null;

            for (const sub of validSubs) {
                let subPartId = sub.matchPartId;
                if (!subPartId) {
                    const subOem = impExtractOemNumbers(sub.name);
                    const subDim = impExtractDimensions(sub.name);
                    const subMat = impDetectMaterial(sub.name) || it.material || '';
                    const subCompat = impSuggestCompatGroup(sub.name, subDim, subOem);
                    const { data: np, error: npErr } = await db.from('parts_catalog').insert([{
                        part_name: sub.name.trim(), dimensions: subDim, oem_numbers: subOem,
                        material: subMat, compat_group: subCompat, is_bundle: false,
                        category: 'Allgemein', tags: []
                    }]).select().single();
                    if (npErr) throw npErr;
                    subPartId = np.id;
                    partsCatalogDB.push({
                        id: np.id, pnpCode: np.pnp_code, partName: np.part_name,
                        dimensions: subDim, oemNumbers: subOem, material: subMat,
                        compatGroup: subCompat, isBundle: false, storageLocation: '',
                        autoReorderEnabled: false, reorderThreshold: 0, reorderQty: 0,
                        tags: [], shopName: '', shopUrl: '', partNumber: '', price: null, stockQty: 0, notes: ''
                    });
                }
                await upsertVariantForImport(subPartId, shopCode, '', approxUnit, opts.addStock ? sub.qty : 0, it.quality);
            }

            if (opts.logBatch) {
                const noteTxt = validSubs.length > 0
                    ? `Aufgeteilt in ${validSubs.length} Einzelteile`
                    : 'Sortiment / Bundle — noch einzusortieren';
                const { error } = await db.from('parts_orders').insert([{
                    part_id: null, variant_id: null, flipper_id: null, report_id: null,
                    part_name: it.name.trim(), quantity: it.qty, unit_price: it.price, final_line_total: lineTotal,
                    shop_code: shopCode, shop_name: shop.name, status: 'geliefert', batch_id: batchId,
                    ordered_at: orderIso, delivered_at: orderIso, notes: noteTxt, created_by: opts.creator
                }]);
                if (error) throw error;
            }
            continue;
        }

        // Cross-Rechnungs-Matching gegen soeben neu angelegte Teile
        let partId = it.matchPartId || impMatchExistingPart(it, shopCode);
        if (!partId) {
            const { data: newPart, error: pErr } = await db.from('parts_catalog').insert([{
                part_name: it.name.trim(),
                dimensions: it.dimensions || '',
                oem_numbers: it.oemNumbers || '',
                material: String(it.material || '').trim(),
                compat_group: String(it.compatGroup || '').trim(),
                is_bundle: it.isBundle === true,
                category: 'Allgemein',
                tags: it.isBundle ? ['Bundle'] : []
            }]).select().single();
            if (pErr) throw pErr;
            partId = newPart.id;
            partsCatalogDB.push({
                id: newPart.id, pnpCode: newPart.pnp_code, partName: newPart.part_name,
                dimensions: newPart.dimensions || '', oemNumbers: newPart.oem_numbers || '',
                material: newPart.material || '', compatGroup: newPart.compat_group || '',
                isBundle: newPart.is_bundle === true, storageLocation: '',
                autoReorderEnabled: false, reorderThreshold: 0, reorderQty: 0,
                tags: newPart.tags || [], shopName: '', shopUrl: '', partNumber: '', price: null, stockQty: 0, notes: ''
            });
        } else {
            const existing = getPart(partId);
            if (existing) {
                const upd = {};
                if (it.dimensions && !existing.dimensions) { upd.dimensions = it.dimensions; existing.dimensions = it.dimensions; }
                if (it.material && !existing.material) { upd.material = String(it.material).trim(); existing.material = upd.material; }
                if (it.compatGroup && !existing.compatGroup) { upd.compat_group = String(it.compatGroup).trim(); existing.compatGroup = upd.compat_group; }
                if (it.oemNumbers) {
                    const merged = new Set([
                        ...String(existing.oemNumbers || '').split(',').map((s) => s.trim()).filter(Boolean),
                        ...String(it.oemNumbers).split(',').map((s) => s.trim()).filter(Boolean)
                    ]);
                    const nextOem = Array.from(merged).join(', ');
                    if (nextOem !== existing.oemNumbers) { upd.oem_numbers = nextOem; existing.oemNumbers = nextOem; }
                }
                if (Object.keys(upd).length > 0) await db.from('parts_catalog').update(upd).eq('id', partId);
            }
        }

        const variantId = await upsertVariantForImport(partId, shopCode, it.sku, it.price, opts.addStock ? it.qty : 0, it.quality);

        if (opts.logBatch) {
            const { error } = await db.from('parts_orders').insert([{
                part_id: partId, variant_id: variantId, flipper_id: null, report_id: null,
                part_name: it.name.trim(), quantity: it.qty, unit_price: it.price, final_line_total: lineTotal,
                shop_code: shopCode, shop_name: shop.name, status: 'geliefert', batch_id: batchId,
                ordered_at: orderIso, delivered_at: orderIso,
                notes: inv.orderNumber ? `Bestellung #${inv.orderNumber}` : 'Importiert', created_by: opts.creator
            }]);
            if (error) throw error;
        }
    }

    return chosen.length;
}

async function executeImport() {
    syncActiveImportMetaFromDom();
    const validInvoices = importQueue.filter((q) => q.items.some((it) => it.selected && it.name.trim()));
    if (!validInvoices.length) { showActionToast('Keine Artikel ausgewählt.', 'error'); return; }

    const noQty = document.getElementById('imp-no-qty').checked;
    const opts = {
        noQty,
        addStock: !noQty && document.getElementById('imp-add-stock').checked,
        logBatch: !noQty && document.getElementById('imp-log-batch').checked,
        creator: currentUserAccount?.display_name || 'Techniker'
    };

    // Chronologisch sortieren (älteste Rechnung zuerst)
    const orderedInvoices = [...validInvoices].sort((a, b) => String(a.orderDate || '').localeCompare(String(b.orderDate || '')));

    const btn = document.getElementById('imp-run-btn');
    btn.disabled = true; btn.classList.add('btn-busy');

    let totalImported = 0;
    try {
        for (let i = 0; i < orderedInvoices.length; i++) {
            btn.innerText = orderedInvoices.length > 1
                ? `⏳ Importiere Rechnung ${i + 1} / ${orderedInvoices.length}...`
                : '⏳ Importiere...';
            totalImported += await importSingleInvoiceEntry(orderedInvoices[i], opts);
        }

        closeImportModal();
        showActionToast(
            orderedInvoices.length > 1
                ? `✓ ${orderedInvoices.length} Rechnungen (${totalImported} Positionen) importiert.`
                : `✓ ${totalImported} Position(en) erfolgreich importiert.`,
            'success',
            4500
        );
        await loadAllDatabaseData();
        renderSharedHeader();
        renderMainView();
    } catch (err) {
        showActionToast('Import-Fehler: ' + err.message, 'error', 5500);
    } finally {
        btn.disabled = false; btn.classList.remove('btn-busy');
        renderImportSummary();
    }
}