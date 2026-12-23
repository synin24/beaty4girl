const SHEET_API_URL = 'https://script.google.com/macros/s/AKfycbygGbtpB1HZiQG2rPPUYHNJ8mTGmHS-dwN6tudqSdU17Ih4s9Itv5lfGlrwrdmmivqmmg/exec';
        const SYNC_TOKEN = 'CHANGE_THIS_TOKEN_123'; 
(() => {
    
    "use strict";

    // --- Thai PromptPay EMVCo QR Payload Builder ---
    function crc16Ccitt(str) {
        let crc = 0xffff;
        for (let i = 0; i < str.length; i++) {
            crc ^= str.charCodeAt(i) << 8;
            for (let j = 0; j < 8; j++) {
                crc = (crc & 0x8000) ? ((crc << 1) ^ 0x1021) : (crc << 1);
                crc &= 0xffff;
            }
        }
        return crc.toString(16).toUpperCase().padStart(4, "0");
    }

    function tlv(tag, value) {
        const len = String(value.length).padStart(2, "0");
        return `${tag}${len}${value}`;
    }

    function formatPromptPayTarget(target) {
        const digits = String(target || "").replace(/\D/g, "");
        if (digits.length === 13) {
            return tlv("02", digits);
        }
        // Standard 10-digit Thai mobile number -> 0066 + 9 digits
        const normalized = digits.startsWith("0") ? `0066${digits.slice(1)}` : digits;
        return tlv("01", normalized);
    }

    function buildPromptPayPayload(target, amount) {
        const numericAmount = Number(amount || 0);
        const merchantInfo = tlv("00", "A000000677010111") + formatPromptPayTarget(target);

        const parts = [
            tlv("00", "01"),
            tlv("01", numericAmount > 0 ? "12" : "11"),
            tlv("29", merchantInfo),
            tlv("53", "764")
        ];

        if (numericAmount > 0) {
            parts.push(tlv("54", numericAmount.toFixed(2)));
        }

        parts.push(tlv("58", "TH"));

        const payloadWithoutCrc = parts.join("") + "6304";
        return payloadWithoutCrc + crc16Ccitt(payloadWithoutCrc);
    }

    // --- Pure JS QR Code Encoder (Byte Mode, ECC Level M, Versions 1-10) ---
    const GF_EXP = new Uint8Array(512);
    const GF_LOG = new Uint8Array(256);
    (() => {
        let x = 1;
        for (let i = 0; i < 255; i++) {
            GF_EXP[i] = x;
            GF_LOG[x] = i;
            x <<= 1;
            if (x & 0x100) x ^= 0x11d;
        }
        for (let i = 255; i < 512; i++) {
            GF_EXP[i] = GF_EXP[i - 255];
        }
    })();

    function gfMul(a, b) {
        if (a === 0 || b === 0) return 0;
        return GF_EXP[GF_LOG[a] + GF_LOG[b]];
    }

    function rsGeneratorPoly(degree) {
        let poly = [1];
        for (let i = 0; i < degree; i++) {
            const next = new Array(poly.length + 1).fill(0);
            const root = GF_EXP[i];
            for (let j = 0; j < poly.length; j++) {
                next[j] ^= poly[j];
                next[j + 1] ^= gfMul(poly[j], root);
            }
            poly = next;
        }
        return poly;
    }

    function rsEncode(data, ecCount) {
        const gen = rsGeneratorPoly(ecCount);
        const res = new Uint8Array(data.length + ecCount);
        res.set(data, 0);
        for (let i = 0; i < data.length; i++) {
            const factor = res[i];
            if (factor !== 0) {
                for (let j = 0; j < gen.length; j++) {
                    res[i + j] ^= gfMul(gen[j], factor);
                }
            }
        }
        return res.slice(data.length);
    }

    // Version specs for ECC Level M (Versions 1..10)
    const VERSION_SPECS_M = [
        null,
        { v: 1, cap: 14, ecPerBlock: 10, blocks: [16], align: [], remainder: 0 },
        { v: 2, cap: 26, ecPerBlock: 16, blocks: [28], align: [6, 18], remainder: 7 },
        { v: 3, cap: 42, ecPerBlock: 26, blocks: [44], align: [6, 22], remainder: 7 },
        { v: 4, cap: 62, ecPerBlock: 18, blocks: [32, 32], align: [6, 26], remainder: 7 },
        { v: 5, cap: 84, ecPerBlock: 24, blocks: [43, 43], align: [6, 30], remainder: 7 },
        { v: 6, cap: 106, ecPerBlock: 16, blocks: [27, 27, 27, 27], align: [6, 34], remainder: 7 },
        { v: 7, cap: 122, ecPerBlock: 18, blocks: [31, 31, 31, 31], align: [6, 22, 38], remainder: 0 },
        { v: 8, cap: 152, ecPerBlock: 22, blocks: [38, 38, 39, 39], align: [6, 24, 42], remainder: 0 },
        { v: 9, cap: 180, ecPerBlock: 22, blocks: [36, 36, 36, 37, 37], align: [6, 26, 46], remainder: 0 },
        { v: 10, cap: 213, ecPerBlock: 26, blocks: [43, 43, 43, 43, 44], align: [6, 28, 50], remainder: 0 }
    ];

    // Precomputed 15-bit format info for ECC Level M (00) + mask 0..7
    const FORMAT_BITS_M = [
        0x5412, 0x5125, 0x5e7c, 0x5b4b,
        0x45f9, 0x40ce, 0x4f97, 0x4aa0
    ];

    // Precomputed 18-bit version info for Versions 7..10
    const VERSION_BITS = {
        7: 0x07c94,
        8: 0x085bc,
        9: 0x09a99,
        10: 0x0a4d3
    };

    function encodeDataBytes(text, spec) {
        const bytes = new TextEncoder().encode(text);
        const totalDataCodewords = spec.blocks.reduce((a, b) => a + b, 0);
        const bits = [];

        const pushBits = (val, len) => {
            for (let i = len - 1; i >= 0; i--) {
                bits.push((val >> i) & 1);
            }
        };

        // Byte mode indicator (0100)
        pushBits(0b0100, 4);
        // Character count indicator (8 bits for V1-9, 16 bits for V10+)
        pushBits(bytes.length, spec.v <= 9 ? 8 : 16);
        for (let i = 0; i < bytes.length; i++) {
            pushBits(bytes[i], 8);
        }

        const totalBits = totalDataCodewords * 8;
        const terminatorLen = Math.min(4, totalBits - bits.length);
        pushBits(0, terminatorLen);

        while (bits.length % 8 !== 0) {
            bits.push(0);
        }

        const codewords = [];
        for (let i = 0; i < bits.length; i += 8) {
            let b = 0;
            for (let j = 0; j < 8; j++) {
                b = (b << 1) | bits[i + j];
            }
            codewords.push(b);
        }

        const pads = [0xec, 0x11];
        let padIdx = 0;
        while (codewords.length < totalDataCodewords) {
            codewords.push(pads[padIdx % 2]);
            padIdx++;
        }

        // Split into RS blocks & interleave
        const dataBlocks = [];
        const ecBlocks = [];
        let offset = 0;
        for (const blockLen of spec.blocks) {
            const slice = codewords.slice(offset, offset + blockLen);
            offset += blockLen;
            dataBlocks.push(slice);
            ecBlocks.push(Array.from(rsEncode(slice, spec.ecPerBlock)));
        }

        const finalBits = [];
        const pushByte = (b) => {
            for (let i = 7; i >= 0; i--) finalBits.push((b >> i) & 1);
        };

        const maxDataLen = Math.max(...spec.blocks);
        for (let i = 0; i < maxDataLen; i++) {
            for (const blk of dataBlocks) {
                if (i < blk.length) pushByte(blk[i]);
            }
        }
        for (let i = 0; i < spec.ecPerBlock; i++) {
            for (const blk of ecBlocks) {
                pushByte(blk[i]);
            }
        }
        for (let i = 0; i < spec.remainder; i++) {
            finalBits.push(0);
        }

        return finalBits;
    }

    function createMatrix(size) {
        return Array.from({ length: size }, () => new Int8Array(size).fill(-1));
    }

    function placeFinder(modules, reserved, row, col) {
        const size = modules.length;
        for (let r = -1; r <= 7; r++) {
            for (let c = -1; c <= 7; c++) {
                const rr = row + r;
                const cc = col + c;
                if (rr < 0 || rr >= size || cc < 0 || cc >= size) continue;
                const isBorder = r === -1 || r === 7 || c === -1 || c === 7;
                const isOuter = r === 0 || r === 6 || c === 0 || c === 6;
                const isInner = r >= 2 && r <= 4 && c >= 2 && c <= 4;
                modules[rr][cc] = (!isBorder && (isOuter || isInner)) ? 1 : 0;
                reserved[rr][cc] = 1;
            }
        }
    }

    function placeAlignment(modules, reserved, row, col) {
        for (let r = -2; r <= 2; r++) {
            for (let c = -2; c <= 2; c++) {
                const isDark = Math.abs(r) === 2 || Math.abs(c) === 2 || (r === 0 && c === 0);
                modules[row + r][col + c] = isDark ? 1 : 0;
                reserved[row + r][col + c] = 1;
            }
        }
    }

    function applyFormatAndVersion(modules, maskPattern, version) {
        const size = modules.length;
        const fmt = FORMAT_BITS_M[maskPattern];
        for (let i = 0; i < 15; i++) {
            const bit = (fmt >> i) & 1;
            // Vertical & horizontal around top-left
            if (i < 6) modules[i][8] = bit;
            else if (i < 8) modules[i + 1][8] = bit;
            else modules[size - 15 + i][8] = bit;

            if (i < 8) modules[8][size - 1 - i] = bit;
            else if (i < 9) modules[8][15 - i] = bit;
            else modules[8][14 - i] = bit;
        }

        if (version >= 7 && VERSION_BITS[version]) {
            const vBits = VERSION_BITS[version];
            for (let i = 0; i < 18; i++) {
                const bit = (vBits >> i) & 1;
                const r = Math.floor(i / 3);
                const c = size - 11 + (i % 3);
                modules[r][c] = bit;
                modules[c][r] = bit;
            }
        }
    }

    function maskCondition(mask, r, c) {
        switch (mask) {
            case 0: return (r + c) % 2 === 0;
            case 1: return r % 2 === 0;
            case 2: return c % 3 === 0;
            case 3: return (r + c) % 3 === 0;
            case 4: return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0;
            case 5: return ((r * c) % 2) + ((r * c) % 3) === 0;
            case 6: return (((r * c) % 2) + ((r * c) % 3)) % 2 === 0;
            case 7: return (((r + c) % 2) + ((r * c) % 3)) % 2 === 0;
            default: return false;
        }
    }

    function scoreMatrix(modules) {
        const size = modules.length;
        let penalty = 0;

        // Rule 1: 5+ consecutive same-color modules
        for (let r = 0; r < size; r++) {
            let run = 1;
            for (let c = 1; c < size; c++) {
                if (modules[r][c] === modules[r][c - 1]) {
                    run++;
                } else {
                    if (run >= 5) penalty += 3 + (run - 5);
                    run = 1;
                }
            }
            if (run >= 5) penalty += 3 + (run - 5);
        }
        for (let c = 0; c < size; c++) {
            let run = 1;
            for (let r = 1; r < size; r++) {
                if (modules[r][c] === modules[r - 1][c]) {
                    run++;
                } else {
                    if (run >= 5) penalty += 3 + (run - 5);
                    run = 1;
                }
            }
            if (run >= 5) penalty += 3 + (run - 5);
        }

        // Rule 2: 2x2 blocks
        for (let r = 0; r < size - 1; r++) {
            for (let c = 0; c < size - 1; c++) {
                const v = modules[r][c];
                if (v === modules[r][c + 1] && v === modules[r + 1][c] && v === modules[r + 1][c + 1]) {
                    penalty += 3;
                }
            }
        }

        // Rule 3: Finder-like patterns
        const checkPattern = (arr) => {
            for (let i = 0; i <= arr.length - 11; i++) {
                if (
                    arr[i] === 1 && arr[i + 1] === 0 && arr[i + 2] === 1 && arr[i + 3] === 1 &&
                    arr[i + 4] === 1 && arr[i + 5] === 0 && arr[i + 6] === 1 &&
                    arr[i + 7] === 0 && arr[i + 8] === 0 && arr[i + 9] === 0 && arr[i + 10] === 0
                ) penalty += 40;
                if (
                    arr[i] === 0 && arr[i + 1] === 0 && arr[i + 2] === 0 && arr[i + 3] === 0 &&
                    arr[i + 4] === 1 && arr[i + 5] === 0 && arr[i + 6] === 1 &&
                    arr[i + 7] === 1 && arr[i + 8] === 1 && arr[i + 9] === 0 && arr[i + 10] === 1
                ) penalty += 40;
            }
        };
        for (let r = 0; r < size; r++) checkPattern(modules[r]);
        for (let c = 0; c < size; c++) {
            const colArr = [];
            for (let r = 0; r < size; r++) colArr.push(modules[r][c]);
            checkPattern(colArr);
        }

        // Rule 4: Dark ratio
        let darkCount = 0;
        for (let r = 0; r < size; r++) {
            for (let c = 0; c < size; c++) {
                if (modules[r][c] === 1) darkCount++;
            }
        }
        const percent = (darkCount * 100) / (size * size);
        const prev5 = Math.floor(percent / 5) * 5;
        const next5 = Math.ceil(percent / 5) * 5;
        penalty += Math.min(Math.abs(prev5 - 50) / 5, Math.abs(next5 - 50) / 5) * 10;

        return penalty;
    }

    function generateQrMatrix(text) {
        const byteLen = new TextEncoder().encode(text).length;
        const spec = VERSION_SPECS_M.find((s) => s && s.cap >= byteLen);
        if (!spec) {
            throw new Error("QR payload too long");
        }

        const size = spec.v * 4 + 17;
        const baseModules = createMatrix(size);
        const reserved = createMatrix(size);

        // Finder patterns
        placeFinder(baseModules, reserved, 0, 0);
        placeFinder(baseModules, reserved, 0, size - 7);
        placeFinder(baseModules, reserved, size - 7, 0);

        // Timing patterns
        for (let i = 8; i < size - 8; i++) {
            const bit = i % 2 === 0 ? 1 : 0;
            if (reserved[6][i] === -1) {
                baseModules[6][i] = bit;
                reserved[6][i] = 1;
            }
            if (reserved[i][6] === -1) {
                baseModules[i][6] = bit;
                reserved[i][6] = 1;
            }
        }

        // Dark module
        baseModules[size - 8][8] = 1;
        reserved[size - 8][8] = 1;

        // Alignment patterns
        for (const r of spec.align) {
            for (const c of spec.align) {
                if (reserved[r][c] === 1) continue;
                placeAlignment(baseModules, reserved, r, c);
            }
        }

        // Reserve format info areas
        for (let i = 0; i < 9; i++) {
            if (reserved[8][i] === -1) reserved[8][i] = 1;
            if (reserved[i][8] === -1) reserved[i][8] = 1;
        }
        for (let i = 0; i < 8; i++) {
            if (reserved[8][size - 1 - i] === -1) reserved[8][size - 1 - i] = 1;
            if (reserved[size - 1 - i][8] === -1) reserved[size - 1 - i][8] = 1;
        }

        // Reserve version info areas (V7+)
        if (spec.v >= 7) {
            for (let r = 0; r < 6; r++) {
                for (let c = size - 11; c < size - 8; c++) {
                    reserved[r][c] = 1;
                    reserved[c][r] = 1;
                }
            }
        }

        // Place data bits in zig-zag
        const bits = encodeDataBytes(text, spec);
        let bitIdx = 0;
        let dirUp = true;
        for (let col = size - 1; col > 0; col -= 2) {
            if (col === 6) col--; // Skip vertical timing column
            for (let step = 0; step < size; step++) {
                const r = dirUp ? size - 1 - step : step;
                for (let dc = 0; dc < 2; dc++) {
                    const c = col - dc;
                    if (reserved[r][c] !== 1) {
                        baseModules[r][c] = bitIdx < bits.length ? bits[bitIdx++] : 0;
                    }
                }
            }
            dirUp = !dirUp;
        }

        // Pick best mask pattern
        let bestMask = 0;
        let bestScore = Infinity;
        let bestMatrix = null;

        for (let mask = 0; mask < 8; mask++) {
            const candidate = baseModules.map((row) => Int8Array.from(row));
            for (let r = 0; r < size; r++) {
                for (let c = 0; c < size; c++) {
                    if (reserved[r][c] !== 1 && maskCondition(mask, r, c)) {
                        candidate[r][c] ^= 1;
                    }
                }
            }
            applyFormatAndVersion(candidate, mask, spec.v);
            const score = scoreMatrix(candidate);
            if (score < bestScore) {
                bestScore = score;
                bestMask = mask;
                bestMatrix = candidate;
            }
        }

        return bestMatrix;
    }

    function createQrSvg(text, options = {}) {
        const sizePx = options.size || 180;
        const fg = options.fg || "#2b1d20";
        const bg = options.bg || "#ffffff";
        const quiet = options.quiet ?? 3;

        const matrix = generateQrMatrix(text);
        const count = matrix.length;
        const total = count + quiet * 2;

        let path = "";
        for (let r = 0; r < count; r++) {
            for (let c = 0; c < count; c++) {
                if (matrix[r][c] === 1) {
                    path += `M${c + quiet},${r + quiet}h1v1h-1z`;
                }
            }
        }

        const svgNS = "http://www.w3.org/2000/svg";
        const svg = document.createElementNS(svgNS, "svg");
        svg.setAttribute("viewBox", `0 0 ${total} ${total}`);
        svg.setAttribute("width", String(sizePx));
        svg.setAttribute("height", String(sizePx));
        svg.setAttribute("shape-rendering", "crispEdges");
        svg.setAttribute("role", "img");
        svg.setAttribute("aria-label", "PromptPay QR Code");

        const bgRect = document.createElementNS(svgNS, "rect");
        bgRect.setAttribute("width", String(total));
        bgRect.setAttribute("height", String(total));
        bgRect.setAttribute("fill", bg);

        const pathEl = document.createElementNS(svgNS, "path");
        pathEl.setAttribute("d", path);
        pathEl.setAttribute("fill", fg);

        svg.append(bgRect, pathEl);
        return svg;
    }

    window.BFGQR = {
        buildPromptPayPayload,
        generateQrMatrix,
        createQrSvg
    };
})();


