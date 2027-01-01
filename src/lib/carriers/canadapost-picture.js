// The practice label drawn by the app itself, with its barcode.
import { localDay } from '../calendar-day.js';
import { escapeHtml } from '../html.js';
import { CANADAPOST_SERVICES, cleanPostalCode } from './canadapost-rates.js';

// Code 128 symbol patterns, one per code value 0-106. Each string is the six
// module widths of that symbol, starting with a bar and alternating
// bar/space; 106 (Stop) carries a seventh module for the termination bar.
// 103/104/105 are Start A/B/C.
const CODE128_PATTERNS = [
  '212222', '222122', '222221', '121223', '121322', '131222', '122213', '122312', '132212', '221213',
  '221312', '231212', '112232', '122132', '122231', '113222', '123122', '123221', '223211', '221132',
  '221231', '213212', '223112', '312131', '311222', '321122', '321221', '312212', '322112', '322211',
  '212123', '212321', '232121', '111323', '131123', '131321', '112313', '132113', '132311', '211313',
  '231113', '231311', '112133', '112331', '132131', '113123', '113321', '133121', '313121', '211331',
  '231131', '213113', '213311', '213131', '311123', '311321', '331121', '312113', '312311', '332111',
  '314111', '221411', '431111', '111224', '111422', '121124', '121421', '141122', '141221', '112214',
  '112412', '122114', '122411', '142112', '142211', '241211', '221114', '413111', '241112', '134111',
  '111242', '121142', '121241', '114212', '124112', '124211', '411212', '421112', '421211', '212141',
  '214121', '412121', '111143', '111341', '131141', '114113', '114311', '411113', '411311', '113141',
  '114131', '311141', '411131', '211412', '211214', '211232', '2331112'
];

const CODE128_START_B = 104;
const CODE128_START_C = 105;
const CODE128_STOP = 106;

/**
 * Encode a string as a real Code 128 symbol.
 *
 * This used to be a decorative pattern derived from a per-character hash — bars
 * that looked like a barcode and scanned as nothing. A courier label whose
 * barcode does not carry the tracking number is worse than one with no barcode
 * at all, because the failure only shows up at the counter.
 *
 * Numeric payloads of even length go through Set C (two digits per symbol,
 * which is what carrier labels use); everything else goes through Set B.
 * Returns null for input Code 128 cannot represent, so callers can fall back
 * to printing the number rather than drawing meaningless bars.
 *
 * @returns {{modules: string, codes: number[], checksum: number}|null}
 */
export function encodeCode128(text) {
  const value = String(text ?? '');
  if (!value) return null;

  const codes = [];
  const useSetC = /^\d+$/.test(value) && value.length >= 4 && value.length % 2 === 0;
  if (useSetC) {
    codes.push(CODE128_START_C);
    for (let i = 0; i < value.length; i += 2) codes.push(parseInt(value.slice(i, i + 2), 10));
  } else {
    codes.push(CODE128_START_B);
    for (const ch of value) {
      const point = ch.charCodeAt(0);
      // Set B covers ASCII 32-126. Anything else cannot be encoded, and
      // silently dropping it would produce a barcode for a different string.
      if (point < 32 || point > 126) return null;
      codes.push(point - 32);
    }
  }

  // Modulo-103 weighted checksum: start symbol x1, then position 1, 2, 3...
  let checksum = codes[0];
  for (let i = 1; i < codes.length; i++) checksum += codes[i] * i;
  checksum %= 103;
  codes.push(checksum);
  codes.push(CODE128_STOP);

  let modules = '';
  for (const code of codes) {
    const widths = CODE128_PATTERNS[code];
    if (!widths) return null;
    let isBar = true;
    for (const w of widths) {
      modules += (isBar ? '1' : '0').repeat(Number(w));
      isBar = !isBar;
    }
  }

  return { modules, codes, checksum };
}

/**
 * Draw a scannable Code 128 barcode as SVG <rect> elements.
 *
 * `width` is the full drawing width including the 10-module quiet zone Code 128
 * requires on each side; without it a scanner has nothing to lock onto, however
 * crisp the bars themselves are.
 */
