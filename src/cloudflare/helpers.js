'use strict';

// Pure-JS / WebCrypto helpers for Cloudflare Workers Free Tier (<1 ms CPU per request):
// 1. Native WebCrypto PBKDF2-SHA256 PIN hashing + legacy bcryptjs fallback
// 2. HMAC-SHA256 signed session cookie (maint.sid)
// 3. Pure-JS QR-to-PNG binary encoder (zero canvas/DOM deps)
// 4. Pure-JS Office Open XML (.xlsx) styled RTL Excel builder (zero exceljs bundle bloat)
// 5. Pure-JS WebCrypto Web Push (RFC 8291 aes128gcm + RFC 8292 VAPID ES256)

const zlib = require('node:zlib');
const nodeCrypto = require('node:crypto');
const bcrypt = require('bcryptjs');
const QRCore = require('qrcode/lib/core/qrcode');

const webcrypto = globalThis.crypto || nodeCrypto.webcrypto;

/* ---------------- Random & Hex/Base64url ---------------- */

function randomHex(bytes = 24) {
  return nodeCrypto.randomBytes(bytes).toString('hex');
}

function b64urlEncode(buf) {
  return Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function b64urlDecode(str) {
  const s = String(str || '').replace(/-/g, '+').replace(/_/g, '/');
  const pad = s.length % 4 ? '='.repeat(4 - (s.length % 4)) : '';
  return Buffer.from(s + pad, 'base64');
}

/* ---------------- PIN Hashing (WebCrypto PBKDF2 + Legacy Bcrypt) ---------------- */

const PBKDF2_ITER = 100000;

async function hashPin(pin) {
  const salt = nodeCrypto.randomBytes(16);
  const keyMat = await webcrypto.subtle.importKey(
    'raw', Buffer.from(String(pin), 'utf8'), { name: 'PBKDF2' }, false, ['deriveBits']
  );
  const bits = await webcrypto.subtle.deriveBits(
    { name: 'PBKDF2', salt, iterations: PBKDF2_ITER, hash: 'SHA-256' }, keyMat, 256
  );
  return `pbkdf2$${PBKDF2_ITER}$${salt.toString('hex')}$${Buffer.from(bits).toString('hex')}`;
}

async function verifyPin(pin, storedHash) {
  const h = String(storedHash || '');
  if (h.startsWith('pbkdf2$')) {
    const parts = h.split('$');
    if (parts.length !== 4) return { valid: false, needsUpgrade: false };
    const iter = Number(parts[1]);
    const salt = Buffer.from(parts[2], 'hex');
    const expected = Buffer.from(parts[3], 'hex');
    if (!Number.isInteger(iter) || iter < 1000 || expected.length !== 32) {
      return { valid: false, needsUpgrade: false };
    }
    const keyMat = await webcrypto.subtle.importKey(
      'raw', Buffer.from(String(pin), 'utf8'), { name: 'PBKDF2' }, false, ['deriveBits']
    );
    const bits = Buffer.from(await webcrypto.subtle.deriveBits(
      { name: 'PBKDF2', salt, iterations: iter, hash: 'SHA-256' }, keyMat, 256
    ));
    const ok = bits.length === expected.length && nodeCrypto.timingSafeEqual(bits, expected);
    return { valid: ok, needsUpgrade: false };
  }
  if (h.startsWith('$2a$') || h.startsWith('$2b$') || h.startsWith('$2y$')) {
    const ok = await bcrypt.compare(String(pin), h);
    return { valid: ok, needsUpgrade: ok };
  }
  return { valid: false, needsUpgrade: false };
}

/* ---------------- Signed Session Cookie (maint.sid) ---------------- */

function signSid(sid, secret) {
  const mac = nodeCrypto.createHmac('sha256', String(secret)).update(sid).digest('base64url');
  return `${sid}.${mac}`;
}

function unsignSid(rawCookieValue, secret) {
  if (!rawCookieValue || typeof rawCookieValue !== 'string') return null;
  let val = rawCookieValue;
  try { val = decodeURIComponent(val); } catch (_) {}
  if (val.startsWith('s:')) val = val.slice(2);
  const dot = val.lastIndexOf('.');
  if (dot <= 0) return null;
  const sid = val.slice(0, dot);
  const sig = val.slice(dot + 1);
  const expected = nodeCrypto.createHmac('sha256', String(secret)).update(sid).digest('base64url');
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !nodeCrypto.timingSafeEqual(a, b)) return null;
  return sid;
}