const PRODUCT_CATEGORIES = [
    {
        id: "skincare",
        title: "Skincare",
        subtitle: "Gentle Daily Skincare",
        items: [
            {
                id: "rosewater-toner",
                name: "Rosewater Hydrating Toner",
                tag: "Toner",
                price: 390,
                netContent: "150 ml",
                stock: 24,
                image: "assets/rosetoner.webp.jpeg",
                description: "Rosewater toner that deeply hydrates and soothes sensitive skin."
            },
            {
                id: "vitamin-c-serum",
                name: "Glow Boost Vitamin C Serum",
                tag: "Serum",
                price: 290,
                netContent: "30 ml",
                stock: 18,
                image: "assets/vitamincserum.webp.jpeg",
                description: "Concentrated vitamin C serum that brightens complexion and visibly fades dark spots."
            },
            {
                id: "hyaluronic-gel-cream",
                name: "Hyaluronic Moisture Gel Cream",
                tag: "Gel Cream",
                price: 399,
                netContent: "40 g",
                stock: 27,
                image: "assets/gelcream.webp.jpeg",
                description: "Lightweight hyaluronic gel cream that locks in hydration for plump, dewy skin all day."
            },
            {
                id: "micellar-cleansing-water",
                name: "Gentle Micellar Cleansing Water",
                tag: "Cleanser",
                price: 199,
                netContent: "120 ml",
                stock: 35,
                image: "assets/cleansingwater.webp.jpeg",
                description: "Gentle micellar cleansing water that effortlessly removes makeup without stinging the eyes."
            },
            {
                id: "tone-up-sunscreen",
                name: "UV Velvet Tone-Up Sunscreen SPF50+ PA++++",
                tag: "Sunscreen",
                price: 349,
                netContent: "250 ml",
                stock: 16,
                image: "assets/sunsgreen.webp.jpeg",
                description: "Velvety sunscreen that softly brightens skin by one tone as a smooth base before makeup."
            },
            {
                id: "daily-uv-face-sunscreen",
                name: "Daily UV Defense Sunscreen Fluid",
                tag: "Face Sunscreen",
                price: 289,
                netContent: "150 ml",
                stock: 22,
                image: "assets/dailyuv-sunscreen.webp.jpg",
                description: "Lightweight daily UV sunscreen fluid for comfortable everyday face protection."
            },
            {
                id: "aloe-snail-sleeping-mask",
                name: "Soothing Aloe & Snail Sleeping Mask",
                tag: "Sleeping Mask",
                price: 189,
                netContent: "130 g",
                stock: 19,
                image: "assets/sleepingmaks.webp.jpeg",
                description: "Overnight recovery sleeping mask that calms redness and delivers an instant boost of moisture."
            },
            {
                id: "ceramide-barrier-lotion",
                name: "Ceramide Barrier Repair Lotion",
                tag: "Lotion",
                price: 189,
                netContent: "150 ml",
                stock: 25,
                image: "assets/lotion150ml.webp.png",
                description: "Barrier-strengthening lotion formulated to protect and comfort delicate, sensitive skin."
            },
            {
                id: "ceramide-barrier-lotion-large",
                name: "Ceramide Barrier Repair Lotion",
                tag: "Lotion",
                price: 389,
                netContent: "350 ml",
                stock: 12,
                image: "assets/lotion350ml.webp.png",
                description: "Barrier-strengthening lotion formulated to protect and comfort delicate, sensitive skin."
            }
        ]
    },
    {
        id: "face",
        title: "Face & Base Makeup",
        subtitle: "Complexion & Cheek",
        items: [
            {
                id: "cushion-foundation",
                name: "Velvet Soft Cushion Foundation",
                tag: "Cushion",
                price: 259,
                netContent: "25 g",
                stock: 20,
                image: "assets/cushion.webp.jpeg",
                images: [
                    "assets/cushion01.webp.jpeg",
                    "assets/cushion02.webp.jpeg",
                    "assets/cushion03.webp.jpeg",
                    "assets/cushion04.webp.jpeg"
                ],
                shades: [
                    {
                        code: "#01",
                        label: "[#01] Ivory Glow (Fair Pink Undertone)",
                        color: "#F9E2DC",
                        image: "assets/cushion01.webp.jpeg",
                        description: "Ideal for fair skin, imparting a bright, healthy, rosy-glow finish."
                    },
                    {
                        code: "#02",
                        label: "[#02] Vanilla Beige (Fair Warm Undertone)",
                        color: "#F3DEC7",
                        image: "assets/cushion02.webp.jpeg",
                        description: "Ideal for light skin with warm undertones, blending seamlessly with Asian skin tones."
                    },
                    {
                        code: "#03",
                        label: "[#03] Natural Sand (Medium / Neutral Tan)",
                        color: "#DFBA98",
                        image: "assets/cushion03.webp.jpeg",
                        description: "Made for medium to light-tan skin, delivering an even, natural finish without looking ashy."
                    },
                    {
                        code: "#04",
                        label: "[#04] Warm Honey (Deep / Sun-Kissed Tan)",
                        color: "#C4926B",
                        image: "assets/cushion04.webp.jpeg",
                        description: "Crafted for deep warm skin tones, creating a naturally radiant, sun-kissed glow."
                    }
                ]
            },
            {
                id: "setting-powder",
                name: "Silky Translucent Setting Powder",
                tag: "Setting Powder",
                price: 179,
                netContent: "20 g",
                stock: 31,
                image: "assets/powder.webp.jpeg",
                images: [
                    "assets/powder01.webp.jpeg",
                    "assets/powder02.webp.jpeg",
                    "assets/powder03.webp.jpeg"
                ],
                shades: [
                    {
                        code: "#01",
                        label: "[#01] Sheer Translucent (Universal Clear)",
                        color: "#FAF6F3",
                        image: "assets/powder01.webp.jpeg",
                        description: "Weightless translucent powder suitable for all skin tones; sets makeup without altering foundation shade."
                    },
                    {
                        code: "#02",
                        label: "[#02] Soft Pink Glow (Luminous Pearl Pink)",
                        color: "#F6DCE1",
                        image: "assets/powder02.webp.jpeg",
                        description: "Softly blurs pores while brightening skin with a delicate, rosy pearlescent glow."
                    },
                    {
                        code: "#03",
                        label: "[#03] Natural Ivory (Natural Soft Beige)",
                        color: "#F2E2CF",
                        image: "assets/powder03.webp.jpeg",
                        description: "Helps neutralize redness and softly evens out skin tone for a silky-smooth finish."
                    }
                ]
            },
            {
                id: "coverage-concealer",
                name: "Creamy Coverage Concealer",
                tag: "Concealer",
                price: 199,
                netContent: "15 g",
                stock: 28,
                image: "assets/concealer.webp.png",
                images: [
                    "assets/concealer01.webp.webp",
                    "assets/concealer02.webp.webp",
                    "assets/concealer03.webp.webp",
                    "assets/concealer04.webp.webp"
                ],
                shades: [
                    {
                        code: "#01",
                        label: "[#01] Fair Light",
                        color: "#F8E6DA",
                        image: "assets/concealer01.webp.webp",
                        description: "Best for fair skin, or for subtly highlighting under the eyes and down the bridge of the nose."
                    },
                    {
                        code: "#02",
                        label: "[#02] Light Beige",
                        color: "#EED6BC",
                        image: "assets/concealer02.webp.webp",
                        description: "Ideal for concealing dark circles and blemishes on light, warm-toned skin."
                    },
                    {
                        code: "#03",
                        label: "[#03] Medium Peach",
                        color: "#E7B49A",
                        image: "assets/concealer03.webp.webp",
                        description: "Peach-toned corrector that neutralizes purple-brown under-eye shadows and blends well with medium skin."
                    },
                    {
                        code: "#04",
                        label: "[#04] Warm Tan",
                        color: "#C99672",
                        image: "assets/concealer04.webp.webp",
                        description: "Seamlessly covers blemishes and dark spots on medium-tan to deep skin tones."
                    }
                ]
            },
            {
                id: "silky-blush",
                name: "Peachy Pink Silky Blush",
                tag: "Silky Blush",
                price: 129,
                netContent: "5 g",
                stock: 26,
                image: "assets/blush.webp.webp",
                images: [
                    "assets/blush01.webp.webp",
                    "assets/blush02.webp.webp",
                    "assets/blush03.webp.webp",
                    "assets/blush04.webp.webp"
                ],
                shades: [
                    {
                        code: "#01",
                        label: "[#01] Sweet Peachy Pink",
                        color: "#F4A9A8",
                        image: "assets/blush01.webp.webp",
                        description: "Signature translucent peachy-pink shade for a fresh, youthful, healthy flush."
                    },
                    {
                        code: "#02",
                        label: "[#02] Strawberry Milk",
                        color: "#F5C0CB",
                        image: "assets/blush02.webp.webp",
                        description: "Soft pastel milk-pink shade that lends a gentle, sweet, and youthful radiance."
                    },
                    {
                        code: "#03",
                        label: "[#03] Apricot Coral",
                        color: "#F29D7E",
                        image: "assets/blush03.webp.webp",
                        description: "Warm coral-apricot shade that instantly brightens your complexion with lively warmth."
                    },
                    {
                        code: "#04",
                        label: "[#04] Rose Petal",
                        color: "#CE828E",
                        image: "assets/blush04.webp.webp",
                        description: "Muted dusty rose-pink with ultra-fine shimmer for an effortlessly refined, elegant look."
                    }
                ]
            },
            {
                id: "liquid-cheek-tint",
                name: "Liquid Dewy Cheek Tint",
                tag: "Cheek Tint",
                price: 189,
                netContent: "8 ml",
                stock: 17,
                image: "assets/cheektint.webp.webp",
                images: [
                    "assets/cheektint01.webp.webp",
                    "assets/cheektint02.webp.webp",
                    "assets/cheektint03.webp.webp",
                    "assets/cheektint04.webp.webp"
                ],
                shades: [
                    {
                        code: "#01",
                        label: "[#01] Dewy Pink",
                        color: "#F09FB3",
                        image: "assets/cheektint01.webp.webp",
                        description: "Gives cheeks a fresh, translucent rosy flush like a natural post-workout glow."
                    },
                    {
                        code: "#02",
                        label: "[#02] Juicy Peach",
                        color: "#F3A387",
                        image: "assets/cheektint02.webp.webp",
                        description: "Sheer, easy-to-blend peachy tint that melts into skin for a dewy, sun-lit finish."
                    },
                    {
                        code: "#03",
                        label: "[#03] Berry Pop",
                        color: "#C95E77",
                        image: "assets/cheektint03.webp.webp",
                        description: "Rosy berry-red tint; just a tiny tap creates a healthy, naturally flushed look."
                    },
                    {
                        code: "#04",
                        label: "[#04] Sunset Rose",
                        color: "#D38377",
                        image: "assets/cheektint04.webp.webp",
                        description: "Muted warm coral-rose shade for a soft, sun-kissed natural flush."
                    }
                ]
            },
            {
                id: "champagne-highlighter",
                name: "Champagne Pearl Highlighter",
                tag: "Highlighter",
                price: 169,
                netContent: "5 g",
                stock: 23,
                image: "assets/highlighter.webp.webp",
                description: "Champagne pearl highlighter that adds luminous dimension to cheekbones and the bridge of the nose."
            }
        ]
    },
    {
        id: "eye",
        title: "Eye & Brow",
        subtitle: "Definition & Framing",
        items: [
            {
                id: "rose-eyeshadow-palette",
                name: "Sweet Rose 9-Color Eyeshadow Palette",
                tag: "Eyeshadow",
                price: 390,
                stock: 14,
                image: "assets/eyeshadow.webp.webp",
                images: ["assets/eyeshadow test.webp.png"],
                description: "Nine-pan rose and neutral brown eyeshadow palette featuring both velvety mattes and luminous shimmers."
            },
            {
                id: "waterproof-eyeliner",
                name: "Super Slim Waterproof Eyeliner",
                tag: "Eyeliner",
                price: 109,
                netContent: "10 g",
                stock: 30,
                image: "assets/eyeliner.webp.webp",
                images: ["assets/eyelinertest.webp.png"],
                description: "Ultra-fine brush-tip eyeliner for effortless precision; waterproof, sweatproof, and smudge-free all day."
            },
            {
                id: "curl-lash-mascara",
                name: "Long & Curl Lash Mascara",
                tag: "Mascara",
                price: 129,
                netContent: "30 g",
                stock: 18,
                image: "assets/masscara.webp.webp",
                images: ["assets/mascara test.webp.png"],
                description: "Lengthening and curling mascara that keeps lashes lifted, defined, and clump-free for 24 hours."
            },
            {
                id: "feather-brow-pencil",
                name: "Natural Feather Brow Pencil",
                tag: "Brow Pencil",
                price: 119,
                netContent: "5 g",
                stock: 27,
                image: "assets/browpencil.webp.webp",
                images: [
                    "assets/browpencil01.webp.webp",
                    "assets/browpencil02.webp.webp",
                    "assets/browpencil03.webp.webp",
                    "assets/browpencil04.webp.webp"
                ],
                shades: [
                    {
                        code: "#01",
                        label: "[#01] Natural Dark Brown",
                        color: "#4B3B36",
                        image: "assets/browpencil01.webp.webp",
                        description: "Neutral dark brown with zero red undertones; ideal for natural black or very dark brown hair."
                    },
                    {
                        code: "#02",
                        label: "[#02] Ash Brown",
                        color: "#6E645F",
                        image: "assets/browpencil02.webp.webp",
                        description: "Bestselling cool-toned ash brown for soft, natural-looking brows; suits jet-black or ash/milk-tea dyed hair."
                    },
                    {
                        code: "#03",
                        label: "[#03] Soft Milk Tea Brown",
                        color: "#9A7D65",
                        image: "assets/browpencil03.webp.webp",
                        description: "Light brown with subtle golden warmth; complements light brown, blonde, or milk-tea hair colors."
                    },
                    {
                        code: "#04",
                        label: "[#04] Chocolate Brown",
                        color: "#6B493B",
                        image: "assets/browpencil04.webp.webp",
                        description: "Warm medium brown that pairs naturally with auburn-tinted or classic medium brown hair."
                    }
                ]
            }
        ]
    },
    {
        id: "lip",
        title: "Lip Care & Lip Makeup",
        subtitle: "Nourishment & Color",
        items: [
            {
                id: "glossy-lip-tint",
                name: "Juicy Glossy Lip Tint",
                tag: "Lip Tint",
                price: 199,
                netContent: "15 g",
                stock: 24,
                image: "assets/liptint.webp.webp",
                images: [
                    "assets/liptint01.webp.webp",
                    "assets/liptint02.webp.webp",
                    "assets/liptint03.webp.webp",
                    "assets/liptint04.webp.webp",
                    "assets/liptint05.webp.webp",
                    "assets/liptint test.webp.png"
                ],
                description: "Long-lasting glossy lip tint for plush, hydrated, irresistibly luminous lips.",
                shades: [
                    {
                        code: "#01",
                        label: "[#01] Baby Pink",
                        color: "#F3B2C1",
                        image: "assets/liptint01.webp.webp",
                        description: "Sheer, sweet baby pink for a soft, polished everyday look—wear alone or as a moisturizing base."
                    },
                    {
                        code: "#02",
                        label: "[#02] Peach Coral",
                        color: "#EF8D7B",
                        image: "assets/liptint02.webp.webp",
                        description: "Vibrant peachy-coral shade that brightens the complexion and flatters every skin tone."
                    },
                    {
                        code: "#03",
                        label: "[#03] Rose Milk Tea",
                        color: "#C48288",
                        image: "assets/liptint03.webp.webp",
                        description: "Muted rosy-brown milk tea shade—refined, wearable every day, and our #1 store bestseller."
                    },
                    {
                        code: "#04",
                        label: "[#04] Juicy Strawberry",
                        color: "#D9566C",
                        image: "assets/liptint04.webp.webp",
                        description: "Fresh strawberry-red tint for a lively, juicy, naturally flushed lip look."
                    },
                    {
                        code: "#05",
                        label: "[#05] Cherry Cola",
                        color: "#8D3440",
                        image: "assets/liptint05.webp.webp",
                        description: "Rich cherry-red with a hint of deep brown—alluring and ideal for soft ombré inner-lip layering."
                    }
                ]
            },
            {
                id: "velvet-lip-cream",
                name: "Soft Matte Velvet Lip Cream",
                tag: "Velvet Lip",
                price: 159,
                netContent: "15 g",
                stock: 21,
                image: "assets/lipcream.webp.webp",
                images: [
                    "assets/lipcream01.webp.webp",
                    "assets/lipcream02.webp.webp",
                    "assets/lipcream03.webp.webp",
                    "assets/lipcream04.webp.webp",
                    "assets/lipcream05.webp.webp",
                    "assets/lipcream test.webp.png"
                ],
                description: "Silky velvet matte lip cream with rich pigment that covers smoothly without drying or settling into lines.",
                shades: [
                    {
                        code: "#01",
                        label: "[#01] Soft Nude Peach",
                        color: "#DFAC99",
                        image: "assets/lipcream01.webp.webp",
                        description: "Natural peachy-nude that covers bare lip tone effortlessly—great alone or as a soft lip-contouring base."
                    },
                    {
                        code: "#02",
                        label: "[#02] Dusty Rose",
                        color: "#C5838C",
                        image: "assets/lipcream02.webp.webp",
                        description: "Refined, muted dusty rose that feels soft, timeless, and flattering across all skin tones."
                    },
                    {
                        code: "#03",
                        label: "[#03] Brick Terracotta",
                        color: "#BF6854",
                        image: "assets/lipcream03.webp.webp",
                        description: "Warm brick-terracotta shade that illuminates the face for a confident yet gentle look."
                    },
                    {
                        code: "#04",
                        label: "[#04] Caramel Mocha",
                        color: "#9A6150",
                        image: "assets/lipcream04.webp.webp",
                        description: "Rich caramel-mocha brown with warm undertones for an elevated, vintage-chic statement."
                    },
                    {
                        code: "#05",
                        label: "[#05] Velvet Ruby",
                        color: "#A82C3D",
                        image: "assets/lipcream05.webp.webp",
                        description: "Deep, vibrant ruby-red velvet that brightens the complexion—perfect for evening events or bold days."
                    }
                ]
            },
            {
                id: "berry-lip-sleeping-mask",
                name: "Overnight Berry Lip Sleeping Mask",
                tag: "Lip Care",
                price: 239,
                netContent: "25 g",
                stock: 15,
                image: "assets/lipmarks1.webp.jpg",
                images: [
                    "assets/lipmarks2.webp.jpg",
                    "assets/lipmarks3.webp.jpg"
                ],
                description: "Nourishing berry-scented overnight lip mask that restores dry, flaky lips to soft smoothness."
            }
        ]
    }
];