export function generateCode128SvgBars(text, { x = 0, y = 0, width = 400, height = 80 } = {}) {
  // Set B has no lowercase problem, but Canada Post PINs are digits and the
  // callers pass formatted values ("7012 3456 ..."), so separators go first.
  const clean = String(text || '').replace(/[^A-Za-z0-9 \-]/g, '').replace(/\s+/g, '').toUpperCase();
  if (!clean) return '';

  const encoded = encodeCode128(clean);
  if (!encoded) return '';

  const QUIET_MODULES = 10;
  const totalModules = encoded.modules.length + QUIET_MODULES * 2;
  const moduleWidth = width / totalModules;
  const originX = x + QUIET_MODULES * moduleWidth;

  let rects = '';
  let runStart = -1;
  const flush = (endIndex) => {
    if (runStart < 0) return;
    const runWidth = (endIndex - runStart) * moduleWidth;
    rects += `<rect x="${(originX + runStart * moduleWidth).toFixed(3)}" y="${y}" width="${runWidth.toFixed(3)}" height="${height}" fill="#000000"/>`;
    runStart = -1;
  };
  for (let i = 0; i < encoded.modules.length; i++) {
    if (encoded.modules[i] === '1') {
      if (runStart < 0) runStart = i;
    } else {
      flush(i);
    }
  }
  flush(encoded.modules.length);

  return rects;
}

/**
 * Draw the app's own 4x6 reference copy of a shipment.
 *
 * This is NOT a mailable label and never was — only the PDF artifact Canada
 * Post returns can be presented at a counter. It is drawn so a shipment can be
 * reviewed, filed and reprinted offline, and it is marked on its face so a copy
 * that reaches a printer cannot be mistaken for the real thing. It used to
 * carry a "POSTAGE PAID / PORT PAYÉ" indicia and nothing to contradict it,
 * which is exactly the wrong way round.
 */