function parseCookies(header) {
  const out = {};
  if (!header) return out;
  for (const part of String(header).split(';')) {
    const eq = part.indexOf('=');
    if (eq < 0) continue;
    const k = part.slice(0, eq).trim();
    const v = part.slice(eq + 1).trim();
    if (k) out[k] = v;
  }
  return out;
}

function serializeCookie(name, value, { maxAgeMs, secure, httpOnly = true, sameSite = 'Strict', path = '/' } = {}) {
  const parts = [`${name}=${encodeURIComponent(value)}`, `Path=${path}`];
  if (typeof maxAgeMs === 'number') {
    parts.push(`Max-Age=${Math.max(0, Math.floor(maxAgeMs / 1000))}`);
    parts.push(`Expires=${new Date(Date.now() + maxAgeMs).toUTCString()}`);
  }
  if (httpOnly) parts.push('HttpOnly');
  if (secure) parts.push('Secure');
  if (sameSite) parts.push(`SameSite=${sameSite}`);
  return parts.join('; ');
}

/* ---------------- CRC32 (shared by PNG & XLSX ZIP) ---------------- */

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/* ---------------- Pure-JS QR Code to PNG ---------------- */

function pngChunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcInput = Buffer.concat([typeBuf, data]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([lenBuf, crcInput, crcBuf]);
}