function createShadeSection(shades, onShadeSelect) {
    const shadeSection = document.createElement("div");
    shadeSection.className = "shade-section";

    const pillsWrap = document.createElement("div");
    pillsWrap.className = "shade-pills";

    const detailBox = document.createElement("div");
    detailBox.className = "shade-detail";

    const detailTitle = document.createElement("div");
    detailTitle.className = "shade-detail-title";

    const detailDesc = document.createElement("p");
    detailDesc.className = "shade-detail-desc";

    detailBox.append(detailTitle, detailDesc);

    function setActiveShade(index, shouldNotify = false) {
        const shade = shades[index];
        Array.from(pillsWrap.children).forEach((btn, i) => {
            btn.classList.toggle("active", i === index);
        });
        detailTitle.textContent = shade.label;
        detailDesc.textContent = shade.description;
        if (shouldNotify && typeof onShadeSelect === "function") {
            onShadeSelect(shade);
        }
    }

    shades.forEach((shade, index) => {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "shade-pill";

        const dot = document.createElement("span");
        dot.className = "shade-swatch";
        dot.style.backgroundColor = shade.color;

        const code = document.createElement("span");
        code.textContent = shade.code;

        btn.append(dot, code);
        btn.addEventListener("click", () => setActiveShade(index, true));
        pillsWrap.appendChild(btn);
    });

    setActiveShade(0, false);
    shadeSection.append(pillsWrap, detailBox);
    return shadeSection;
}

function createProductCard(item) {
    const card = document.createElement("article");
    card.className = "product-card";

    const galleryImages = [...new Set([
        item.image,
        ...(item.images || []),
        ...((item.shades || []).map((shade) => shade.image).filter(Boolean))
    ])];
    const testImages = galleryImages.filter((image) => /test|teat/i.test(image));
    const orderedImages = [
        ...galleryImages.filter((image) => !/test|teat/i.test(image)),
        ...testImages
    ];
    let activeImageIndex = 0;
    let galleryTrack = null;
    let galleryDots = [];

    if (item.image) {
        const media = document.createElement("div");
        media.className = "product-media";

        galleryTrack = document.createElement("div");
        galleryTrack.className = "product-gallery-track";
        galleryTrack.setAttribute("aria-label", `${item.name} product images`);

        orderedImages.forEach((image, index) => {
            const slide = document.createElement("div");
            slide.className = "product-gallery-slide";

            const img = document.createElement("img");
            img.src = image;
            img.alt = `${item.name} image ${index + 1}`;
            img.loading = index === 0 ? "eager" : "lazy";
            slide.appendChild(img);
            galleryTrack.appendChild(slide);
        });

        media.appendChild(galleryTrack);
        if (orderedImages.length > 1) {
            const controls = document.createElement("div");
            controls.className = "product-gallery-controls";
            const previousButton = document.createElement("button");
            previousButton.type = "button";
            previousButton.className = "product-gallery-arrow";
            previousButton.setAttribute("aria-label", `Previous ${item.name} image`);
            previousButton.textContent = "‹";
            const nextButton = document.createElement("button");
            nextButton.type = "button";
            nextButton.className = "product-gallery-arrow";
            nextButton.setAttribute("aria-label", `Next ${item.name} image`);
            nextButton.textContent = "›";
            controls.append(previousButton, nextButton);

            const dots = document.createElement("div");
            dots.className = "product-gallery-dots";
            galleryDots = orderedImages.map((image, index) => {
                const dot = document.createElement("button");
                dot.type = "button";
                dot.className = "product-gallery-dot";
                dot.setAttribute("aria-label", `Show ${item.name} image ${index + 1}`);
                dot.addEventListener("click", () => {
                    galleryTrack.scrollTo({ left: index * galleryTrack.clientWidth, behavior: "smooth" });
                });
                dots.appendChild(dot);
                return dot;
            });

            const updateActiveImage = () => {
                activeImageIndex = Math.round(galleryTrack.scrollLeft / galleryTrack.clientWidth);
                galleryDots.forEach((dot, index) => {
                    dot.classList.toggle("active", index === activeImageIndex);
                    dot.setAttribute("aria-current", index === activeImageIndex ? "true" : "false");
                });
            };
            previousButton.addEventListener("click", () => {
                galleryTrack.scrollBy({ left: -galleryTrack.clientWidth, behavior: "smooth" });
            });
            nextButton.addEventListener("click", () => {
                galleryTrack.scrollBy({ left: galleryTrack.clientWidth, behavior: "smooth" });
            });
            galleryTrack.addEventListener("scroll", updateActiveImage, { passive: true });
            galleryDots[0].classList.add("active");
            galleryDots[0].setAttribute("aria-current", "true");

            media.append(controls, dots);
        }
        card.appendChild(media);
    }

    function showImage(image) {
        const imageIndex = orderedImages.indexOf(image);
        if (imageIndex >= 0 && galleryTrack) {
            galleryTrack.scrollTo({ left: imageIndex * galleryTrack.clientWidth, behavior: "smooth" });
        }
    }

    const top = document.createElement("div");
    top.className = "product-card-top";

    const tag = document.createElement("span");
    tag.className = "product-tag";
    tag.textContent = item.tag;
    top.appendChild(tag);

    if (item.shades && item.shades.length > 0) {
        const count = document.createElement("span");
        count.className = "shade-count";
        count.textContent = `${item.shades.length} Shades`;
        top.appendChild(count);
    }

    const title = document.createElement("h4");
    title.textContent = item.name;
    title.tabIndex = 0;
    title.setAttribute("role", "button");
    title.setAttribute("aria-label", `View ${item.name} details`);

    card.append(top, title);

    const stockCount = window.BFGStore && typeof window.BFGStore.getStock === "function"
        ? window.BFGStore.getStock(item.id)
        : item.stock;
    const stockEl = document.createElement("p");
    stockEl.className = "product-stock";
    stockEl.textContent = stockCount > 0 ? `In stock: ${stockCount} pcs` : "Out of stock";
    if (stockCount <= 0) stockEl.classList.add("out-of-stock");
    card.appendChild(stockEl);

    if (item.netContent) {
        const netContent = document.createElement("p");
        netContent.className = "product-net-content";
        netContent.textContent = `Net content: ${item.netContent}`;
        card.appendChild(netContent);
    }

    if (item.description) {
        const desc = document.createElement("p");
        desc.className = "product-desc";
        desc.textContent = item.description;
        card.appendChild(desc);
    }

    let selectedShade = item.shades && item.shades.length > 0 ? item.shades[0] : null;

    if (item.shades && item.shades.length > 0) {
        card.appendChild(createShadeSection(item.shades, (shade) => {
            selectedShade = shade;
            showImage(shade.image || item.image);
        }));
    }

    const openProductDetails = () => {
        if (window.BFGStore && typeof window.BFGStore.openProductViewModal === "function") {
            window.BFGStore.openProductViewModal(item, selectedShade);
        }
    };
    title.addEventListener("keydown", (event) => {
        if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            openProductDetails();
        }
    });
    card.addEventListener("click", (event) => {
        if (event.target.closest("button, a, input, select, textarea")) return;
        openProductDetails();
    });

    const footer = document.createElement("div");
    footer.className = "product-card-footer";

    const priceEl = document.createElement("span");
    priceEl.className = "product-price";
    priceEl.textContent = `฿${(item.price || 0).toLocaleString()}`;

    const addBtn = document.createElement("button");
    addBtn.type = "button";
    addBtn.className = "add-to-cart-btn";
    addBtn.textContent = stockCount > 0 ? "Add to Cart" : "Out of Stock";
    addBtn.disabled = stockCount <= 0;
    addBtn.addEventListener("click", () => {
        if (window.BFGStore && typeof window.BFGStore.addToCart === "function") {
            if (!window.BFGStore.addToCart(item, selectedShade)) return;
            addBtn.textContent = "Added ✓";
            addBtn.classList.add("added");
            setTimeout(() => {
                addBtn.textContent = "Add to Cart";
                addBtn.classList.remove("added");
            }, 1000);
        }
    });

    footer.append(priceEl, addBtn);
    card.appendChild(footer);

    return card;
}