export function generateCanadaPostLabelSvg(/** @type {{ serviceCode?: string, serviceName?: string, trackingPin?: string, _shipmentId?: string, orderNum?: string, sender?: Record<string, any>, destination?: Record<string, any>, parcel?: Record<string, any>, customs?: any, declarationId?: string, customerNumber?: string }} */ {
  serviceCode = 'DOM.EP',
  serviceName = 'Expedited Parcel / Colis accéléré',
  trackingPin = '7012 3456 7890 1234',
  _shipmentId = '',
  orderNum = 'ORD-2026',
  sender = {},
  destination = {},
  parcel = {},
  customs = null,
  declarationId = '',
  customerNumber = ''
}) {
  const sfName = sender.name || 'Lyricalmyrical Books';
  const sfAddr1 = sender.address1 || '123 Main St';
  const sfAddr2 = sender.address2 || '';
  const sfCity = sender.city || 'Toronto';
  const sfProv = sender.province || 'ON';
  const sfZip = cleanPostalCode(sender.postalCode) || 'M4B 1B3';
  const sfPhone = sender.phone || '416-555-0199';

  const stName = destination.name || 'Customer';
  const stCompany = destination.company || '';
  const stAddr1 = destination.address1 || '';
  const stAddr2 = destination.address2 || '';
  const stCity = destination.city || '';
  const stState = destination.state || destination.province || '';
  const stZip = destination.postalCode || destination.zip || '';
  const stCountry = String(destination.countryCode || 'CA').toUpperCase();
  const stPhone = destination.phone || '';

  const weightKg = parseFloat(parcel.weightKg || 0.5).toFixed(3);
  const weightLb = (parseFloat(weightKg) * 2.20462).toFixed(2);
  const lengthCm = parseFloat(parcel.lengthCm || 20).toFixed(1);
  const widthCm = parseFloat(parcel.widthCm || 15).toFixed(1);
  const heightCm = parseFloat(parcel.heightCm || 2).toFixed(1);

  const cleanPin = String(trackingPin || '7012345678901234').replace(/[^0-9A-Z]/gi, '');
  const formattedPin = cleanPin.replace(/(\d{4})(?=\d)/g, '$1 ');
  const sName = CANADAPOST_SERVICES[serviceCode]?.name || serviceName || 'Expedited Parcel';
  const isCrossBorder = stCountry !== 'CA';
  const todayDate = localDay();

  const barcodeBars = generateCode128SvgBars(cleanPin, { x: 80, y: 590, width: 640, height: 110 });

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 1200" width="800" height="1200" style="background:#ffffff;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;">
    <!-- Outer Cut & Margin Border -->
    <rect x="15" y="15" width="770" height="1170" fill="#ffffff" stroke="#000000" stroke-width="4" rx="4"/>

    <!-- TOP HEADER: Canada Post Banner -->
    <rect x="15" y="15" width="770" height="95" fill="#D82A2A"/>
    <g transform="translate(35, 30)">
      <!-- Canada Post Maple Leaf Logo Symbol -->
      <path d="M25 5 L30 18 L44 14 L37 26 L50 33 L35 37 L38 52 L26 42 L24 55 L21 42 L10 52 L13 37 L0 33 L13 26 L6 14 L20 18 Z" fill="#ffffff"/>
      <text x="65" y="32" fill="#ffffff" font-size="24" font-weight="900" letter-spacing="1">CANADA POST</text>
      <text x="65" y="52" fill="#ffffff" font-size="16" font-weight="700" letter-spacing="0.5">POSTES CANADA</text>
    </g>

    <!-- REFERENCE-COPY BOX (occupies the footprint of a real indicia) -->
    <rect x="550" y="25" width="220" height="75" fill="#ffffff" stroke="#000000" stroke-width="2"/>
    <text x="660" y="45" font-size="12" font-weight="900" text-anchor="middle" fill="#B00020">NOT VALID FOR MAILING</text>
    <text x="660" y="61" font-size="9" font-weight="700" text-anchor="middle" fill="#B00020">REFERENCE COPY / COPIE DE RÉFÉRENCE</text>
    <text x="660" y="78" font-size="9" font-weight="600" text-anchor="middle" fill="#333333">Cust #: ${escapeXml(customerNumber || '—')} · ${todayDate}</text>

    <!-- SERVICE NAME STRIP -->
    <rect x="15" y="110" width="770" height="50" fill="#000000"/>
    <text x="400" y="143" fill="#ffffff" font-size="22" font-weight="900" text-anchor="middle" letter-spacing="1.5">${escapeXml(sName.toUpperCase())}</text>

    <!-- SENDER & ROUTING SECTION -->
    <line x1="15" y1="230" x2="785" y2="230" stroke="#000000" stroke-width="2"/>
    <g transform="translate(35, 175)">
      <text x="0" y="0" font-size="10" font-weight="800" fill="#666666" text-transform="uppercase">FROM / EXPÉDITEUR:</text>
      <text x="0" y="16" font-size="13" font-weight="700" fill="#000000">${escapeXml(sfName)}</text>
      <text x="0" y="32" font-size="11" font-weight="500" fill="#000000">${escapeXml(sfAddr1)}${sfAddr2 ? ` · ${escapeXml(sfAddr2)}` : ''}</text>
      <text x="0" y="47" font-size="11" font-weight="600" fill="#000000">${escapeXml(sfCity)}, ${escapeXml(sfProv)} ${escapeXml(sfZip)} CANADA · ${escapeXml(sfPhone)}</text>
    </g>

    <!-- 2D DataMatrix Simulation Block -->
    <g transform="translate(670, 170)">
      <rect x="0" y="0" width="50" height="50" fill="#000000"/>
      <rect x="6" y="6" width="38" height="38" fill="#ffffff"/>
      <rect x="12" y="12" width="26" height="26" fill="#000000"/>
      <rect x="18" y="18" width="14" height="14" fill="#ffffff"/>
      <rect x="22" y="22" width="6" height="6" fill="#000000"/>
    </g>

    <!-- RECIPIENT (SHIP TO) LARGE BLOCK -->
    <rect x="25" y="240" width="750" height="240" fill="#f8f9fa" stroke="#000000" stroke-width="2"/>
    <g transform="translate(50, 275)">
      <text x="0" y="0" font-size="12" font-weight="900" fill="#D82A2A" letter-spacing="1">SHIP TO / LIVRER À:</text>
      <text x="0" y="32" font-size="24" font-weight="900" fill="#000000">${escapeXml(stName.toUpperCase())}</text>
      ${stCompany ? `<text x="0" y="58" font-size="15" font-weight="700" fill="#333333">${escapeXml(stCompany.toUpperCase())}</text>` : ''}
      <text x="0" y="${stCompany ? 84 : 68}" font-size="20" font-weight="800" fill="#000000">${escapeXml(stAddr1.toUpperCase())}</text>
      ${stAddr2 ? `<text x="0" y="${stCompany ? 110 : 94}" font-size="18" font-weight="700" fill="#000000">${escapeXml(stAddr2.toUpperCase())}</text>` : ''}
      <text x="0" y="${stCompany ? (stAddr2 ? 140 : 118) : (stAddr2 ? 124 : 102)}" font-size="22" font-weight="900" fill="#000000">${escapeXml(stCity.toUpperCase())} ${escapeXml(stState.toUpperCase())}  ${escapeXml(stZip.toUpperCase())}</text>
      <text x="0" y="${stCompany ? (stAddr2 ? 172 : 150) : (stAddr2 ? 156 : 134)}" font-size="18" font-weight="900" fill="#000000">${escapeXml(stCountry === 'CA' ? 'CANADA' : (stCountry === 'US' ? 'UNITED STATES (USA)' : stCountry))}${stPhone ? ` · TEL: ${escapeXml(stPhone)}` : ''}</text>
    </g>

    <!-- POSTAL CODE HIGHLIGHT CHIP -->
    <rect x="580" y="375" width="180" height="90" fill="#000000" rx="4"/>
    <text x="670" y="405" font-size="11" font-weight="800" fill="#ffffff" text-anchor="middle">POSTAL / ZIP</text>
    <text x="670" y="445" font-size="26" font-weight="900" fill="#ffffff" text-anchor="middle" letter-spacing="1.5">${escapeXml(stZip.toUpperCase())}</text>

    <!-- PARCEL SPECS & ORDER REFERENCE STRIP -->
    <line x1="15" y1="495" x2="785" y2="495" stroke="#000000" stroke-width="2"/>
    <g transform="translate(40, 525)">
      <text x="0" y="0" font-size="12" font-weight="700" fill="#333333">WEIGHT: <tspan font-weight="900" fill="#000000">${weightKg} kg (${weightLb} lbs)</tspan></text>
      <text x="260" y="0" font-size="12" font-weight="700" fill="#333333">DIMS: <tspan font-weight="900" fill="#000000">${lengthCm} × ${widthCm} × ${heightCm} cm</tspan></text>
      <text x="520" y="0" font-size="12" font-weight="700" fill="#333333">REF: <tspan font-weight="900" fill="#000000">${escapeXml(orderNum || 'BOOK-ORDER')}</tspan></text>
    </g>
    <line x1="15" y1="545" x2="785" y2="545" stroke="#000000" stroke-width="2"/>

    <!-- MAIN TRACKING BARCODE -->
    <g id="cp-barcode-group">
      ${barcodeBars}
    </g>

    <!-- TRACKING PIN NUMBER DISPLAY -->
    <text x="400" y="730" font-size="22" font-weight="900" fill="#000000" text-anchor="middle" letter-spacing="3">${formattedPin}</text>
    <text x="400" y="750" font-size="11" font-weight="700" fill="#666666" text-anchor="middle">CANADA POST TRACKING PIN / N° DE SUIVI</text>

    <line x1="15" y1="770" x2="785" y2="770" stroke="#000000" stroke-width="3"/>

    <!-- CUSTOMS & US ZONOS DUTY PREPAYMENT SECTION (If Applicable) -->
    ${customsPart({ customs, declarationId, sfName, isCrossBorder, todayDate })}

    <!-- Drawn last so it survives on top of every block above, including in
         print. Non-interactive and translucent enough to leave the sheet
         readable while making its status impossible to miss. -->
    <g opacity="0.16" transform="rotate(-32 400 600)" style="pointer-events:none;">
      <text x="400" y="560" font-size="86" font-weight="900" fill="#B00020" text-anchor="middle" letter-spacing="4">REFERENCE COPY</text>
      <text x="400" y="650" font-size="58" font-weight="900" fill="#B00020" text-anchor="middle" letter-spacing="3">NOT FOR MAILING</text>
    </g>
  </svg>`;
}

/** The customs part of the label, or the plain one for Canada. */
function customsPart({ customs, declarationId, sfName, isCrossBorder, todayDate }) {
  return isCrossBorder ? `
      <rect x="25" y="785" width="750" height="375" fill="#fcfcfd" stroke="#000000" stroke-width="2"/>
      <g transform="translate(45, 815)">
        <rect x="-10" y="-20" width="730" height="35" fill="#2d3748"/>
        <text x="355" y="3" font-size="13" font-weight="900" fill="#ffffff" text-anchor="middle" letter-spacing="1">CUSTOMS DECLARATION / DÉCLARATION EN DOUANE — CN22</text>
        
        <text x="0" y="45" font-size="12" font-weight="700" fill="#000000">CONTENTS: <tspan font-weight="800">${escapeXml(customs?.description || 'Printed Books / Livres imprimés')}</tspan></text>
        <text x="420" y="45" font-size="12" font-weight="700" fill="#000000">TARIFF HS: <tspan font-weight="900">${escapeXml(customs?.hsCode || '490199')}</tspan></text>
        
        <text x="0" y="75" font-size="12" font-weight="700" fill="#000000">QTY: <tspan font-weight="800">${Math.max(1, parseInt(customs?.quantity || 1, 10) || 1)}</tspan> · VALUE: <tspan font-weight="900">$${(parseFloat(customs?.declaredValue || 25) * Math.max(1, parseInt(customs?.quantity || 1, 10) || 1)).toFixed(2)} CAD</tspan></text>
        <text x="420" y="75" font-size="12" font-weight="700" fill="#000000">ORIGIN: <tspan font-weight="800">CANADA (CA)</tspan></text>
        
        ${declarationId ? `
          <rect x="0" y="100" width="710" height="65" fill="#e6fffa" stroke="#319795" stroke-width="2" rx="4"/>
          <text x="20" y="125" font-size="11" font-weight="900" fill="#234e52" letter-spacing="0.5">🇺🇸 US DUTIES &amp; TAXES PREPAID (DDP MANDATE)</text>
          <text x="20" y="148" font-size="14" font-weight="900" fill="#1d4044">ZONOS DECLARATION ID: <tspan fill="#285e61" font-family="'DM Mono', monospace">${escapeXml(declarationId)}</tspan></text>
        ` : ''}

        <text x="0" y="${declarationId ? 195 : 130}" font-size="10" font-weight="600" fill="#4a5568">I certify that the particulars given in this declaration are correct and that this item does not contain any dangerous articles.</text>
        <text x="0" y="${declarationId ? 215 : 150}" font-size="11" font-weight="700" fill="#000000">Signer: ${escapeXml(sfName)} · Date: ${todayDate}</text>
      </g>
    ` : `
      <g transform="translate(45, 820)">
        <rect x="0" y="0" width="710" height="330" fill="#f7fafc" stroke="#e2e8f0" stroke-width="2" rx="4"/>
        <text x="355" y="80" font-size="16" font-weight="800" fill="#2d3748" text-anchor="middle">DOMESTIC CANADIAN SHIPMENT</text>
        <text x="355" y="110" font-size="13" font-weight="600" fill="#718096" text-anchor="middle">Official Canada Post barcoded delivery standard</text>
        <text x="355" y="160" font-size="12" font-weight="700" fill="#4a5568" text-anchor="middle">Drop off at any Canada Post outlet or red street letter box</text>
        <g transform="translate(255, 200)">
          <rect x="0" y="0" width="200" height="40" fill="#D82A2A" rx="4"/>
          <text x="100" y="25" font-size="13" font-weight="900" fill="#ffffff" text-anchor="middle">POSTES CANADA</text>
        </g>
      </g>
    `;
}

/**
 * Generate a Blob from SVG string suitable for printing or downloading
 */
export function generateClientCanadaPostLabelBlob(shipmentDetails) {
  const svgText = generateCanadaPostLabelSvg(shipmentDetails);
  return new Blob([svgText], { type: 'image/svg+xml;charset=utf-8' });
}

// The label is SVG (XML); the shared escaper's &#39; is as valid there as
// &apos;. Any falsy value (0, false, NaN) prints as nothing, not its string form.
const escapeXml = (unsafe) => escapeHtml(unsafe || '');
