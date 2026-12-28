/* ============================================================================
 * Pin&Play Lager v2 — Multi-Format Bestellungs-Importer (.pdf, .eml, HTML, Text)
 * Läuft 100 % lokal im Browser (PDF.js on-demand, kein externer Upload).
 * ============================================================================ */

let pdfJsLoadPromise = null;
let parsedImportItems = [];
let importNettoApplied = false;
let lastImportSourceMeta = null;

const SHOP_DETECT_RULES = [
    { code: 'PW', patterns: [/thepinwitch/i, /pinwitch/i, /karin@thepinwitch/i] },
    { code: 'PP', patterns: [/pinball-parts\.shop/i, /hengstebeck/i, /fuball\s*parts/i, /pinball\s+parts/i] },
    { code: 'PC', patterns: [/pinball\.center/i, /pinballcenter/i, /pinball\s+center/i, /noflix/i] },
    { code: 'PU', patterns: [/pu-parts/i, /pinball\s+universe/i, /pu\s+parts/i] },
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

// --- HILFSFUNKTIONEN FÜR ZAHLEN, DATEN, OEM & MASSE ---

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
        /(?:bestell|rechnungs|transaktions|auftrags)datum\s*[:\-]?\s*(\d{1,2}\.\d{1,2}\.\d{4})/i,
        /\bdatum\s*[:\-]?\s*(\d{1,2}\.\d{1,2}\.\d{4})/i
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
        /rechnung(?:s)?[\s.-]*nr\.?\s*[:#-]?\s*([A-Z0-9-]{3,24})/i,
        /bestell(?:ungs)?[\s.-]*(?:nr\.?|nummer)\s*[:#-]?\s*([A-Z0-9-]{3,24})/i,
        /auftrags[\s.-]*(?:nr\.?|nummer)\s*[:#-]?\s*([A-Z0-9-]{3,24})/i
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
        /\b[A-Z]{1,2}-\d{3,5}(?:-[A-Z0-9]{1,3})?\b/g,       // A-15405, B-7414, C-115-1
        /\b\d{2,3}-\d{4,5}(?:-[A-Z0-9]{1,4})?\b/g,          // 01-5493, 03-8319-16, 31-1676-11, 265-5029-02
        /\b\d{4}-\d{5}-\d{2}\b/g,                           // 5825-09372-00
        /\b(?:BT\d{3}[A-Z0-9-]*|KBPC\d{4}|TIP\d{2,3}[A-Z]?|78\d{2}[A-Z]{0,2}|IRL\d{3,4}[A-Z]?)\b/gi
    ];

    sources.forEach((src) => {
        patterns.forEach((re) => {
            const matches = src.match(re) || [];
            matches.forEach((tok) => {
                const up = tok.trim().toUpperCase();
                // Keine Datumsangaben wie 02-1992 oder 04-1993 als OEM aufnehmen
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
        /\b\d+\s+\d+\/\d+\s*(?:zoll|")/gi,                  // 1 1/4 Zoll, 2 1/2"
        /\b\d+(?:[.,]\d+)?\s*(?:mm|cm|zoll|")\b/gi,         // 54mm, 2.36mm, 0.093", 4"
        /\b\d+\s*[x×]\s*\d+(?:[.,]\d+)?(?:\s*mm)?\b/gi,     // 6 x 1.171
        /\b\d+\s*pin\b/gi,                                  // 9 Pin
        /#\d{1,2}\b/g                                       // #6
    ];
    patterns.forEach((re) => {
        const m = s.match(re) || [];
        m.forEach((tok) => hits.add(tok.replace(/\s+/g, ' ').trim()));
    });
    return Array.from(hits).slice(0, 3).join(', ');
}

function impDetectFlipperId(name, sku = '') {
    const hay = `${name || ''} ${sku || ''}`;
    const low = hay.toLowerCase();
    // Längste Flippernamen zuerst prüfen, damit "Indiana Jones ..." vor kurzen Namen greift
    const ordered = [...pinballs].sort((a, b) => b.name.length - a.name.length);
    for (const p of ordered) {
        const cleanName = p.name.trim().toLowerCase();
        if (cleanName.length >= 4 && low.includes(cleanName)) return p.id;
        const noThe = cleanName.replace(/^the\s+/, '');
        if (noThe.length >= 5 && low.includes(noThe)) return p.id;
    }
    // Exaktes Wort-Match für eindeutige Kürzel (z. B. "Sideboard Decals FT" oder "07-ft")
    for (const p of ordered) {
        const sh = String(p.short || '').trim();
        if (sh.length >= 2 && sh.length <= 6) {
            const esc = sh.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
            if (new RegExp(`(?:^|[\\s\\-_(/])${esc}(?:$|[\\s\\-_)/])`, 'i').test(hay)) {
                // Kurze 2-Buchstaben-Kürzel nur akzeptieren, wenn eindeutig Flipper-Kontext im Namen
                if (sh.length >= 3 || FLIPPER_DIRECT_KEYWORDS.some((re) => re.test(hay))) {
                    return p.id;
                }
            }
        }
    }
    return null;
}

function impMatchExistingPart(it, shopCode) {
    // 1. Exakte Shop-SKU innerhalb desselben Shops (eindeutig pro Shop-Artikel)
    if (it.sku) {
        const skuLow = it.sku.toLowerCase();
        const byShopSku = partsVariantsDB.find((v) => v.shopCode === shopCode && v.shopSku.toLowerCase() === skuLow);
        if (byShopSku) return byShopSku.partId;
    }
    // 2. Shop-übergreifendes OEM-Matching NUR bei kompatiblem Material (Gummi != Silikon)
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
    // 3. Exakter Name + kompatibles Material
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

function impDetectMaterial(name, sku = '') {
    const hay = `${name || ''} ${sku || ''}`;
    if (/super[\s-]*bands?/i.test(hay)) return 'Super-Bands';
    if (/silikon|silicone|sr[bwtr]\d|ssrb/i.test(hay)) return 'Silikon';
    if (/polyurethan|pu[\s-]*gummi/i.test(hay)) return 'Polyurethan';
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
    if (/flippergummi|flipper\s*rubber/i.test(low) && !/\d{2,4}.*set/i.test(low)) return 'Flippergummi';

    if (/(?:gummi|silikon|rubber|ring|super[\s-]*band)/i.test(low)) {
        // Auch PDF-Bruchformate wie "2 1/2"", "21/2"", "4"", "3/16"" abfangen
        const normName = s.replace(/\$/g, '').replace(/\prime\prime/g, '"').replace(/21\/2/g, '2 1/2');
        const szM = normName.match(/(\d+\s+\d+\/\d+|\d+\/\d+|\d+(?:[.,]\d+)?)\s*(?:zoll|")/i);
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
        // Nur Blatt-Zeilen (keine Wrapper-Tabellenzeilen mit verschachtelten <tr>)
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

        // Artikelzeile erkennen: "Name ... Menge: 5 ... Produkt-ID: 24-8776" | "5,50 €"
        const qtyM = c0.match(/Menge\s*:\s*(\d+)/i);
        const priceVal = impParseEuro(c1);
        if (qtyM && priceVal !== null) {
            const skuM = c0.match(/(?:Produkt-ID|Artikelnummer|Art\.?-?Nr\.?)\s*:\s*([^\n\r]+)/i);
            const titleSpan = cells[0].querySelector('[aria-label]');
            let name = titleSpan ? titleSpan.getAttribute('aria-label') : '';
            if (!name) {
                name = c0.split(/\r?\n/)[0].replace(/Menge\s*:.*$/i, '').trim();
            }
            rawItems.push({
                qty: parseInt(qtyM[1], 10) || 1,
                sku: skuM ? skuM[1].trim() : '',
                name: name.trim(),
                rawPrice: priceVal
            });
        }
    });

    if (!rawItems.length) return null;

    // Gegen Zwischensumme prüfen, ob PayPal hier Einzelpreise oder Zeilensummen angibt
    let pricesAreTotals = false;
    if (subtotal !== null && subtotal > 0) {
        const sumAsUnit = rawItems.reduce((acc, r) => acc + r.qty * r.rawPrice, 0);
        const sumAsLine = rawItems.reduce((acc, r) => acc + r.rawPrice, 0);
        if (Math.abs(sumAsLine - subtotal) < Math.abs(sumAsUnit - subtotal) - 0.05) {
            pricesAreTotals = true;
        }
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
        plainText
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

    // Netto vs. Brutto automatisch erkennen
    if (/enthaltene\s+mwst|inkl\.?\s*(?:\d+\s*%\s*)?mwst|brutto\s*preis/i.test(text)) {
        nettoHint = false;
    } else if (/alle\s+preise\s+netto|nettopreise|einzelpreis\s+netto/i.test(text)) {
        nettoHint = true;
    }

    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];

        // 0. Summen / Versand / Rabatt erkennen
        if (/versandkostenfrei/i.test(line)) { shipping = 0; continue; }
        const discM = line.match(/(?:rabatt|skonto|gutschein|nachlass)[^0-9-]*-?\s*([0-9.,]+)\s*€/i);
        if (discM) { discount = Math.abs(impParseEuro(discM[1]) || 0); continue; }
        const totM = line.match(/(?:rechnungsbetrag|gesamtkosten|gesamtsumme|gesamtbetrag|endbetrag)\s*(?:brutto)?\s*[:|]?\s*([0-9.,]+)\s*€/i);
        if (totM && !/netto/i.test(line)) { total = impParseEuro(totM[1]); continue; }

        // 1. Pinball Center Format: "3 x [15210] Schlagturmhalter ... - (3 x 6,49 € = 19,47 €)"
        const pcM = line.match(/^(\d+)\s*[x×]\s*\[([^\]]+)\]\s*(.+?)\s*(?:-\s*)?\(\s*\d+\s*[x×]\s*([0-9.,]+)\s*€\s*=\s*([0-9.,]+)\s*€\s*\)$/i);
        if (pcM) {
            const name = pcM[3].replace(/\s*-\s*$/, '').trim();
            const price = impParseEuro(pcM[4]);
            if (SHIPPING_LINE_RE.test(name)) shipping += impParseEuro(pcM[5]) || price || 0;
            else rawItems.push({ qty: parseInt(pcM[1], 10) || 1, sku: pcM[2].trim(), name, price });
            continue;
        }

        // 2. PDF-Tabellenzeile (wie Pinball Parts Rechnung.pdf: "Pos | Art-Nr | Bezeichnung | Anz | 19% | 1,20 € | 12,00 €")
        const posM = line.match(/^(\d{1,3})\s*(?:\||\t)\s*(.+)$/);
        if (posM) {
            const prices = [...line.matchAll(/([0-9]+(?:\.[0-9]{3})*,[0-9]{2})\s*€/g)].map((m) => impParseEuro(m[1]));
            if (prices.length >= 2) {
                const lineTotal = prices[prices.length - 1];
                let unitPrice = prices[prices.length - 2];

                // Vor dem MwSt-/Preis-Block auftrennen (fängt auch vertauschtes "0,95 € 19%" ab)
                const beforePrices = line
                    .replace(/([0-9]+(?:\.[0-9]{3})*,[0-9]{2})\s*€/g, '')
                    .replace(/\b(?:19|7|0)\s*%/g, '')
                    .replace(/\|\s*\|/g, '|')
                    .trim();

                const cols = beforePrices.split(/\s*\|\s*/).map((s) => s.trim()).filter(Boolean);
                // cols[0] = Pos, letzter rein numerischer Wert = Menge
                let qty = 1;
                if (cols.length >= 2 && /^\d+$/.test(cols[cols.length - 1])) {
                    qty = parseInt(cols.pop(), 10) || 1;
                }
                cols.shift(); // Pos entfernen

                let sku = '', name = '';
                if (cols.length >= 2 && !/\s{2,}/.test(cols[0]) && cols[0].length <= 24) {
                    sku = cols.shift();
                    name = cols.join(' ');
                } else {
                    name = cols.join(' ');
                }

                // Plausibilitätsprüfung: unitPrice * qty ≈ lineTotal
                if (qty > 0 && lineTotal !== null && unitPrice !== null && Math.abs(unitPrice * qty - lineTotal) > 0.05) {
                    unitPrice = impRound2(lineTotal / qty);
                }

                if (SHIPPING_LINE_RE.test(name)) {
                    shipping = impRound2(shipping + (lineTotal || unitPrice || 0));
                } else if (name) {
                    rawItems.push({ qty, sku, name, price: unitPrice });
                }
                continue;
            }
        }

        // 3. Eigenständige Versandkostenzeile (außerhalb der Tabelle)
        const shipM = line.match(/(?:zzgl\.?\s*)?(?:versandkosten|versand|porto|mindermengenzuschlag)[^0-9]*([0-9.,]+)\s*€/i);
        if (shipM && !/gesamt|summe/i.test(line)) {
            shipping = impParseEuro(shipM[1]) || shipping;
            continue;
        }

        // 4. Kopierter PayPal-Klartext (Mehrzeiler: Name \n Menge: 5 \n Produkt-ID: ... \n 5,50 €)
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

        // 5. Generisch: "Menge x Bezeichnung ... Einzelpreis €"
        const genM = line.match(/^(\d+)\s*[x×]\s+(.+?)(?:\s+([0-9]+[.,][0-9]{2})\s*€)?$/i);
        if (genM && !/^---+/.test(line)) {
            const name = genM[2].replace(/\s*-\s*$/, '').trim();
            const price = genM[3] ? impParseEuro(genM[3]) : null;
            if (SHIPPING_LINE_RE.test(name)) shipping += price || 0;
            else rawItems.push({ qty: parseInt(genM[1], 10) || 1, sku: '', name, price });
            continue;
        }

        // 6. Tab / Semikolon CSV
        const sep = line.split(/\t|;/).map((s) => s.trim());
        if (sep.length >= 2 && /^\d+$/.test(sep[0]) && !/^pos/i.test(sep[0])) {
            const name = sep.length >= 4 ? sep[2] : sep[1];
            const price = impParseEuro(sep[sep.length - 1]);
            if (SHIPPING_LINE_RE.test(name)) shipping += price || 0;
            else rawItems.push({ qty: parseInt(sep[0], 10) || 1, sku: sep.length >= 4 ? sep[1] : '', name, price });
        }
    }

    return {
        items: rawItems,
        shopCode: extraMeta.shopCode || impDetectShop(text),
        orderDate: extraMeta.orderDate || impDetectDate(text, extraMeta.headerDateIso || ''),
        orderNumber: extraMeta.orderNumber || impDetectOrderNumber(text),
        shipping: impRound2(shipping),
        discount: impRound2(discount),
        total,
        isNetto: nettoHint
    };
}

// ============================================================================
// DATEI-HANDLING (.pdf, .eml, .html, .txt)
// ============================================================================

function openImportModal() {
    fillShopSelect(document.getElementById('imp-shop'), 'PC', true);
    document.getElementById('imp-no-qty').checked = false;
    document.getElementById('imp-is-netto').checked = false;
    document.getElementById('imp-raw').value = '';
    document.getElementById('imp-file-input').value = '';
    document.getElementById('imp-file-status').classList.add('hidden');
    document.getElementById('imp-preview-wrap').classList.add('hidden');
    parsedImportItems = [];
    importNettoApplied = false;
    lastImportSourceMeta = null;
    document.getElementById('modal-import').classList.remove('hidden');
}

function closeImportModal() {
    document.getElementById('modal-import').classList.add('hidden');
}

function handleImportFileDrop(event) {
    event.preventDefault();
    document.getElementById('imp-dropzone')?.classList.remove('drag-over');
    if (event.dataTransfer?.files?.length) {
        handleImportFileInput(event.dataTransfer.files);
    }
}

async function handleImportFileInput(fileList) {
    const files = Array.from(fileList || []);
    if (!files.length) return;

    const statusEl = document.getElementById('imp-file-status');
    statusEl.classList.remove('hidden');
    statusEl.style.color = 'var(--gold-l)';
    statusEl.innerText = `⏳ Lese ${files.map((f) => f.name).join(', ')}...`;

    try {
        let bestParsed = null;
        const collectedTexts = [];
        let fallbackMeta = { shopCode: null, orderDate: '', orderNumber: '', headerDateIso: '' };

        for (const file of files) {
            const lower = file.name.toLowerCase();
            if (lower.endsWith('.pdf') || file.type === 'application/pdf') {
                const bytes = new Uint8Array(await file.arrayBuffer());
                const pdfText = await extractPdfTextFromBytes(bytes);
                collectedTexts.push(pdfText);
                const res = parseInvoiceAndPlaintext(pdfText, fallbackMeta);
                if (!bestParsed || res.items.length > bestParsed.items.length) bestParsed = res;
            } else if (lower.endsWith('.eml') || file.type === 'message/rfc822') {
                const emlRaw = await file.text();
                const eml = parseEmlRaw(emlRaw);
                const hdrBlob = `${eml.subject}\n${eml.from}`;
                fallbackMeta.shopCode = fallbackMeta.shopCode || impDetectShop(hdrBlob);
                fallbackMeta.headerDateIso = fallbackMeta.headerDateIso || eml.headerDateIso;

                // 1. Eingebettete PDF-Anhänge haben höchste Genauigkeit
                for (const pdfBytes of eml.pdfs) {
                    const pdfText = await extractPdfTextFromBytes(pdfBytes);
                    collectedTexts.push(pdfText);
                    const res = parseInvoiceAndPlaintext(pdfText, fallbackMeta);
                    if (!bestParsed || res.items.length > bestParsed.items.length) bestParsed = res;
                }
                // 2. HTML-Teil (z. B. PayPal-Beleg oder Shop-HTML-Mail)
                for (const html of eml.htmlParts) {
                    const ppRes = parsePayPalHtmlDocument(html);
                    if (ppRes && ppRes.items.length) {
                        collectedTexts.push(ppRes.plainText);
                        if (!bestParsed || ppRes.items.length > bestParsed.items.length) bestParsed = ppRes;
                    } else {
                        const doc = new DOMParser().parseFromString(html, 'text/html');
                        const txt = (doc.body ? (doc.body.innerText || doc.body.textContent || '') : '').replace(/\u00A0/g, ' ');
                        collectedTexts.push(txt);
                        const res = parseInvoiceAndPlaintext(txt, fallbackMeta);
                        if (!bestParsed || res.items.length > bestParsed.items.length) bestParsed = res;
                    }
                }
                // 3. Klartext-Teil
                for (const txt of eml.textParts) {
                    collectedTexts.push(txt);
                    const res = parseInvoiceAndPlaintext(txt, fallbackMeta);
                    if (!bestParsed || res.items.length > bestParsed.items.length) bestParsed = res;
                }
            } else if (lower.endsWith('.html') || lower.endsWith('.htm')) {
                const html = await file.text();
                const ppRes = parsePayPalHtmlDocument(html);
                if (ppRes && ppRes.items.length) {
                    collectedTexts.push(ppRes.plainText);
                    bestParsed = ppRes;
                } else {
                    const doc = new DOMParser().parseFromString(html, 'text/html');
                    const txt = (doc.body ? (doc.body.innerText || doc.body.textContent || '') : '');
                    collectedTexts.push(txt);
                    bestParsed = parseInvoiceAndPlaintext(txt, fallbackMeta);
                }
            } else {
                const txt = await file.text();
                collectedTexts.push(txt);
                const res = parseInvoiceAndPlaintext(txt, fallbackMeta);
                if (!bestParsed || res.items.length > bestParsed.items.length) bestParsed = res;
            }
        }

        const combinedText = collectedTexts.join('\n\n').trim();
        document.getElementById('imp-raw').value = combinedText;

        if (bestParsed && bestParsed.items.length > 0) {
            if (!bestParsed.shopCode && fallbackMeta.shopCode) bestParsed.shopCode = fallbackMeta.shopCode;
            if (!bestParsed.orderDate && fallbackMeta.headerDateIso) bestParsed.orderDate = fallbackMeta.headerDateIso;
            applyParsedImportResult(bestParsed);
            statusEl.style.color = '#7ee787';
            statusEl.innerText = `✓ ${files.map((f) => f.name).join(', ')} eingelesen (${bestParsed.items.length} Positionen erkannt).`;
        } else {
            statusEl.style.color = '#ff7b72';
            statusEl.innerText = `⚠️ Datei eingelesen, aber keine Artikelzeilen automatisch erkannt — Text oben ggf. anpassen.`;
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
    applyParsedImportResult(res);
}

function applyParsedImportResult(res) {
    const shopCode = res.shopCode || document.getElementById('imp-shop').value || 'XX';
    fillShopSelect(document.getElementById('imp-shop'), shopCode, true);

    document.getElementById('imp-date').value = res.orderDate || impFormatDateInput(new Date());
    document.getElementById('imp-order-no').value = res.orderNumber || '';
    document.getElementById('imp-shipping').value = String(res.shipping || 0);
    document.getElementById('imp-discount').value = String(res.discount || 0);
    document.getElementById('imp-total').value = (res.total !== null && res.total !== undefined) ? String(res.total) : '';

    importNettoApplied = false;
    document.getElementById('imp-is-netto').checked = false;

    parsedImportItems = res.items.map((r) => impBuildItemObj(r, shopCode));

    if (res.isNetto) {
        document.getElementById('imp-is-netto').checked = true;
        toggleImportNettoPrices();
    }

    lastImportSourceMeta = res;
    document.getElementById('imp-preview-wrap').classList.remove('hidden');
    refreshImportWarnings();
    renderImportPreview();
}

// ============================================================================
// VORSCHAU, WARNUNGEN, NETTO/BRUTTO, PACKUNGS-RECHNER & 3-WEGE-BUNDLES
// ============================================================================

function rematchImportCatalog() {
    const shopCode = document.getElementById('imp-shop').value || 'XX';
    parsedImportItems.forEach((it) => {
        if (!it.matchPartId) it.matchPartId = impMatchExistingPart(it, shopCode);
    });
    refreshImportWarnings();
    renderImportPreview();
}

function onImportModeChanged() {
    if (parsedImportItems.length > 0) renderImportPreview();
}

function toggleImportNettoPrices() {
    const wantBruttoConv = document.getElementById('imp-is-netto').checked;
    if (wantBruttoConv === importNettoApplied) return;
    const factor = wantBruttoConv ? 1.19 : (1 / 1.19);
    parsedImportItems.forEach((it) => {
        if (it.price !== null) it.price = impRound2(it.price * factor);
    });
    importNettoApplied = wantBruttoConv;
    renderImportPreview();
}

function refreshImportWarnings() {
    const box = document.getElementById('imp-warnings-box');
    const shopCode = document.getElementById('imp-shop').value || '';
    const shop = getShop(shopCode);
    const orderNo = (document.getElementById('imp-order-no').value || '').trim();
    const warnings = [];

    if (orderNo) {
        const dup = partsBatchesDB.find((b) =>
            (b.orderNumber && b.orderNumber.toLowerCase() === orderNo.toLowerCase())
            || (b.notes && b.notes.toLowerCase().includes(orderNo.toLowerCase()))
        );
        if (dup) {
            warnings.push(`<div class="quality-danger-banner"><strong>⚠️ Duplikat-Warnung:</strong> Bestell-/Rechnungsnummer <code>${escHtml(orderNo)}</code> existiert bereits (Bestellung #${dup.id}, ${escHtml(dup.shopName)}).</div>`);
        }
    }

    const openOrdered = partsOrdersDB.filter((o) => o.status === 'bestellt' && (o.shopCode === shopCode || o.shopName === shop.name));
    if (openOrdered.length > 0) {
        warnings.push(`<div class="quality-warn-banner"><strong>ℹ️ Hinweis:</strong> Für <strong>${escHtml(shop.name)}</strong> stehen aktuell bereits <strong>${openOrdered.length} Position(en)</strong> unter <em>Bestellt</em> — prüfe, ob du diese Bestellung dort stattdessen abhaken möchtest, um doppelte Ausgaben zu vermeiden.</div>`);
    }

    box.innerHTML = warnings.join('');
}

function renderImportSummary() {
    const chosen = parsedImportItems.filter((it) => it.selected);
    const itemsSum = impRound2(chosen.reduce((acc, it) => acc + (it.price !== null ? it.price * it.qty : 0), 0));
    const ship = Math.max(0, parseFloat(document.getElementById('imp-shipping').value || '0') || 0);
    const disc = Math.max(0, parseFloat(document.getElementById('imp-discount').value || '0') || 0);
    const calc = impRound2(itemsSum + ship - disc);
    const manRaw = document.getElementById('imp-total').value.trim();
    const man = manRaw !== '' ? parseFloat(manRaw) : null;
    const diff = (man !== null && !isNaN(man)) ? impRound2(man - calc) : 0;

    document.getElementById('imp-meta-summary').innerHTML = `
        <strong>${chosen.length} / ${parsedImportItems.length}</strong> Artikel
        • Artikelwert: <strong>${formatEuro(itemsSum)}</strong>
        • Berechnet: <strong style="color:var(--gold-l);">${formatEuro(calc)}</strong>
        ${Math.abs(diff) >= 0.05 ? ` <span style="color:var(--yellow-h);">(Diff. zu Rechnungsbetrag: ${diff > 0 ? '+' : ''}${formatEuro(diff)})</span>` : ''}`;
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
    const noQty = document.getElementById('imp-no-qty').checked;
    document.getElementById('imp-mode-extra').classList.toggle('hidden', noQty);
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
                        <span style="font-size:12px; color:#79c0ff; font-weight:700;">📂 In Einzelteile aufteilen (leer lassen = als „Noch einzusortieren“ im Lager-Topf buchen):</span>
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
// IMPORT AUSFÜHREN (IN SUPABASE SPEICHERN)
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
        return exVar.id;
    }

    const { data: created, error } = await db.from('parts_variants').insert([{
        part_id: partId, shop_code: shopCode, shop_sku: sku || '',
        price: (price !== null && price !== undefined) ? price : null,
        stock_qty: Math.max(0, addQty), quality
    }]).select().single();
    if (error) throw error;
    return created.id;
}

async function executeImport() {
    const chosen = parsedImportItems.filter((it) => it.selected && it.name.trim());
    if (!chosen.length) { showActionToast('Keine Artikel ausgewählt.', 'error'); return; }

    const shopCode = document.getElementById('imp-shop').value || 'XX';
    const shop = getShop(shopCode);
    const noQty = document.getElementById('imp-no-qty').checked;
    const addStock = !noQty && document.getElementById('imp-add-stock').checked;
    const logBatch = !noQty && document.getElementById('imp-log-batch').checked;

    const dateVal = document.getElementById('imp-date').value;
    const orderIso = dateVal ? `${dateVal}T12:00:00.000Z` : new Date().toISOString();
    const orderNumber = (document.getElementById('imp-order-no').value || '').trim();
    const shipping = Math.max(0, parseFloat(document.getElementById('imp-shipping').value || '0') || 0);
    const discount = Math.max(0, parseFloat(document.getElementById('imp-discount').value || '0') || 0);
    const manTotRaw = document.getElementById('imp-total').value.trim();
    const finalTotal = manTotRaw !== '' ? impRound2(parseFloat(manTotRaw)) : null;
    const creator = currentUserAccount?.display_name || 'Techniker';

    const btn = document.getElementById('imp-run-btn');
    btn.disabled = true; btn.classList.add('btn-busy'); btn.innerText = '⏳ Importiere...';

    try {
        let batchId = null;
        if (logBatch) {
            const { data: b, error: bErr } = await db.from('parts_order_batches').insert([{
                shop_name: shop.name,
                shipping_cost: shipping,
                discount_amount: discount,
                final_batch_total: finalTotal,
                order_number: orderNumber,
                order_date: orderIso,
                notes: orderNumber ? `Import ${shop.code} #${orderNumber}` : `Import (${shop.code})`,
                created_by: creator
            }]).select().single();
            if (bErr) throw bErr;
            batchId = b.id;
        }

        for (const it of chosen) {
            const mode = noQty ? 'lager' : it.destMode;
            const lineTotal = it.price !== null ? impRound2(it.price * it.qty) : null;

            if (mode === 'direct') {
                if (logBatch) {
                    const { error } = await db.from('parts_orders').insert([{
                        part_id: it.matchPartId || null,
                        variant_id: null,
                        flipper_id: it.flipperId || null,
                        report_id: null,
                        part_name: it.name.trim(),
                        quantity: it.qty,
                        unit_price: it.price,
                        final_line_total: lineTotal,
                        shop_code: shopCode,
                        shop_name: shop.name,
                        status: 'geliefert',
                        batch_id: batchId,
                        ordered_at: orderIso,
                        delivered_at: orderIso,
                        notes: it.flipperId ? 'Direkt verbaut (Import)' : 'Importiert',
                        created_by: creator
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
                            part_name: sub.name.trim(),
                            dimensions: subDim,
                            oem_numbers: subOem,
                            material: subMat,
                            compat_group: subCompat,
                            is_bundle: false,
                            category: 'Allgemein',
                            tags: []
                        }]).select().single();
                        if (npErr) throw npErr;
                        subPartId = np.id;
                    }
                    await upsertVariantForImport(subPartId, shopCode, '', approxUnit, addStock ? sub.qty : 0, it.quality);
                }

                if (logBatch) {
                    const noteTxt = validSubs.length > 0
                        ? `Aufgeteilt in ${validSubs.length} Einzelteile`
                        : 'Sortiment / Bundle — noch einzusortieren';
                    const { error } = await db.from('parts_orders').insert([{
                        part_id: null, variant_id: null, flipper_id: null, report_id: null,
                        part_name: it.name.trim(), quantity: it.qty, unit_price: it.price,
                        final_line_total: lineTotal, shop_code: shopCode, shop_name: shop.name,
                        status: 'geliefert', batch_id: batchId, ordered_at: orderIso, delivered_at: orderIso,
                        notes: noteTxt, created_by: creator
                    }]);
                    if (error) throw error;
                }
                continue;
            }

            let partId = it.matchPartId;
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
            } else {
                const existing = getPart(partId);
                if (existing) {
                    const upd = {};
                    if (it.dimensions && !existing.dimensions) upd.dimensions = it.dimensions;
                    if (it.material && !existing.material) upd.material = String(it.material).trim();
                    if (it.compatGroup && !existing.compatGroup) upd.compat_group = String(it.compatGroup).trim();
                    if (it.oemNumbers) {
                        const merged = new Set([
                            ...String(existing.oemNumbers || '').split(',').map((s) => s.trim()).filter(Boolean),
                            ...String(it.oemNumbers).split(',').map((s) => s.trim()).filter(Boolean)
                        ]);
                        upd.oem_numbers = Array.from(merged).join(', ');
                    }
                    if (Object.keys(upd).length > 0) await db.from('parts_catalog').update(upd).eq('id', partId);
                }
            }

            const variantId = await upsertVariantForImport(partId, shopCode, it.sku, it.price, addStock ? it.qty : 0, it.quality);

            if (logBatch) {
                const { error } = await db.from('parts_orders').insert([{
                    part_id: partId, variant_id: variantId, flipper_id: null, report_id: null,
                    part_name: it.name.trim(), quantity: it.qty, unit_price: it.price,
                    final_line_total: lineTotal, shop_code: shopCode, shop_name: shop.name,
                    status: 'geliefert', batch_id: batchId, ordered_at: orderIso, delivered_at: orderIso,
                    notes: orderNumber ? `Bestellung #${orderNumber}` : 'Importiert',
                    created_by: creator
                }]);
                if (error) throw error;
            }
        }

        closeImportModal();
        showActionToast(`✓ ${chosen.length} Position(en) erfolgreich importiert.`, 'success');
        await loadAllDatabaseData();
        renderSharedHeader();
        renderMainView();
    } catch (err) {
        showActionToast('Import-Fehler: ' + err.message, 'error', 5500);
    } finally {
        btn.disabled = false; btn.classList.remove('btn-busy'); btn.innerText = '✓ Import durchführen';
    }
}