let activeCatalogCategory = "all";

function renderCatalog(activeCategory) {
    const container = document.getElementById("catalog-container");
    if (!container) return;

    container.innerHTML = "";

    const categories = activeCategory === "all"
        ? PRODUCT_CATEGORIES
        : PRODUCT_CATEGORIES.filter((cat) => cat.id === activeCategory);

    categories.forEach((category) => {
        const block = document.createElement("div");
        block.className = "category-block";

        const header = document.createElement("div");
        header.className = "category-block-header";

        const h3 = document.createElement("h3");
        h3.textContent = category.title;

        const sub = document.createElement("span");
        sub.textContent = `${category.subtitle} • ${category.items.length} items`;

        header.append(h3, sub);

        const grid = document.createElement("div");
        grid.className = "product-grid";
        category.items.forEach((item) => grid.appendChild(createProductCard(item)));

        block.append(header, grid);
        container.appendChild(block);
    });
}

document.addEventListener("DOMContentLoaded", () => {
    const tabButtons = document.querySelectorAll(".tab-btn");
    tabButtons.forEach((btn) => {
        btn.addEventListener("click", () => {
            tabButtons.forEach((b) => b.classList.remove("active"));
            btn.classList.add("active");
            activeCatalogCategory = btn.dataset.category || "all";
            renderCatalog(activeCatalogCategory);
        });
    });

    renderCatalog(activeCatalogCategory);
    if (typeof syncProductsFromSheet === "function") {
        syncProductsFromSheet().catch((error) => {
            console.warn("Unable to load shared product stock:", error);
        });
    }
});

window.addEventListener("bfg:inventory-updated", () => {
    renderCatalog(activeCatalogCategory);
});