function generateQrPng(text, { width = 600, margin = 2, errorCorrectionLevel = 'H' } = {}) {
  const qr = QRCore.create(String(text), { errorCorrectionLevel });
  const count = qr.modules.size;
  const totalModules = count + margin * 2;
  const scale = Math.max(1, Math.floor(width / totalModules));
  const imgSize = totalModules * scale;

  // Grayscale 8-bit PNG (color type 0): each scanline = 1 filter byte (0) + imgSize bytes
  const stride = 1 + imgSize;
  const raw = Buffer.alloc(imgSize * stride, 0xff);

  for (let y = 0; y < imgSize; y++) {
    const rowOff = y * stride;
    raw[rowOff] = 0; // Filter type 0 (None)
    const modR = Math.floor(y / scale) - margin;
    if (modR < 0 || modR >= count) continue;
    for (let c = 0; c < count; c++) {
      if (qr.modules.get(modR, c)) {
        const startX = (c + margin) * scale;
        raw.fill(0x00, rowOff + 1 + startX, rowOff + 1 + startX + scale);
      }
    }
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(imgSize, 0);
  ihdr.writeUInt32BE(imgSize, 4);
  ihdr[8] = 8; // bit depth 8
  ihdr[9] = 0; // color type 0 (grayscale)
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const compressed = zlib.deflateSync(raw, { level: 6 });
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  return Buffer.concat([
    sig,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', compressed),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

/* ---------------- Pure-JS Styled RTL .xlsx (Office Open XML ZIP) ---------------- */

function xmlEsc(val) {
  return String(val ?? '')
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function colLetter(colIdx1) {
  let n = colIdx1;
  let s = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    s = String.fromCharCode(65 + rem) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

function buildZip(files) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const f of files) {
    const nameBuf = Buffer.from(f.name, 'utf8');
    const dataBuf = Buffer.isBuffer(f.data) ? f.data : Buffer.from(f.data, 'utf8');
    const crc = crc32(dataBuf);
    const compressed = zlib.deflateRawSync(dataBuf, { level: 6 });

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);        // version needed 2.0
    localHeader.writeUInt16LE(0x0800, 6);    // UTF-8 filename flag
    localHeader.writeUInt16LE(8, 8);         // deflate
    localHeader.writeUInt16LE(0, 10);
    localHeader.writeUInt16LE(0, 12);
    localHeader.writeUInt32LE(crc, 14);
    localHeader.writeUInt32LE(compressed.length, 18);
    localHeader.writeUInt32LE(dataBuf.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);

    const localEntry = Buffer.concat([localHeader, nameBuf, compressed]);
    localParts.push(localEntry);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(0x0800, 8);
    centralHeader.writeUInt16LE(8, 10);
    centralHeader.writeUInt16LE(0, 12);
    centralHeader.writeUInt16LE(0, 14);
    centralHeader.writeUInt32LE(crc, 16);
    centralHeader.writeUInt32LE(compressed.length, 20);
    centralHeader.writeUInt32LE(dataBuf.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE(0, 38);
    centralHeader.writeUInt32LE(offset, 42);

    centralParts.push(Buffer.concat([centralHeader, nameBuf]));
    offset += localEntry.length;
  }

  const centralDir = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(centralDir.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralDir, eocd]);
}

// Style indices in styles.xml:
// 0 = default
// 1 = header cell (Tahoma 11 bold, gray FFD9D9D9, center, black border)
// 2 = data cell RTL right-aligned (Tahoma 11, black border, wrap)
// 3 = data cell center-aligned / numeric (Tahoma 11, black border)
// 4 = data cell left-aligned (Tahoma 11, black border - e.g. asset_code)
// 5 = merged branch section banner (Tahoma 14 bold white on FF1F4E79 blue, center, black border)
const STYLES_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <fonts count="4">
    <font><sz val="11"/><color rgb="FF000000"/><name val="Tahoma"/></font>
    <font><b/><sz val="11"/><color rgb="FF000000"/><name val="Tahoma"/></font>
    <font><b/><sz val="14"/><color rgb="FFFFFFFF"/><name val="Tahoma"/></font>
    <font><sz val="11"/><color rgb="FF000000"/><name val="Tahoma"/></font>
  </fonts>
  <fills count="4">
    <fill><patternFill patternType="none"/></fill>
    <fill><patternFill patternType="gray125"/></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FFD9D9D9"/><bgColor indexed="64"/></patternFill></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FF1F4E79"/><bgColor indexed="64"/></patternFill></fill>
  </fills>
  <borders count="2">
    <border><left/><right/><top/><bottom/><diagonal/></border>
    <border>
      <left style="thin"><color rgb="FF000000"/></left>
      <right style="thin"><color rgb="FF000000"/></right>
      <top style="thin"><color rgb="FF000000"/></top>
      <bottom style="thin"><color rgb="FF000000"/></bottom>
      <diagonal/>
    </border>
  </borders>
  <cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
  <cellXfs count="6">
    <xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
    <xf numFmtId="0" fontId="1" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center" wrapText="1"/></xf>
    <xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyFont="1" applyBorder="1" applyAlignment="1"><alignment horizontal="right" vertical="center" wrapText="1"/></xf>
    <xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyFont="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center" wrapText="1"/></xf>
    <xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyFont="1" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="center" wrapText="1"/></xf>
    <xf numFmtId="0" fontId="2" fillId="3" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf>
  </cellXfs>
</styleSheet>`;

function buildTableXlsx({ sheetName, headers, rows, widths, centerCols = [] }) {
  const sheetRows = [{ kind: 'header', cells: headers, height: 28 }];
  for (const r of rows) sheetRows.push({ kind: 'data', cells: r, height: 22 });
  return buildCustomXlsx({ sheetName, widths, sheetRows, centerCols });
}

function buildEquipmentGroupsXlsx(groups, headers, widths) {
  const sheetRows = [];
  const merges = [];
  for (const g of groups) {
    const rIdx = sheetRows.length + 1;
    const bannerCells = [g.label];
    while (bannerCells.length < headers.length) bannerCells.push('');
    sheetRows.push({ kind: 'banner', cells: bannerCells, height: 30 });
    merges.push(`A${rIdx}:${colLetter(headers.length)}${rIdx}`);
    sheetRows.push({ kind: 'header', cells: headers, height: 26 });
    for (const r of g.rows) {
      sheetRows.push({
        kind: 'equipment',
        cells: [r.asset_code || '', r.name || '', r.model || '', r.serial || '', r.location || ''],
        height: 22,
      });
    }
  }
  if (!sheetRows.length) {
    sheetRows.push({ kind: 'header', cells: headers, height: 26 });
  }
  return buildCustomXlsx({ sheetName: 'المعدات', widths, sheetRows, merges });
}

function buildCustomXlsx({ sheetName, widths, sheetRows, merges = [], centerCols = [] }) {
  const centerSet = new Set(centerCols);
  const colsXml = widths.map((w, i) =>
    `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('');

  const rowsXml = sheetRows.map((rowObj, idx) => {
    const rNum = idx + 1;
    const cellsXml = rowObj.cells.map((val, cIdx) => {
      const cNum = cIdx + 1;
      const ref = `${colLetter(cNum)}${rNum}`;
      let style = 2;
      if (rowObj.kind === 'banner') style = 5;
      else if (rowObj.kind === 'header') style = 1;
      else if (rowObj.kind === 'equipment' && cNum === 1) style = 4;
      else if (centerSet.has(cNum) || typeof val === 'number') style = 3;

      if (typeof val === 'number' && Number.isFinite(val) && rowObj.kind !== 'header' && rowObj.kind !== 'banner') {
        return `<c r="${ref}" s="${style}"><v>${val}</v></c>`;
      }
      const text = xmlEsc(val ?? '');
      return `<c r="${ref}" s="${style}" t="inlineStr"><is><t xml:space="preserve">${text}</t></is></c>`;
    }).join('');
    return `<row r="${rNum}" ht="${rowObj.height || 22}" customHeight="1">${cellsXml}</row>`;
  }).join('');

  const mergeXml = merges.length
    ? `<mergeCells count="${merges.length}">${merges.map((m) => `<mergeCell ref="${m}"/>`).join('')}</mergeCells>`
    : '';

  const sheetXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetViews><sheetView rightToLeft="1" workbookViewId="0"/></sheetViews>
  <cols>${colsXml}</cols>
  <sheetData>${rowsXml}</sheetData>
  ${mergeXml}
</worksheet>`;

  const safeSheet = xmlEsc(String(sheetName || 'Sheet1').slice(0, 31));
  const workbookXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"
          xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets><sheet name="${safeSheet}" sheetId="1" r:id="rId1"/></sheets>
</workbook>`;

  const wbRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`;

  const rootRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`;

  const contentTypesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
  <Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
  <Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
</Types>`;

  return buildZip([
    { name: '[Content_Types].xml', data: contentTypesXml },
    { name: '_rels/.rels', data: rootRelsXml },
    { name: 'xl/workbook.xml', data: workbookXml },
    { name: 'xl/_rels/workbook.xml.rels', data: wbRelsXml },
    { name: 'xl/styles.xml', data: STYLES_XML },
    { name: 'xl/worksheets/sheet1.xml', data: sheetXml },
  ]);
}

/* ---------------- Pure WebCrypto Web Push (RFC 8291 + RFC 8292 VAPID) ---------------- */

async function hmacSha256(keyBytes, dataBytes) {
  const key = await webcrypto.subtle.importKey('raw', keyBytes, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return Buffer.from(await webcrypto.subtle.sign('HMAC', key, dataBytes));
}

async function hkdfExtractAndExpand(salt, ikm, info, length) {
  const prk = await hmacSha256(salt, ikm);
  const infoAndOne = Buffer.concat([info, Buffer.from([1])]);
  const okm = await hmacSha256(prk, infoAndOne);
  return okm.subarray(0, length);
}

async function createVapidJwt(endpoint, subject, vapidPublicKey, vapidPrivateKey) {
  const u = new URL(endpoint);
  const aud = `${u.protocol}//${u.host}`;
  const pubRaw = b64urlDecode(vapidPublicKey); // 65 bytes uncompressed P-256 (0x04 || x || y)
  if (pubRaw.length !== 65 || pubRaw[0] !== 0x04) throw new Error('Invalid VAPID public key');
  const x = b64urlEncode(pubRaw.subarray(1, 33));
  const y = b64urlEncode(pubRaw.subarray(33, 65));
  const d = b64urlEncode(b64urlDecode(vapidPrivateKey));

  const ecKey = await webcrypto.subtle.importKey(
    'jwk',
    { kty: 'EC', crv: 'P-256', x, y, d, ext: true },
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['sign']
  );

  const header = b64urlEncode(JSON.stringify({ typ: 'JWT', alg: 'ES256' }));
  const payload = b64urlEncode(JSON.stringify({
    aud,
    exp: Math.floor(Date.now() / 1000) + 12 * 3600,
    sub: subject || 'mailto:admin@example.com',
  }));
  const unsigned = `${header}.${payload}`;
  const sig = Buffer.from(await webcrypto.subtle.sign(
    { name: 'ECDSA', hash: 'SHA-256' }, ecKey, Buffer.from(unsigned, 'utf8')
  ));
  return `vapid t=${unsigned}.${b64urlEncode(sig)}, k=${b64urlEncode(pubRaw)}`;
}

async function encryptWebPushPayload(subscription, plaintextString) {
  const uaPublic = b64urlDecode(subscription.keys.p256dh);
  const authSecret = b64urlDecode(subscription.keys.auth);

  const asKeyPair = await webcrypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const asPublicRaw = Buffer.from(await webcrypto.subtle.exportKey('raw', asKeyPair.publicKey));
  const uaPublicKey = await webcrypto.subtle.importKey('raw', uaPublic, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const ecdhSecret = Buffer.from(await webcrypto.subtle.deriveBits(
    { name: 'ECDH', public: uaPublicKey }, asKeyPair.privateKey, 256
  ));

  const keyInfo = Buffer.concat([Buffer.from('WebPush: info\0', 'ascii'), uaPublic, asPublicRaw]);
  const ikm = await hkdfExtractAndExpand(authSecret, ecdhSecret, keyInfo, 32);

  const salt = nodeCrypto.randomBytes(16);
  const cek = await hkdfExtractAndExpand(salt, ikm, Buffer.from('Content-Encoding: aes128gcm\0', 'ascii'), 16);
  const nonce = await hkdfExtractAndExpand(salt, ikm, Buffer.from('Content-Encoding: nonce\0', 'ascii'), 12);

  const plainWithDelimiter = Buffer.concat([Buffer.from(plaintextString, 'utf8'), Buffer.from([2])]);
  const aesKey = await webcrypto.subtle.importKey('raw', cek, { name: 'AES-GCM' }, false, ['encrypt']);
  const ciphertext = Buffer.from(await webcrypto.subtle.encrypt(
    { name: 'AES-GCM', iv: nonce }, aesKey, plainWithDelimiter
  ));

  const rsBuf = Buffer.alloc(4);
  rsBuf.writeUInt32BE(4096, 0);
  const header = Buffer.concat([salt, rsBuf, Buffer.from([asPublicRaw.length]), asPublicRaw]);
  return Buffer.concat([header, ciphertext]);
}

async function sendWebPush(subscription, payloadString, vapid, ttl = 172800) {
  const body = await encryptWebPushPayload(subscription, payloadString);
  const authHeader = await createVapidJwt(
    subscription.endpoint, vapid.subject, vapid.publicKey, vapid.privateKey
  );
  const res = await fetch(subscription.endpoint, {
    method: 'POST',
    headers: {
      'Authorization': authHeader,
      'Content-Encoding': 'aes128gcm',
      'Content-Type': 'application/octet-stream',
      'TTL': String(ttl),
    },
    body,
  });
  return { ok: res.ok, status: res.status };
}

module.exports = {
  randomHex,
  b64urlEncode,
  b64urlDecode,
  hashPin,
  verifyPin,
  signSid,
  unsignSid,
  parseCookies,
  serializeCookie,
  generateQrPng,
  buildTableXlsx,
  buildEquipmentGroupsXlsx,
  sendWebPush,
};