(() => {
    "use strict";
    const STORAGE_KEYS = {
        USERS: "bfg_users_v1",
        SESSION: "bfg_session_v1",
        CART: "bfg_cart_v1",
        ORDERS: "bfg_orders_v1",
        INVENTORY: "bfg_inventory_v1",
        SEEDED: "bfg_seeded_v1"
    };

    const FREE_SHIPPING_THRESHOLD = 1000;
    const STORE_PROMPTPAY_ID = "0894567890";
    const SHIPPING_AUTO_STEP_INTERVAL_MS = 20000;
    const SHIPPING_SIMULATED_EVENT_OFFSETS_MS = [
        0,
        30 * 60 * 1000,
        6 * 60 * 60 * 1000,
        24 * 60 * 60 * 1000,
        48 * 60 * 60 * 1000
    ];

    const CARRIERS = {
        flash: {
            id: "flash",
            name: "Flash Express (Standard)",
            shortName: "Flash Express",
            prefix: "TH-FLX",
            baseFee: 50,
            freeEligible: true,
            eta: "2–3 business days"
        },
        kerry: {
            id: "kerry",
            name: "Kerry Express (Next-Day)",
            shortName: "Kerry Express",
            prefix: "TH-KEX",
            baseFee: 90,
            freeEligible: false,
            eta: "1–2 business days"
        },
        ems: {
            id: "ems",
            name: "Thailand Post EMS",
            shortName: "Thailand Post EMS",
            prefix: "TH-EMS",
            baseFee: 60,
            freeEligible: true,
            eta: "2–4 business days"
        }
    };

    const SHIPPING_STEPS = [
        {
            key: "placed",
            label: "Order Placed",
            location: "Online Store",
            getDetail: (order) => `Order confirmed (${formatPaymentName(order.paymentMethod)}) and queued for fulfillment.`
        },
        {
            key: "packing",
            label: "Packing",
            location: "Beauty For Girl Hub, Bangkok",
            getDetail: () => "Items quality-checked, cushioned, and packed with protective wrapping."
        },
        {
            key: "shipped",
            label: "Handed to Carrier",
            location: "Origin Sorting Center, Bangkok",
            getDetail: (order) => `Parcel ${order.trackingNumber} picked up by ${order.carrier.shortName}.`
        },
        {
            key: "transit",
            label: "Out for Delivery",
            location: "Destination Local Hub",
            getDetail: (order) => `Courier is en route to ${order.recipientName} (${order.phone}).`
        },
        {
            key: "delivered",
            label: "Delivered",
            location: "Recipient Address",
            getDetail: (order) => `Parcel delivered and signed by ${order.recipientName}.`
        }
    ];

    let pendingCheckoutAfterAuth = false;
    let activeTrackingQuery = "";
    let activeQrOrderId = null;
    let activeReceiptOrderId = null;
    let qrTimerInterval = null;
    let activeProductView = null;

    function readJson(key, fallback) {
        try {
            const raw = localStorage.getItem(key);
            return raw ? JSON.parse(raw) : fallback;
        } catch {
            return fallback;
        }
    }

    function writeJson(key, value) {
        localStorage.setItem(key, JSON.stringify(value));
    }

    function hashPassword(password) {
        // Deterministic client-side hash so auth works seamlessly on both file:// and http(s)://
        let h1 = 0xdeadbeef ^ password.length;
        let h2 = 0x41c6ce57 ^ password.length;
        for (let i = 0; i < password.length; i++) {
            const ch = password.charCodeAt(i);
            h1 = Math.imul(h1 ^ ch, 2654435761);
            h2 = Math.imul(h2 ^ ch, 1597334677);
        }
        h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
        h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
        return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(16);
    }

    function formatCurrency(amount) {
        return `฿${Number(amount || 0).toLocaleString()}`;
    }

    function formatDateTime(isoString) {
        try {
            const d = new Date(isoString);
            if (!Number.isFinite(d.getTime())) return isoString;
            return d.toLocaleString("en-GB", {
                day: "2-digit",
                month: "short",
                year: "numeric",
                hour: "2-digit",
                minute: "2-digit",
                timeZone: "Asia/Bangkok"
            });
        } catch {
            return isoString;
        }
    }

    function formatPaymentName(method) {
        if (method === "promptpay") return "PromptPay QR";
        if (method === "card") return "Credit / Debit Card";
        return "Cash on Delivery";
    }

    function getOrderPaymentStatus(order) {
        if (!order) return "pending";
        if (order.cancelled) return "cancelled";
        if (order.paymentStatus) return order.paymentStatus;
        return order.paymentMethod === "cod" ? "cod" : "paid";
    }

    function formatPaymentStatusBadge(status) {
        if (status === "paid") return { text: "Paid", className: "status-delivered" };
        if (status === "pending") return { text: "Awaiting QR Payment", className: "status-placed" };
        if (status === "cod") return { text: "Pay on Delivery", className: "status-shipped" };
        return { text: "Cancelled", className: "status-cancelled" };
    }

    function renderQrInto(containerEl, amount, size = 180) {
        if (!containerEl || !window.BFGQR) return;
        containerEl.innerHTML = "";
        const payload = window.BFGQR.buildPromptPayPayload(STORE_PROMPTPAY_ID, amount);
        const svg = window.BFGQR.createQrSvg(payload, { size });
        containerEl.appendChild(svg);
    }

    function showToast(message, type = "info") {
        const container = document.getElementById("toast-container");
        if (!container) return;

        const toast = document.createElement("div");
        toast.className = `toast toast-${type}`;
        toast.textContent = message;
        container.appendChild(toast);

        requestAnimationFrame(() => toast.classList.add("show"));
        setTimeout(() => {
            toast.classList.remove("show");
            setTimeout(() => toast.remove(), 260);
        }, 3000);
    }

    // --- Seed Demo Data ---
    function seedInitialData() {
        if (localStorage.getItem(STORAGE_KEYS.SEEDED)) return;

        const users = readJson(STORAGE_KEYS.USERS, []);
        const demoEmail = "demo@beautyforgirl.com";
        if (!users.some((u) => u.email === demoEmail)) {
            users.push({
                id: "usr-demo",
                name: "Nicha S.",
                email: demoEmail,
                phone: "089-456-7890",
                address: "88/12 Sukhumvit Rd, Wattana, Bangkok 10110",
                passwordHash: hashPassword("beauty1234"),
                createdAt: new Date().toISOString()
            });
            writeJson(STORAGE_KEYS.USERS, users);
        }

        const orders = readJson(STORAGE_KEYS.ORDERS, []);
        if (orders.length === 0) {
            const t0 = new Date(Date.now() - 1000 * 60 * 120).toISOString();
            const t1 = new Date(Date.now() - 1000 * 60 * 75).toISOString();
            const t2 = new Date(Date.now() - 1000 * 60 * 25).toISOString();
            const sampleOrder = {
                orderId: "BFG-20261214-1001",
                trackingNumber: "TH-FLX-88421095",
                userEmail: demoEmail,
                recipientName: "Nicha S.",
                phone: "089-456-7890",
                address: "88/12 Sukhumvit Rd, Wattana, Bangkok 10110",
                carrier: CARRIERS.flash,
                paymentMethod: "promptpay",
                items: [
                    {
                        key: "cushion-foundation::#02",
                        productId: "cushion-foundation",
                        name: "Velvet Soft Cushion Foundation",
                        price: 690,
                        image: "assets/cushion02.webp.jpeg",
                        shadeCode: "#02",
                        shadeLabel: "[#02] Vanilla Beige (Fair Warm Undertone)",
                        shadeColor: "#F3DEC7",
                        quantity: 1
                    },
                    {
                        key: "rosetoner::default",
                        productId: "rosewater-toner",
                        name: "Rosewater Hydrating Toner",
                        price: 390,
                        image: "assets/rosetoner.webp.jpeg",
                        shadeCode: "",
                        shadeLabel: "",
                        shadeColor: "",
                        quantity: 1
                    }
                ],
                subtotal: 1080,
                shippingFee: 0,
                total: 1080,
                createdAt: t0,
                statusIndex: 2,
                cancelled: false,
                autoProgressAt: new Date().toISOString(),
                lastUpdatedAt: t2,
                events: []
            };
            sampleOrder.events = [
                {
                    stepIndex: 0,
                    title: SHIPPING_STEPS[0].label,
                    location: SHIPPING_STEPS[0].location,
                    detail: SHIPPING_STEPS[0].getDetail(sampleOrder),
                    timestamp: t0
                },
                {
                    stepIndex: 1,
                    title: SHIPPING_STEPS[1].label,
                    location: SHIPPING_STEPS[1].location,
                    detail: SHIPPING_STEPS[1].getDetail(sampleOrder),
                    timestamp: t1
                },
                {
                    stepIndex: 2,
                    title: SHIPPING_STEPS[2].label,
                    location: SHIPPING_STEPS[2].location,
                    detail: SHIPPING_STEPS[2].getDetail(sampleOrder),
                    timestamp: t2
                }
            ];
            writeJson(STORAGE_KEYS.ORDERS, [sampleOrder]);
        }

        localStorage.setItem(STORAGE_KEYS.SEEDED, "1");
    }

    // --- Auth State ---
    function getUsers() {
        return readJson(STORAGE_KEYS.USERS, []);
    }

    function getCurrentUser() {
        const session = readJson(STORAGE_KEYS.SESSION, null);
        if (!session || !session.email) return null;
        return getUsers().find((u) => u.email === session.email) || null;
    }

    function setSession(email) {
        if (email) {
            writeJson(STORAGE_KEYS.SESSION, { email });
        } else {
            localStorage.removeItem(STORAGE_KEYS.SESSION);
        }
    }

    function updateNavAuthUI() {
        const user = getCurrentUser();
        const label = document.getElementById("nav-auth-label");
        const authBtn = document.getElementById("nav-auth-btn");
        if (!label || !authBtn) return;

        if (user) {
            const firstName = user.name.trim().split(/\s+/)[0];
            label.textContent = firstName;
            authBtn.classList.add("is-signed-in");
        } else {
            label.textContent = "Sign In";
            authBtn.classList.remove("is-signed-in");
        }
        updateNavOrdersBadge();
    }

    function updateNavOrdersBadge() {
        const badge = document.getElementById("nav-orders-count");
        if (!badge) return;
        const user = getCurrentUser();
        if (!user) {
            badge.textContent = "0";
            badge.classList.add("hidden");
            return;
        }
        const userOrders = getOrders().filter((o) => o.userEmail === user.email && !o.cancelled);
        badge.textContent = String(userOrders.length);
        badge.classList.toggle("hidden", userOrders.length === 0);
    }

    // --- Cart State ---
    function getCart() {
        return readJson(STORAGE_KEYS.CART, []);
    }

    function getInventory() {
        let inventory = readJson(STORAGE_KEYS.INVENTORY, {});
        if (!inventory || typeof inventory !== "object" || Array.isArray(inventory)) {
            inventory = {};
        }

        let changed = false;
        PRODUCT_CATEGORIES.forEach((category) => {
            category.items.forEach((product) => {
                if (!Number.isInteger(inventory[product.id]) || inventory[product.id] < 0) {
                    inventory[product.id] = Math.max(0, Math.floor(Number(product.stock) || 0));
                    changed = true;
                }
            });
        });

        if (changed) writeJson(STORAGE_KEYS.INVENTORY, inventory);
        return inventory;
    }

    function getProductStock(productId) {
        const inventory = getInventory();
        return Number.isInteger(inventory[productId]) ? inventory[productId] : 0;
    }

    function getCartQuantityForProduct(cart, productId) {
        return cart.reduce((total, item) => (
            item.productId === productId ? total + item.quantity : total
        ), 0);
    }

    function getCartStockIssue(cart) {
        const quantities = new Map();
        cart.forEach((item) => {
            quantities.set(item.productId, (quantities.get(item.productId) || 0) + item.quantity);
        });

        for (const [productId, quantity] of quantities) {
            const available = getProductStock(productId);
            if (quantity > available) {
                const item = cart.find((cartItem) => cartItem.productId === productId);
                return { item, available, requested: quantity };
            }
        }
        return null;
    }

    function getCatalogImage(productId, shadeCode) {
        for (const category of PRODUCT_CATEGORIES) {
            const product = category.items.find((item) => item.id === productId);
            if (!product) continue;

            const shade = (product.shades || []).find((item) => item.code === shadeCode);
            return (shade && shade.image) || product.image || "";
        }
        return "";
    }

    function saveCart(cart) {
        writeJson(STORAGE_KEYS.CART, cart);
        renderCartUI();
    }

    function calculateShippingFee(subtotal, carrierId = "flash") {
        if (subtotal <= 0) return 0;
        const carrier = CARRIERS[carrierId] || CARRIERS.flash;
        if (carrier.freeEligible && subtotal >= FREE_SHIPPING_THRESHOLD) {
            return 0;
        }
        return carrier.baseFee;
    }

    function addToCart(product, shade = null) {
        const cart = getCart();
        const productId = product.id || product.name;
        const shadeCode = shade ? shade.code : "";
        const key = `${productId}::${shadeCode || "default"}`;
        const existing = cart.find((item) => item.key === key);
        const image = (shade && shade.image) ? shade.image : product.image;
        const stock = getProductStock(productId);
        if (getCartQuantityForProduct(cart, productId) >= stock) {
            showToast(stock === 0 ? `${product.name} is out of stock` : `Only ${stock} units of ${product.name} are available`, "info");
            return false;
        }

        if (existing) {
            existing.quantity += 1;
            existing.image = image;
        } else {
            cart.push({
                key,
                productId,
                name: product.name,
                price: Number(product.price || 0),
                image,
                shadeCode,
                shadeLabel: shade ? shade.label : "",
                shadeColor: shade ? shade.color : "",
                quantity: 1
            });
        }

        saveCart(cart);
        const shadeText = shadeCode ? ` (${shadeCode})` : "";
        showToast(`Added ${product.name}${shadeText} to your bag`, "success");
        return true;
    }

    function updateCartQuantity(key, delta) {
        const cart = getCart();
        const idx = cart.findIndex((i) => i.key === key);
        if (idx === -1) return;

        if (delta > 0 && getCartQuantityForProduct(cart, cart[idx].productId) >= getProductStock(cart[idx].productId)) {
            showToast(`No more stock available for ${cart[idx].name}`, "info");
            return;
        }

        cart[idx].quantity += delta;
        if (cart[idx].quantity <= 0) {
            cart.splice(idx, 1);
        }
        saveCart(cart);
    }

    function removeFromCart(key) {
        const cart = getCart().filter((i) => i.key !== key);
        saveCart(cart);
    }

    function clearCart() {
        saveCart([]);
    }

    function renderCartUI() {
        const cart = getCart();
        const totalQty = cart.reduce((sum, item) => sum + item.quantity, 0);
        const subtotal = cart.reduce((sum, item) => sum + item.price * item.quantity, 0);
        const shipping = calculateShippingFee(subtotal, "flash");
        const grandTotal = subtotal + shipping;

        const navCount = document.getElementById("nav-cart-count");
        if (navCount) navCount.textContent = String(totalQty);

        const summary = document.getElementById("cart-item-summary");
        if (summary) summary.textContent = `${totalQty} ${totalQty === 1 ? "item" : "items"}`;

        const progressText = document.getElementById("shipping-progress-text");
        const progressFill = document.getElementById("shipping-progress-fill");
        if (progressText && progressFill) {
            const pct = Math.min(100, Math.round((subtotal / FREE_SHIPPING_THRESHOLD) * 100));
            progressFill.style.width = `${pct}%`;
            if (subtotal >= FREE_SHIPPING_THRESHOLD) {
                progressText.textContent = "You unlocked Free Standard Shipping!";
            } else {
                const remain = FREE_SHIPPING_THRESHOLD - subtotal;
                progressText.textContent = `Add ${formatCurrency(remain)} more for Free Standard Shipping`;
            }
        }

        const subEl = document.getElementById("cart-subtotal");
        const shipEl = document.getElementById("cart-shipping");
        const totalEl = document.getElementById("cart-total");
        if (subEl) subEl.textContent = formatCurrency(subtotal);
        if (shipEl) shipEl.textContent = subtotal === 0 ? "฿0" : (shipping === 0 ? "FREE" : formatCurrency(shipping));
        if (totalEl) totalEl.textContent = formatCurrency(grandTotal);

        const checkoutBtn = document.getElementById("checkout-btn");
        const clearBtn = document.getElementById("clear-cart-btn");
        if (checkoutBtn) checkoutBtn.disabled = cart.length === 0;
        if (clearBtn) clearBtn.disabled = cart.length === 0;

        const list = document.getElementById("cart-items-container");
        if (!list) return;
        list.innerHTML = "";

        if (cart.length === 0) {
            const empty = document.createElement("div");
            empty.className = "cart-empty";
            empty.innerHTML = "<p>Your beauty bag is currently empty.</p>";
            const browseBtn = document.createElement("button");
            browseBtn.type = "button";
            browseBtn.className = "btn-secondary";
            browseBtn.textContent = "Browse Products";
            browseBtn.addEventListener("click", () => {
                closeCartDrawer();
                document.getElementById("products")?.scrollIntoView({ behavior: "smooth" });
            });
            empty.appendChild(browseBtn);
            list.appendChild(empty);
            return;
        }

        cart.forEach((item) => {
            const row = document.createElement("div");
            row.className = "cart-item";

            const thumb = document.createElement("img");
            thumb.className = "cart-item-img";
            thumb.src = getCatalogImage(item.productId, item.shadeCode) || item.image;
            thumb.alt = item.name;

            const info = document.createElement("div");
            info.className = "cart-item-info";

            const title = document.createElement("h5");
            title.textContent = item.name;
            info.appendChild(title);

            if (item.shadeLabel) {
                const shadeRow = document.createElement("div");
                shadeRow.className = "cart-item-shade";
                if (item.shadeColor) {
                    const dot = document.createElement("span");
                    dot.className = "shade-swatch";
                    dot.style.backgroundColor = item.shadeColor;
                    shadeRow.appendChild(dot);
                }
                const txt = document.createElement("span");
                txt.textContent = item.shadeLabel;
                shadeRow.appendChild(txt);
                info.appendChild(shadeRow);
            }

            const controls = document.createElement("div");
            controls.className = "cart-item-controls";

            const qtyBox = document.createElement("div");
            qtyBox.className = "qty-control";

            const minusBtn = document.createElement("button");
            minusBtn.type = "button";
            minusBtn.textContent = "−";
            minusBtn.setAttribute("aria-label", "Decrease quantity");
            minusBtn.addEventListener("click", () => updateCartQuantity(item.key, -1));

            const qtyVal = document.createElement("span");
            qtyVal.textContent = String(item.quantity);

            const plusBtn = document.createElement("button");
            plusBtn.type = "button";
            plusBtn.textContent = "+";
            plusBtn.setAttribute("aria-label", "Increase quantity");
            plusBtn.disabled = getCartQuantityForProduct(cart, item.productId) >= getProductStock(item.productId);
            plusBtn.addEventListener("click", () => updateCartQuantity(item.key, 1));

            qtyBox.append(minusBtn, qtyVal, plusBtn);

            const priceEl = document.createElement("span");
            priceEl.className = "cart-item-price";
            priceEl.textContent = formatCurrency(item.price * item.quantity);

            controls.append(qtyBox, priceEl);
            info.appendChild(controls);

            const removeBtn = document.createElement("button");
            removeBtn.type = "button";
            removeBtn.className = "cart-remove-btn";
            removeBtn.textContent = "×";
            removeBtn.setAttribute("aria-label", `Remove ${item.name}`);
            removeBtn.addEventListener("click", () => removeFromCart(item.key));

            row.append(thumb, info, removeBtn);
            list.appendChild(row);
        });
    }

    // --- Drawer & Modals ---
    function openBackdrop() {
        const backdrop = document.getElementById("drawer-backdrop");
        if (backdrop) backdrop.classList.remove("hidden");
    }

    function hideBackdropIfNoOverlay() {
        const drawerOpen = document.getElementById("cart-drawer")?.classList.contains("open");
        const anyModalOpen = Array.from(document.querySelectorAll(".modal")).some((m) => !m.classList.contains("hidden"));
        if (!drawerOpen && !anyModalOpen) {
            document.getElementById("drawer-backdrop")?.classList.add("hidden");
        }
    }

    function openCartDrawer() {
        closeAllModals();
        const drawer = document.getElementById("cart-drawer");
        if (!drawer) return;
        drawer.classList.add("open");
        drawer.setAttribute("aria-hidden", "false");
        openBackdrop();
    }

    function closeCartDrawer() {
        const drawer = document.getElementById("cart-drawer");
        if (!drawer) return;
        drawer.classList.remove("open");
        drawer.setAttribute("aria-hidden", "true");
        hideBackdropIfNoOverlay();
    }

    function openModal(id) {
        closeCartDrawer();
        document.querySelectorAll(".modal").forEach((m) => m.classList.add("hidden"));
        const modal = document.getElementById(id);
        if (!modal) return;
        modal.classList.remove("hidden");
        openBackdrop();
    }

    function stopQrTimer() {
        if (qrTimerInterval) {
            clearInterval(qrTimerInterval);
            qrTimerInterval = null;
        }
    }

    function closeModal(id) {
        if (id === "qr-payment-modal") stopQrTimer();
        const modal = document.getElementById(id);
        if (modal) modal.classList.add("hidden");
        hideBackdropIfNoOverlay();
    }

    function closeAllModals() {
        stopQrTimer();
        document.querySelectorAll(".modal").forEach((m) => m.classList.add("hidden"));
        hideBackdropIfNoOverlay();
    }

    function updateProductViewGalleryDots() {
        if (!activeProductView) return;
        const track = document.getElementById("product-view-gallery-track");
        if (!track || !track.clientWidth) return;

        activeProductView.imageIndex = Math.round(track.scrollLeft / track.clientWidth);
        document.querySelectorAll("#product-view-gallery-dots .product-gallery-dot").forEach((dot, index) => {
            dot.classList.toggle("active", index === activeProductView.imageIndex);
            dot.setAttribute("aria-current", index === activeProductView.imageIndex ? "true" : "false");
        });
    }

    function goToProductViewImage(index) {
        if (!activeProductView) return;
        const track = document.getElementById("product-view-gallery-track");
        if (!track || !track.clientWidth) return;

        const lastIndex = activeProductView.images.length - 1;
        activeProductView.imageIndex = Math.max(0, Math.min(lastIndex, index));
        track.scrollTo({
            left: activeProductView.imageIndex * track.clientWidth,
            behavior: "smooth"
        });
        document.querySelectorAll("#product-view-gallery-dots .product-gallery-dot").forEach((dot, dotIndex) => {
            dot.classList.toggle("active", dotIndex === activeProductView.imageIndex);
            dot.setAttribute("aria-current", dotIndex === activeProductView.imageIndex ? "true" : "false");
        });
    }

    function stepProductViewImage(direction) {
        if (!activeProductView) return;
        goToProductViewImage(activeProductView.imageIndex + direction);
    }

    function openProductViewModal(product, shade = null) {
        const galleryImages = [...new Set([
            product.image,
            ...(product.images || []),
            ...((product.shades || []).map((productShade) => productShade.image).filter(Boolean))
        ].filter(Boolean))];
        const testImages = galleryImages.filter((image) => /test|teat/i.test(image));
        const images = [
            ...galleryImages.filter((image) => !/test|teat/i.test(image)),
            ...testImages
        ];
        activeProductView = { product, shade, images, imageIndex: 0 };

        const stock = getProductStock(product.id);
        document.getElementById("product-view-title").textContent = product.name;
        document.getElementById("product-view-description").textContent = product.description || "";

        const netContent = document.getElementById("product-view-net-content");
        netContent.textContent = product.netContent ? `Net content: ${product.netContent}` : "";
        netContent.classList.toggle("hidden", !product.netContent);

        const stockLabel = document.getElementById("product-view-stock");
        stockLabel.textContent = stock > 0 ? `In stock: ${stock} pcs` : "Out of stock";
        stockLabel.classList.toggle("out-of-stock", stock <= 0);

        const shadeLabel = document.getElementById("product-view-shade");
        shadeLabel.textContent = shade ? `Selected shade: ${shade.label}` : "";
        shadeLabel.classList.toggle("hidden", !shade);

        const shadeSelector = document.getElementById("product-view-shade-selector");
        const shadeOptions = document.getElementById("product-view-shade-options");
        shadeOptions.innerHTML = "";
        shadeSelector.classList.toggle("hidden", !product.shades || product.shades.length === 0);
        (product.shades || []).forEach((productShade) => {
            const button = document.createElement("button");
            button.type = "button";
            button.className = "shade-pill";
            button.classList.toggle("active", shade && productShade.code === shade.code);

            const swatch = document.createElement("span");
            swatch.className = "shade-swatch";
            swatch.style.backgroundColor = productShade.color;

            const code = document.createElement("span");
            code.textContent = productShade.code;
            button.append(swatch, code);
            button.addEventListener("click", () => {
                activeProductView.shade = productShade;
                shadeLabel.textContent = `Selected shade: ${productShade.label}`;
                shadeLabel.classList.remove("hidden");
                Array.from(shadeOptions.children).forEach((option) => {
                    option.classList.toggle("active", option === button);
                });
                const shadeImageIndex = images.indexOf(productShade.image || product.image);
                goToProductViewImage(shadeImageIndex >= 0 ? shadeImageIndex : 0);
            });
            shadeOptions.appendChild(button);
        });

        document.getElementById("product-view-price").textContent = formatCurrency(product.price);
        const addButton = document.getElementById("product-view-add-btn");
        addButton.disabled = stock <= 0;
        addButton.textContent = stock > 0 ? "Add to Cart" : "Out of Stock";

        const track = document.getElementById("product-view-gallery-track");
        const dots = document.getElementById("product-view-gallery-dots");
        const controls = document.getElementById("product-view-gallery-controls");
        track.innerHTML = "";
        dots.innerHTML = "";
        images.forEach((image, index) => {
            const slide = document.createElement("div");
            slide.className = "product-gallery-slide";

            const img = document.createElement("img");
            img.src = image;
            img.alt = `${product.name} image ${index + 1}`;
            img.loading = index === 0 ? "eager" : "lazy";
            slide.appendChild(img);
            track.appendChild(slide);

            const dot = document.createElement("button");
            dot.type = "button";
            dot.className = "product-gallery-dot";
            dot.setAttribute("aria-label", `Show ${product.name} image ${index + 1}`);
            dot.addEventListener("click", () => goToProductViewImage(index));
            dots.appendChild(dot);
        });
        controls.classList.toggle("hidden", images.length <= 1);
        dots.classList.toggle("hidden", images.length <= 1);

        openModal("product-view-modal");
        const selectedImage = (shade && shade.image) ? shade.image : product.image;
        const selectedImageIndex = images.indexOf(selectedImage);
        goToProductViewImage(selectedImageIndex >= 0 ? selectedImageIndex : 0);
    }

    // --- Auth Modal Logic ---
    function showAuthError(msg) {
        const box = document.getElementById("auth-error-msg");
        if (!box) return;
        if (!msg) {
            box.textContent = "";
            box.classList.add("hidden");
        } else {
            box.textContent = msg;
            box.classList.remove("hidden");
        }
    }

    function switchAuthTab(tab) {
        showAuthError("");
        document.querySelectorAll("[data-auth-tab]").forEach((btn) => {
            btn.classList.toggle("active", btn.dataset.authTab === tab);
        });
        document.getElementById("login-form")?.classList.toggle("hidden", tab !== "login");
        document.getElementById("register-form")?.classList.toggle("hidden", tab !== "register");
        const title = document.getElementById("auth-modal-title");
        if (title) title.textContent = tab === "login" ? "Welcome Back" : "Create Member Account";
    }

    function openAuthModal(subtitleText = "") {
        const user = getCurrentUser();
        const guestView = document.getElementById("auth-guest-view");
        const profileView = document.getElementById("auth-profile-view");
        showAuthError("");

        if (user) {
            guestView?.classList.add("hidden");
            profileView?.classList.remove("hidden");
            document.getElementById("profile-name-display").textContent = user.name;
            document.getElementById("profile-email-display").textContent = user.email;
            document.getElementById("profile-phone").value = user.phone || "";
            document.getElementById("profile-address").value = user.address || "";
        } else {
            profileView?.classList.add("hidden");
            guestView?.classList.remove("hidden");
            const sub = document.getElementById("auth-modal-subtitle");
            if (sub) {
                sub.textContent = subtitleText || "Sign in or create an account to place orders and track shipping.";
            }
            switchAuthTab("login");
        }

        openModal("auth-modal");
    }

    function handleLoginSubmit(e) {
        e.preventDefault();
        showAuthError("");

        const email = document.getElementById("login-email").value.trim().toLowerCase();
        const password = document.getElementById("login-password").value;
        const users = getUsers();
        const user = users.find((u) => u.email === email);

        if (!user || user.passwordHash !== hashPassword(password)) {
            showAuthError("Invalid email or password. Please check your credentials or create an account.");
            return;
        }

        setSession(user.email);
        updateNavAuthUI();
        renderOrdersSection();
        closeModal("auth-modal");
        showToast(`Signed in as ${user.name}`, "success");

         const authUser = typeof getCurrentUser === 'function' ? getCurrentUser() : user;
        if (authUser && typeof syncUserToSheet === 'function') {
            syncUserToSheet({
              ...authUser,
               fullName: authUser.fullName || authUser.name || ''
           }).catch(err => console.warn('syncUserToSheet error:', err));
        }
        if (pendingCheckoutAfterAuth) {
            pendingCheckoutAfterAuth = false;
            openCheckoutModal();
        }
    }

    function handleRegisterSubmit(e) {
        e.preventDefault();
        showAuthError("");

        const name = document.getElementById("reg-name").value.trim();
        const email = document.getElementById("reg-email").value.trim().toLowerCase();
        const phone = document.getElementById("reg-phone").value.trim();
        const address = document.getElementById("reg-address").value.trim();
        const password = document.getElementById("reg-password").value;

        if (!name || !email || !phone || !address) {
            showAuthError("Please fill in all required fields.");
            return;
        }
        if (password.length < 6) {
            showAuthError("Password must be at least 6 characters.");
            return;
        }

        const users = getUsers();
        if (users.some((u) => u.email === email)) {
            showAuthError("An account with this email already exists. Please sign in.");
            return;
        }

        const newUser = {
            id: `usr-${Date.now()}`,
            name,
            email,
            phone,
            address,
            passwordHash: hashPassword(password),
            createdAt: new Date().toISOString()
        };
        users.push(newUser);
        writeJson(STORAGE_KEYS.USERS, users);
        setSession(newUser.email);

        e.target.reset();
        updateNavAuthUI();
        renderOrdersSection();
        closeModal("auth-modal");
        showToast(`Account created! Welcome, ${newUser.name}`, "success");

        if (typeof syncUserToSheet === "function") {
            syncUserToSheet(newUser).catch((err) => console.warn("syncUserToSheet error:", err));
        }

        if (pendingCheckoutAfterAuth) {
            pendingCheckoutAfterAuth = false;
            openCheckoutModal();
        }
    }

    function handleProfileSave(e) {
        e.preventDefault();
        const user = getCurrentUser();
        if (!user) return;

        const phone = document.getElementById("profile-phone").value.trim();
        const address = document.getElementById("profile-address").value.trim();

        const users = getUsers();
        const target = users.find((u) => u.email === user.email);
        if (target) {
            target.phone = phone;
            target.address = address;
            writeJson(STORAGE_KEYS.USERS, users);
            if (typeof syncUserToSheet === "function") {
                syncUserToSheet(target).catch((err) => console.warn("syncUserToSheet error:", err));
            }
        }

        closeModal("auth-modal");
        showToast("Profile shipping details updated", "success");
    }

    function handleLogout() {
        setSession(null);
        pendingCheckoutAfterAuth = false;
        updateNavAuthUI();
        renderOrdersSection();
        closeModal("auth-modal");
        showToast("Signed out successfully", "info");
    }

    // --- Checkout Logic ---
    function getSelectedCarrierId() {
        const checked = document.querySelector('input[name="carrier"]:checked');
        return checked ? checked.value : "flash";
    }

    function getSelectedPaymentMethod() {
        const checked = document.querySelector('input[name="payment"]:checked');
        return checked ? checked.value : "promptpay";
    }

    function showCheckoutError(msg) {
        const box = document.getElementById("checkout-error-msg");
        if (!box) return;
        if (!msg) {
            box.textContent = "";
            box.classList.add("hidden");
        }
         else {
            box.textContent = msg;
            box.classList.remove("hidden");
        }
    }

    function updateCheckoutTotals() {
        const cart = getCart();
        const subtotal = cart.reduce((sum, item) => sum + item.price * item.quantity, 0);
        const carrierId = getSelectedCarrierId();
        const shipping = calculateShippingFee(subtotal, carrierId);
        const total = subtotal + shipping;

        Object.keys(CARRIERS).forEach((cid) => {
            const feeEl = document.querySelector(`[data-carrier-fee="${cid}"]`);
            if (!feeEl) return;
            const fee = calculateShippingFee(subtotal, cid);
            feeEl.textContent = fee === 0 ? "FREE" : formatCurrency(fee);
        });

        document.getElementById("co-subtotal").textContent = formatCurrency(subtotal);
        document.getElementById("co-shipping").textContent = shipping === 0 ? "FREE" : formatCurrency(shipping);
        document.getElementById("co-total").textContent = formatCurrency(total);
        document.getElementById("qr-amount-label").textContent = formatCurrency(total);
        renderQrInto(document.getElementById("checkout-qr-code"), total, 136);
    }

    function updatePaymentBoxes() {
        const method = getSelectedPaymentMethod();
        document.getElementById("payment-promptpay-box")?.classList.toggle("hidden", method !== "promptpay");
        document.getElementById("payment-card-box")?.classList.toggle("hidden", method !== "card");
    }

    function openCheckoutModal() {
        const cart = getCart();
        if (cart.length === 0) {
            showToast("Please add products to your bag first", "info");
            return;
        }

        const user = getCurrentUser();
        if (!user) {
            pendingCheckoutAfterAuth = true;
            openAuthModal("Please sign in or create an account to complete your order.");
            return;
        }

        showCheckoutError("");
        document.getElementById("co-name").value = user.name || "";
        document.getElementById("co-phone").value = user.phone || "";
        document.getElementById("co-address").value = user.address || "";

        const itemsList = document.getElementById("checkout-items-list");
        itemsList.innerHTML = "";
        cart.forEach((item) => {
            const row = document.createElement("div");
            row.className = "checkout-item-row";

            const left = document.createElement("div");
            left.className = "checkout-item-name";
            const shadeTxt = item.shadeCode ? ` (${item.shadeCode})` : "";
            left.textContent = `${item.name}${shadeTxt} × ${item.quantity}`;

            const right = document.createElement("span");
            right.textContent = formatCurrency(item.price * item.quantity);

            row.append(left, right);
            itemsList.appendChild(row);
        });

        updateCheckoutTotals();
        updatePaymentBoxes();
        openModal("checkout-modal");
    }

    function generateOrderId() {
        const now = new Date();
        const y = now.getFullYear();
        const m = String(now.getMonth() + 1).padStart(2, "0");
        const d = String(now.getDate()).padStart(2, "0");
        const rand = Math.floor(1000 + Math.random() * 9000);
        return `BFG-${y}${m}${d}-${rand}`;
    }

    function generateTrackingNumber(carrier) {
        const digits = String(Math.floor(10000000 + Math.random() * 90000000));
        return `${carrier.prefix}-${digits}`;
    }

    async function handleCheckoutSubmit(e) {
        e.preventDefault();
        showCheckoutError("");
        
        const user = getCurrentUser();
        if (!user) {
            openAuthModal("Your session expired. Please sign in again.");
            return;
        }

        const cart = getCart();
        if (cart.length === 0) {
            showCheckoutError("Your cart is empty.");
            return;
        }

        const stockIssue = getCartStockIssue(cart);
        if (stockIssue) {
            showCheckoutError(`${stockIssue.item.name}: ${stockIssue.available} in stock, but ${stockIssue.requested} requested. Please update your cart.`);
            renderCartUI();
            return;
        }

        const recipientName = document.getElementById("co-name").value.trim();
        const phone = document.getElementById("co-phone").value.trim();
        const address = document.getElementById("co-address").value.trim();
        if (!recipientName || !phone || !address) {
            showCheckoutError("Please complete all shipping address fields.");
            return;
        }

        const paymentMethod = getSelectedPaymentMethod();
        if (paymentMethod === "card") {
            const cardNum = document.getElementById("co-card-number").value.replace(/\s+/g, "");
            const cardExp = document.getElementById("co-card-exp").value.trim();
            const cardCvv = document.getElementById("co-card-cvv").value.trim();
            if (cardNum.length < 12 || !/^\d{2}\/\d{2}$/.test(cardExp) || cardCvv.length < 3) {
                showCheckoutError("Please enter valid card details (Card Number, MM/YY, and CVV).");
                return;
            }
        }

        // Save updated phone/address back to user profile for convenience
        const users = getUsers();
        const profile = users.find((u) => u.email === user.email);
        if (profile) {
            profile.phone = phone;
            profile.address = address;
            writeJson(STORAGE_KEYS.USERS, users);
            user.phone = phone;
            user.address = address;
        }

        const carrier = CARRIERS[getSelectedCarrierId()] || CARRIERS.flash;
        const subtotal = cart.reduce((sum, item) => sum + item.price * item.quantity, 0);
        const shippingFee = calculateShippingFee(subtotal, carrier.id);
        const total = subtotal + shippingFee;
        const nowIso = new Date().toISOString();
        const pendingOrderKey = "bfg_pending_order_id";
        const pendingOrderId = sessionStorage.getItem(pendingOrderKey) || generateOrderId();
        sessionStorage.setItem(pendingOrderKey, pendingOrderId);

        const newOrder = {
            orderId: pendingOrderId,
            trackingNumber: generateTrackingNumber(carrier),
            userEmail: user.email,
            recipientName,
            phone,
            address,
            carrier,
            paymentMethod,
            paymentStatus: paymentMethod === "promptpay" ? "pending" : (paymentMethod === "cod" ? "cod" : "paid"),
            paidAt: paymentMethod === "card" ? nowIso : null,
            items: cart.map((item) => ({ ...item })),
            subtotal,
            shippingFee,
            total,
            createdAt: nowIso,
            autoProgressAt: nowIso,
            statusIndex: 0,
            cancelled: false,
            stockDeducted: true,
            stockManaged: true,
            stockRestored: false,
            lastUpdatedAt: nowIso,
            events: []
        };

        newOrder.events.push({
            stepIndex: 0,
            title: SHIPPING_STEPS[0].label,
            location: SHIPPING_STEPS[0].location,
            detail: SHIPPING_STEPS[0].getDetail(newOrder),
            timestamp: nowIso
        });

        const submitButton = document.querySelector('#checkout-form [type="submit"]');
        if (submitButton?.disabled) return;
        if (submitButton) submitButton.disabled = true;
        try {
            if (typeof completeOrderAndSync !== "function") {
                throw new Error("Shared stock service is unavailable");
            }
            await completeOrderAndSync({
                orderId: newOrder.orderId,
                order: newOrder,
                user,
                cartItems: cart,
                shipping: {
                    recipientName,
                    phone,
                    address,
                    carrier: carrier.name || carrier.id,
                    trackingNumber: newOrder.trackingNumber,
                    paymentMethod: newOrder.paymentMethod
                }
            });
        } catch (error) {
            console.error("Unable to place order:", error);
            showCheckoutError(`We couldn't confirm order ${newOrder.orderId}. Check the Order Delivery sheet before retrying.`);
            if (submitButton) submitButton.disabled = false;
            return;
        }

        const orders = readJson(STORAGE_KEYS.ORDERS, []);
        orders.unshift(newOrder);
        writeJson(STORAGE_KEYS.ORDERS, orders);
        sessionStorage.removeItem(pendingOrderKey);

        window.dispatchEvent(new Event("bfg:inventory-updated"));
        if (typeof syncUserToSheet === "function") {
            syncUserToSheet(user).catch((error) => console.warn("Customer sync failed:", error));
        }

        clearCart();
        activeTrackingQuery = "";
        const searchInput = document.getElementById("tracking-search-input");
        if (searchInput) searchInput.value = "";
        document.getElementById("tracking-clear-btn")?.classList.add("hidden");

        closeModal("checkout-modal");
        if (submitButton) submitButton.disabled = false;
        renderOrdersSection();
        updateNavOrdersBadge();

        if (paymentMethod === "promptpay") {
            openQrPaymentModal(newOrder.orderId);
            showToast(`Order ${newOrder.orderId} created! Scan PromptPay QR to pay.`, "info");
        } else {
            openReceiptModal(newOrder.orderId);
            showToast(`Order ${newOrder.orderId} placed! Tracking: ${newOrder.trackingNumber}`, "success");
        }
    }

    // --- Orders & Shipping Tracking System ---
    function getOrders() {
        return readJson(STORAGE_KEYS.ORDERS, []);
    }

    function getSimulatedShippingTimestamp(order, stepIndex) {
        const createdAtMs = new Date(order.createdAt).getTime();
        return new Date(createdAtMs + SHIPPING_SIMULATED_EVENT_OFFSETS_MS[stepIndex]).toISOString();
    }

    async function cancelOrder(orderId) {
        const orders = getOrders();
        const order = orders.find((o) => o.orderId === orderId);
        if (!order || order.cancelled || order.statusIndex > 1) return;

        if (order.stockManaged && !order.stockRestored) {
            try {
                if (typeof cancelOrderAndRestoreStock !== "function") {
                    throw new Error("Shared stock service is unavailable");
                }
                await cancelOrderAndRestoreStock(order);
                order.stockRestored = true;
                window.dispatchEvent(new Event("bfg:inventory-updated"));
            } catch (error) {
                console.error("Unable to restore shared stock:", error);
                showToast("The order could not be cancelled. Please try again.", "info");
                return;
            }
        } else if (order.stockDeducted && !order.stockRestored) {
            const inventory = getInventory();
            order.items.forEach((item) => {
                if (item.productId && Number.isInteger(inventory[item.productId])) {
                    inventory[item.productId] += item.quantity;
                }
            });
            writeJson(STORAGE_KEYS.INVENTORY, inventory);
            order.stockRestored = true;
            window.dispatchEvent(new Event("bfg:inventory-updated"));
        }

        const nowIso = new Date().toISOString();
        order.cancelled = true;
        order.lastUpdatedAt = nowIso;
        order.autoProgressAt = nowIso;
        order.events.push({
            stepIndex: -1,
            title: "Order Cancelled",
            location: "Customer Request",
            detail: "Order cancelled prior to courier dispatch.",
            timestamp: nowIso
        });

        writeJson(STORAGE_KEYS.ORDERS, orders);
        renderOrdersSection();
        updateNavOrdersBadge();
        showToast(`Order ${order.orderId} has been cancelled`, "info");
    }

    function buildOrderCard(order) {
        const card = document.createElement("article");
        card.className = `order-card ${order.cancelled ? "is-cancelled" : ""}`;

        // Top Header
        const header = document.createElement("div");
        header.className = "order-card-header";

        const idWrap = document.createElement("div");
        const orderTitle = document.createElement("h4");
        orderTitle.textContent = order.orderId;
        const orderMeta = document.createElement("p");
        orderMeta.className = "order-meta";
        orderMeta.textContent = `Placed ${formatDateTime(order.createdAt)} • ${order.carrier.name}`;
        idWrap.append(orderTitle, orderMeta);

        const statusBadge = document.createElement("span");
        const currentStep = SHIPPING_STEPS[order.statusIndex] || SHIPPING_STEPS[0];
        statusBadge.className = `status-pill ${order.cancelled ? "status-cancelled" : `status-${currentStep.key}`}`;
        statusBadge.textContent = order.cancelled ? "Cancelled" : currentStep.label;

        header.append(idWrap, statusBadge);
        card.appendChild(header);

        // Tracking Bar
        const trackBar = document.createElement("div");
        trackBar.className = "tracking-info-bar";

        const trackLeft = document.createElement("div");
        trackLeft.className = "tracking-number-wrap";
        const trackLabel = document.createElement("span");
        trackLabel.textContent = "Tracking No:";
        const trackCode = document.createElement("code");
        trackCode.textContent = order.trackingNumber;
        const copyBtn = document.createElement("button");
        copyBtn.type = "button";
        copyBtn.className = "btn-chip";
        copyBtn.textContent = "Copy";
        copyBtn.addEventListener("click", () => {
            if (navigator.clipboard && navigator.clipboard.writeText) {
                navigator.clipboard.writeText(order.trackingNumber).catch(() => {});
            }
            showToast(`Copied ${order.trackingNumber}`, "info");
        });
        trackLeft.append(trackLabel, trackCode, copyBtn);

        const etaRight = document.createElement("div");
        etaRight.className = "tracking-eta";
        etaRight.textContent = order.cancelled
            ? "Shipment Cancelled"
            : (order.statusIndex === 4 ? "Delivered Successfully" : `Est. Delivery: ${order.carrier.eta}`);

        trackBar.append(trackLeft, etaRight);
        card.appendChild(trackBar);

        // 5-Step Progress Stepper
        if (!order.cancelled) {
            const stepper = document.createElement("div");
            stepper.className = "shipping-stepper";

            SHIPPING_STEPS.forEach((step, idx) => {
                const stepEl = document.createElement("div");
                const isDone = idx <= order.statusIndex;
                const isCurrent = idx === order.statusIndex;
                stepEl.className = `stepper-step ${isDone ? "done" : ""} ${isCurrent ? "current" : ""}`;

                const dot = document.createElement("div");
                dot.className = "stepper-dot";
                dot.textContent = isDone ? "✓" : String(idx + 1);

                const lbl = document.createElement("div");
                lbl.className = "stepper-label";
                lbl.textContent = step.label;

                stepEl.append(dot, lbl);
                stepper.appendChild(stepEl);
            });

            card.appendChild(stepper);
        }

        // Grid: Items + Destination + Carrier Logs
        const bodyGrid = document.createElement("div");
        bodyGrid.className = "order-body-grid";

        // Left: Items & Destination
        const leftCol = document.createElement("div");
        leftCol.className = "order-details-col";

        const shipTo = document.createElement("div");
        shipTo.className = "order-address-box";
        const shipToTitle = document.createElement("strong");
        shipToTitle.textContent = `${order.recipientName} (${order.phone})`;
        const shipToAddr = document.createElement("p");
        shipToAddr.textContent = order.address;
        const payMeta = document.createElement("span");
        payMeta.className = "order-pay-meta";
        const payStatusInfo = formatPaymentStatusBadge(getOrderPaymentStatus(order));
        payMeta.textContent = `Payment: ${formatPaymentName(order.paymentMethod)} (${payStatusInfo.text}) • Total: ${formatCurrency(order.total)}`;
        shipTo.append(shipToTitle, shipToAddr, payMeta);
        leftCol.appendChild(shipTo);

        const itemsWrap = document.createElement("div");
        itemsWrap.className = "order-items-mini";
        order.items.forEach((item) => {
            const itemLine = document.createElement("div");
            itemLine.className = "order-item-mini";

            const img = document.createElement("img");
            img.src = item.image;
            img.alt = item.name;

            const textWrap = document.createElement("div");
            const n = document.createElement("span");
            n.textContent = `${item.name}${item.shadeCode ? ` (${item.shadeCode})` : ""} × ${item.quantity}`;
            const p = document.createElement("small");
            p.textContent = formatCurrency(item.price * item.quantity);
            textWrap.append(n, p);

            itemLine.append(img, textWrap);
            itemsWrap.appendChild(itemLine);
        });
        leftCol.appendChild(itemsWrap);

        // Right: Live Carrier Event Timeline
        const rightCol = document.createElement("div");
        rightCol.className = "order-timeline-col";
        const logTitle = document.createElement("h5");
        logTitle.textContent = "Carrier Tracking Updates";
        rightCol.appendChild(logTitle);

        const timeline = document.createElement("ul");
        timeline.className = "carrier-log-list";
        const reversedEvents = [...(order.events || [])].reverse();
        reversedEvents.forEach((ev, idx) => {
            const li = document.createElement("li");
            li.className = `carrier-log-item ${idx === 0 ? "latest" : ""}`;

            const time = document.createElement("span");
            time.className = "log-time";
            time.textContent = formatDateTime(ev.timestamp);

            const content = document.createElement("div");
            content.className = "log-content";
            const evTitle = document.createElement("strong");
            evTitle.textContent = `${ev.title} — ${ev.location}`;
            const evDesc = document.createElement("p");
            evDesc.textContent = ev.detail;
            content.append(evTitle, evDesc);

            li.append(time, content);
            timeline.appendChild(li);
        });
        rightCol.appendChild(timeline);

        bodyGrid.append(leftCol, rightCol);
        card.appendChild(bodyGrid);

        // Footer Controls for Real-Time Shipping Testing & Order Actions
        const cardFooter = document.createElement("div");
        cardFooter.className = "order-card-footer";

        if (!order.cancelled && getOrderPaymentStatus(order) === "pending") {
            const payQrBtn = document.createElement("button");
            payQrBtn.type = "button";
            payQrBtn.className = "btn-primary btn-sm";
            payQrBtn.textContent = "Pay with PromptPay QR";
            payQrBtn.addEventListener("click", () => openQrPaymentModal(order.orderId));
            cardFooter.appendChild(payQrBtn);
        }

        const receiptBtn = document.createElement("button");
        receiptBtn.type = "button";
        receiptBtn.className = "btn-secondary btn-sm";
        receiptBtn.textContent = "View Receipt";
        receiptBtn.addEventListener("click", () => openReceiptModal(order.orderId));
        cardFooter.appendChild(receiptBtn);

        if (!order.cancelled && order.statusIndex <= 1) {
            const cancelBtn = document.createElement("button");
            cancelBtn.type = "button";
            cancelBtn.className = "btn-danger-ghost btn-sm";
            cancelBtn.textContent = "Cancel Order";
            cancelBtn.addEventListener("click", async () => {
                cancelBtn.disabled = true;
                try {
                    await cancelOrder(order.orderId);
                } finally {
                    cancelBtn.disabled = false;
                }
            });
            cardFooter.appendChild(cancelBtn);
        }

        if (cardFooter.children.length > 0) {
            card.appendChild(cardFooter);
        }

        return card;
    }

    function openTrackingModal(query = null) {
        if (typeof query === "string") {
            activeTrackingQuery = query.trim();
            const searchInput = document.getElementById("tracking-search-input");
            if (searchInput) searchInput.value = activeTrackingQuery;
            document.getElementById("tracking-clear-btn")?.classList.toggle("hidden", !activeTrackingQuery);
        }
        renderOrdersSection();
        openModal("tracking-modal");
    }

    // --- QR Payment Window ---
    function openQrPaymentModal(orderId) {
        const order = getOrders().find((o) => o.orderId === orderId);
        if (!order) return;

        activeQrOrderId = order.orderId;
        document.getElementById("qr-pay-order-id").textContent = order.orderId;
        document.getElementById("qr-pay-amount").textContent = formatCurrency(order.total);
        renderQrInto(document.getElementById("qr-payment-code"), order.total, 204);

        stopQrTimer();
        let remainingSec = 15 * 60;
        const timerEl = document.getElementById("qr-pay-timer");
        const renderTimer = () => {
            if (!timerEl) return;
            const mm = String(Math.floor(remainingSec / 60)).padStart(2, "0");
            const ss = String(remainingSec % 60).padStart(2, "0");
            timerEl.textContent = `${mm}:${ss}`;
        };
        renderTimer();
        qrTimerInterval = setInterval(() => {
            if (remainingSec > 0) {
                remainingSec--;
                renderTimer();
            } else {
                stopQrTimer();
            }
        }, 1000);

        openModal("qr-payment-modal");
    }

    function confirmQrPayment() {
        if (!activeQrOrderId) return;
        const orders = getOrders();
        const order = orders.find((o) => o.orderId === activeQrOrderId);
        if (!order) return;

        const nowIso = new Date().toISOString();
        order.paymentStatus = "paid";
        order.paidAt = nowIso;
        writeJson(STORAGE_KEYS.ORDERS, orders);

        stopQrTimer();
        renderOrdersSection();
        updateNavOrdersBadge();
        showToast(`Payment confirmed for ${order.orderId}!`, "success");
        openReceiptModal(order.orderId);
    }

    function downloadCurrentQrPng() {
        const svg = document.querySelector("#qr-payment-code svg");
        if (!svg) return;

        const serializer = new XMLSerializer();
        const svgStr = serializer.serializeToString(svg);
        const blob = new Blob([svgStr], { type: "image/svg+xml;charset=utf-8" });
        const url = URL.createObjectURL(blob);
        const img = new Image();
        img.onload = () => {
            const canvas = document.createElement("canvas");
            const pad = 24;
            canvas.width = img.width + pad * 2;
            canvas.height = img.height + pad * 2;
            const ctx = canvas.getContext("2d");
            ctx.fillStyle = "#ffffff";
            ctx.fillRect(0, 0, canvas.width, canvas.height);
            ctx.drawImage(img, pad, pad);
            URL.revokeObjectURL(url);

            const link = document.createElement("a");
            link.download = `PromptPay-${activeQrOrderId || "QR"}.png`;
            link.href = canvas.toDataURL("image/png");
            link.click();
            showToast("QR code image downloaded", "success");
        };
        img.src = url;
    }

    // --- Official Receipt Window ---
    function openReceiptModal(orderId) {
        const order = getOrders().find((o) => o.orderId === orderId);
        if (!order) return;

        activeReceiptOrderId = order.orderId;
        const payStatus = getOrderPaymentStatus(order);
        const badgeInfo = formatPaymentStatusBadge(payStatus);

        const badgeEl = document.getElementById("receipt-payment-badge");
        if (badgeEl) {
            badgeEl.className = `status-pill ${badgeInfo.className}`;
            badgeEl.textContent = badgeInfo.text;
        }

        document.getElementById("receipt-number").textContent = `RCP-${order.orderId.replace(/^BFG-/, "")}`;
        document.getElementById("receipt-order-id").textContent = order.orderId;
        document.getElementById("receipt-date").textContent = formatDateTime(order.createdAt);
        document.getElementById("receipt-tracking").textContent = order.trackingNumber;

        document.getElementById("receipt-customer-name").textContent = order.recipientName;
        document.getElementById("receipt-customer-phone").textContent = `Tel: ${order.phone}`;
        document.getElementById("receipt-customer-address").textContent = order.address;

        document.getElementById("receipt-payment-method").textContent = `Method: ${formatPaymentName(order.paymentMethod)}`;
        document.getElementById("receipt-carrier-name").textContent = `Carrier: ${order.carrier?.name || "-"}`;
        const paidAtEl = document.getElementById("receipt-paid-at");
        if (paidAtEl) {
            paidAtEl.textContent = order.paidAt ? `Paid at: ${formatDateTime(order.paidAt)}` : "";
        }

        const tbody = document.getElementById("receipt-items-body");
        if (tbody) {
            tbody.innerHTML = "";
            order.items.forEach((item) => {
                const tr = document.createElement("tr");

                const tdName = document.createElement("td");
                const nameStrong = document.createElement("strong");
                nameStrong.textContent = item.name;
                tdName.appendChild(nameStrong);
                if (item.shadeLabel || item.shadeCode) {
                    const shadeSmall = document.createElement("small");
                    shadeSmall.className = "receipt-item-shade";
                    shadeSmall.textContent = item.shadeLabel || item.shadeCode;
                    tdName.appendChild(shadeSmall);
                }

                const tdQty = document.createElement("td");
                tdQty.className = "text-center";
                tdQty.textContent = String(item.quantity);

                const tdUnit = document.createElement("td");
                tdUnit.className = "text-right";
                tdUnit.textContent = formatCurrency(item.price);

                const tdTotal = document.createElement("td");
                tdTotal.className = "text-right";
                tdTotal.textContent = formatCurrency(item.price * item.quantity);

                tr.append(tdName, tdQty, tdUnit, tdTotal);
                tbody.appendChild(tr);
            });
        }

        document.getElementById("receipt-subtotal").textContent = formatCurrency(order.subtotal);
        document.getElementById("receipt-shipping").textContent = order.shippingFee === 0 ? "FREE" : formatCurrency(order.shippingFee);
        document.getElementById("receipt-total").textContent = formatCurrency(order.total);

        openModal("receipt-modal");
    }

    function renderOrdersSection() {
        const container = document.getElementById("orders-list");
        const noteEl = document.getElementById("tracking-user-note");
        if (!container) return;

        const user = getCurrentUser();
        const allOrders = getOrders();
        const query = activeTrackingQuery.trim().toLowerCase();

        let visibleOrders = [];
        if (query) {
            visibleOrders = allOrders.filter(
                (o) => o.orderId.toLowerCase().includes(query) || o.trackingNumber.toLowerCase().includes(query)
            );
            if (noteEl) {
                noteEl.textContent = `Showing tracking results for "${activeTrackingQuery}" (${visibleOrders.length} found)`;
            }
        } else if (user) {
            visibleOrders = allOrders.filter((o) => o.userEmail === user.email);
            if (noteEl) {
                noteEl.textContent = `Showing orders for ${user.name} (${user.email})`;
            }
        } else {
            if (noteEl) {
                noteEl.textContent = "Sign in to view your orders, or search by Tracking No. (e.g. TH-FLX-88421095).";
            }
        }

        container.innerHTML = "";

        if (visibleOrders.length === 0) {
            const empty = document.createElement("div");
            empty.className = "orders-empty";
            if (query) {
                empty.innerHTML = "<p>No order or tracking number matched your search.</p>";
            } else if (user) {
                empty.innerHTML = "<p>You haven't placed any orders yet. Add items to your bag and place an order to track delivery here!</p>";
            } else {
                const msg = document.createElement("p");
                msg.textContent = "Sign in to see your personal order history, or enter sample tracking TH-FLX-88421095 above.";
                const btn = document.createElement("button");
                btn.type = "button";
                btn.className = "btn-primary";
                btn.textContent = "Sign In / Create Account";
                btn.addEventListener("click", () => openAuthModal());
                empty.append(msg, btn);
            }
            container.appendChild(empty);
            return;
        }

        visibleOrders.forEach((order) => {
            container.appendChild(buildOrderCard(order));
        });
    }

    function updateDueShippingStatuses() {
        const orders = getOrders();
        const now = Date.now();
        let changed = false;

        orders.forEach((order) => {
            if (order.cancelled || order.statusIndex >= SHIPPING_STEPS.length - 1) return;

            let lastMs = new Date(order.autoProgressAt).getTime();
            if (!Number.isFinite(lastMs)) {
                order.autoProgressAt = new Date(now).toISOString();
                changed = true;
                return;
            }

            while (
                order.statusIndex < SHIPPING_STEPS.length - 1 &&
                now - lastMs >= SHIPPING_AUTO_STEP_INTERVAL_MS
            ) {
                order.statusIndex += 1;
                lastMs += SHIPPING_AUTO_STEP_INTERVAL_MS;
                const step = SHIPPING_STEPS[order.statusIndex];
                const timestamp = getSimulatedShippingTimestamp(order, order.statusIndex);
                order.autoProgressAt = new Date(lastMs).toISOString();
                order.lastUpdatedAt = timestamp;
                order.events.push({
                    stepIndex: order.statusIndex,
                    title: step.label,
                    location: step.location,
                    detail: step.getDetail(order),
                    timestamp
                });
                changed = true;
            }
        });

        if (changed) {
            writeJson(STORAGE_KEYS.ORDERS, orders);
            renderOrdersSection();
        }
    }

    // Simulate each shipment step every 20 seconds and catch up after the page is inactive.
    function startShippingAutoProgress() {
        updateDueShippingStatuses();
        setInterval(updateDueShippingStatuses, SHIPPING_AUTO_STEP_INTERVAL_MS);
        document.addEventListener("visibilitychange", () => {
            if (document.visibilityState === "visible") updateDueShippingStatuses();
        });
        window.addEventListener("storage", (event) => {
            if (event.key === STORAGE_KEYS.ORDERS) renderOrdersSection();
        });
    }

    // --- Wire Events ---
    function bindEvents() {
        document.getElementById("product-view-prev-btn")?.addEventListener("click", () => stepProductViewImage(-1));
        document.getElementById("product-view-next-btn")?.addEventListener("click", () => stepProductViewImage(1));
        document.getElementById("product-view-gallery-track")?.addEventListener("scroll", updateProductViewGalleryDots, { passive: true });
        document.getElementById("product-view-add-btn")?.addEventListener("click", () => {
            if (!activeProductView) return;
            if (addToCart(activeProductView.product, activeProductView.shade)) {
                closeModal("product-view-modal");
            }
        });

        document.getElementById("nav-cart-btn")?.addEventListener("click", openCartDrawer);
        document.getElementById("close-cart-btn")?.addEventListener("click", closeCartDrawer);
        document.getElementById("clear-cart-btn")?.addEventListener("click", () => {
            clearCart();
            showToast("Shopping bag cleared", "info");
        });
        document.getElementById("checkout-btn")?.addEventListener("click", openCheckoutModal);

        document.getElementById("nav-auth-btn")?.addEventListener("click", () => openAuthModal());
        document.getElementById("nav-orders-btn")?.addEventListener("click", () => openTrackingModal());
        document.getElementById("nav-tracking-link")?.addEventListener("click", (e) => {
            e.preventDefault();
            openTrackingModal();
        });
        document.getElementById("drawer-backdrop")?.addEventListener("click", () => {
            closeCartDrawer();
            closeAllModals();
        });

        document.querySelectorAll("[data-close-modal]").forEach((btn) => {
            btn.addEventListener("click", () => closeModal(btn.dataset.closeModal));
        });

        document.querySelectorAll("[data-auth-tab]").forEach((btn) => {
            btn.addEventListener("click", () => switchAuthTab(btn.dataset.authTab));
        });

        document.getElementById("fill-demo-btn")?.addEventListener("click", () => {
            document.getElementById("login-email").value = "demo@beautyforgirl.com";
            document.getElementById("login-password").value = "beauty1234";
        });

        document.getElementById("login-form")?.addEventListener("submit", handleLoginSubmit);
        document.getElementById("register-form")?.addEventListener("submit", handleRegisterSubmit);
        document.getElementById("profile-form")?.addEventListener("submit", handleProfileSave);
        document.getElementById("logout-btn")?.addEventListener("click", handleLogout);

        document.querySelectorAll('input[name="carrier"]').forEach((radio) => {
            radio.addEventListener("change", updateCheckoutTotals);
        });
        document.querySelectorAll('input[name="payment"]').forEach((radio) => {
            radio.addEventListener("change", updatePaymentBoxes);
        });
        document.getElementById("checkout-form")?.addEventListener("submit", handleCheckoutSubmit);

        document.getElementById("tracking-search-form")?.addEventListener("submit", (e) => {
            e.preventDefault();
            const val = document.getElementById("tracking-search-input")?.value.trim() || "";
            activeTrackingQuery = val;
            document.getElementById("tracking-clear-btn")?.classList.toggle("hidden", !val);
            renderOrdersSection();
        });

        document.getElementById("tracking-clear-btn")?.addEventListener("click", () => {
            activeTrackingQuery = "";
            const input = document.getElementById("tracking-search-input");
            if (input) input.value = "";
            document.getElementById("tracking-clear-btn")?.classList.add("hidden");
            renderOrdersSection();
        });

        document.getElementById("qr-confirm-paid-btn")?.addEventListener("click", confirmQrPayment);
        document.getElementById("qr-download-btn")?.addEventListener("click", downloadCurrentQrPng);
        document.getElementById("qr-pay-later-btn")?.addEventListener("click", () => openTrackingModal());

        document.getElementById("receipt-print-btn")?.addEventListener("click", () => window.print());
        document.getElementById("receipt-track-btn")?.addEventListener("click", () => openTrackingModal());

        document.addEventListener("keydown", (e) => {
            if (e.key === "Escape") {
                closeCartDrawer();
                closeAllModals();
            }
        });
    }

    window.BFGStore = {
        addToCart,
        getStock: getProductStock,
        openProductViewModal,
        openCartDrawer,
        openAuthModal,
        openCheckoutModal,
        openTrackingModal,
        openQrPaymentModal,
        openReceiptModal
    };

    document.addEventListener("DOMContentLoaded", () => {
        seedInitialData();
        bindEvents();
        updateNavAuthUI();
        renderCartUI();
        renderOrdersSection();
        startShippingAutoProgress();
        if (window.location.hash === "#tracking") {
            openTrackingModal();
        }
    });
})();

window.fetchProductsFromSheet = async function fetchProductsFromSheet() {
  if (!window.SHEET_API_URL && typeof SHEET_API_URL === 'undefined') {
    throw new Error('SHEET_API_URL is missing');
  }
  const url = typeof SHEET_API_URL !== 'undefined' ? SHEET_API_URL : window.SHEET_API_URL;
  const res = await fetch(`${url}?action=products`, { method: 'GET' });
  return res.json();
};
window.syncProductsToSheet = async function syncProductsToSheet(customProducts) {
  const url = typeof SHEET_API_URL !== 'undefined' ? SHEET_API_URL : window.SHEET_API_URL;
  const token = typeof SYNC_TOKEN !== 'undefined' ? SYNC_TOKEN : window.SYNC_TOKEN;

  let list = Array.isArray(customProducts) ? customProducts : [];
  if (list.length === 0 && typeof PRODUCT_CATEGORIES !== 'undefined') {
    list = PRODUCT_CATEGORIES.flatMap((cat) =>
      (cat.items || []).map((item, idx) => ({
        id: item.id || `${cat.id || 'cat'}-${idx + 1}`,
        name: item.name || '',
        category: cat.name || cat.id || '',
        price: Number(item.price || 0),
        stock: Number(item.stock ?? 20),
        netContent: item.netContent || '',
        description: item.description || '',
        images: Array.isArray(item.images) ? item.images : []
      }))
    );
  }

  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify({
      token: token,
      action: 'syncProducts',
      products: list
    })
  });
  return res.json();
};
