/**
 * Generation metadata (genMeta) for moodboard image cards.
 * Pure functions: PNG text chunks in, a small field object out.
 * The ComfyUI workflow graph is never kept.
 */

export const GEN_META_LIMITS = {
    prompt: 4000,
    negativePrompt: 4000,
    notes: 2000,
    model: 200,
    tool: 200,
    seed: 40,
    date: 40,
    lora: 200,
    loraCount: 20,
};

const TEXT_FIELDS = ['prompt', 'negativePrompt', 'model', 'seed', 'tool', 'date', 'notes'];

function clipText(value, max) {
    if (value == null) return '';
    let text = '';
    if (typeof value === 'string') text = value;
    else if (typeof value === 'number' && Number.isFinite(value)) text = String(value);
    else return '';
    text = text.replace(/\u0000/g, '').trim();
    if (text.length > max) text = text.slice(0, max);
    return text;
}

function looksLikeWorkflow(text) {
    if (typeof text !== 'string' || text.length < 40) return false;
    return text.includes('"class_type"') && text.includes('"inputs"');
}

/**
 * One sanitizer for import, manual edit and project load.
 * Unknown keys (workflow, raw graph) are dropped. Empty input returns null.
 */
export function sanitizeGenMeta(input) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
    const limits = GEN_META_LIMITS;
    const out = {};
    TEXT_FIELDS.forEach((key) => {
        let text = clipText(input[key], limits[key]);
        if ((key === 'prompt' || key === 'negativePrompt') && looksLikeWorkflow(text)) text = '';
        if (text) out[key] = text;
    });

    let rawLoras = [];
    if (Array.isArray(input.loras)) rawLoras = input.loras;
    else if (typeof input.loras === 'string' && input.loras.trim()) rawLoras = input.loras.split(/\n+/);

    const loras = [];
    for (let i = 0; i < rawLoras.length && loras.length < limits.loraCount; i++) {
        const entry = clipText(rawLoras[i], limits.lora);
        if (entry && !looksLikeWorkflow(entry)) loras.push(entry);
    }
    if (loras.length) out.loras = loras;
    return Object.keys(out).length ? out : null;
}

export function stripGenMeta(items) {
    if (!Array.isArray(items)) return [];
    return items.map((item) => {
        if (!item || typeof item !== 'object') return item;
        const copy = { ...item };
        delete copy.genMeta;
        if (copy.type === 'group' && Array.isArray(copy.items)) copy.items = stripGenMeta(copy.items);
        return copy;
    });
}

export function itemMatchesGenQuery(item, query, field) {
    const q = String(query || '').trim().toLowerCase();
    if (!q) return true;
    if (!item || item.type !== 'image' || !item.genMeta) return false;
    const meta = item.genMeta;
    const has = (value) => String(value || '').toLowerCase().includes(q);
    const loraHit = Array.isArray(meta.loras) && meta.loras.some((entry) => has(entry));
    const normField = String(field || 'all').trim().toLowerCase();
    if (normField === 'prompt') return has(meta.prompt);
    if (normField === 'negativeprompt' || normField === 'negative') return has(meta.negativePrompt);
    if (normField === 'model' || normField === 'modelo') return has(meta.model);
    if (normField === 'seed') return has(meta.seed);
    if (normField === 'lora' || normField === 'loras') return loraHit;
    if (normField === 'tool') return has(meta.tool);
    if (normField === 'date') return has(meta.date);
    if (normField === 'notes') return has(meta.notes);
    return (
        has(meta.prompt)
        || has(meta.negativePrompt)
        || has(meta.model)
        || has(meta.seed)
        || loraHit
        || has(meta.tool)
        || has(meta.date)
        || has(meta.notes)
    );
}

function readU32(bytes, offset) {
    return ((bytes[offset] << 24) | (bytes[offset + 1] << 16) | (bytes[offset + 2] << 8) | bytes[offset + 3]) >>> 0;
}

function ascii(bytes, offset, length) {
    let text = '';
    for (let i = 0; i < length; i++) text += String.fromCharCode(bytes[offset + i]);
    return text;
}

const UTF8_DECODER = typeof TextDecoder !== 'undefined' ? new TextDecoder('utf-8', { fatal: true }) : null;
const LATIN1_DECODER = typeof TextDecoder !== 'undefined' ? new TextDecoder('iso-8859-1') : null;

function decodeBytes(bytes) {
    if (UTF8_DECODER) {
        try {
            return UTF8_DECODER.decode(bytes);
        } catch (_) {
            if (LATIN1_DECODER) return LATIN1_DECODER.decode(bytes);
        }
    }
    let text = '';
    for (let i = 0; i < bytes.length; i++) text += String.fromCharCode(bytes[i]);
    return text;
}

function cstring(bytes, start) {
    let end = start;
    while (end < bytes.length && bytes[end] !== 0) end++;
    return { text: decodeBytes(bytes.subarray(start, end)), next: end + 1 };
}

async function inflateZlib(bytes) {
    if (typeof DecompressionStream === 'undefined' || !bytes || !bytes.length) return null;
    try {
        const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate'));
        const out = await new Response(stream).arrayBuffer();
        return new Uint8Array(out);
    } catch (err) {
        return null;
    }
}

async function readTextChunk(type, data) {
    if (!data || !data.length) return null;
    if (type === 'tEXt') {
        const key = cstring(data, 0);
        if (!key.text || key.next > data.length) return null;
        return { keyword: key.text, text: decodeBytes(data.subarray(key.next)) };
    }
    if (type === 'zTXt') {
        const key = cstring(data, 0);
        if (!key.text || key.next >= data.length) return null;
        const inflated = await inflateZlib(data.subarray(key.next + 1));
        if (!inflated) return null;
        return { keyword: key.text, text: decodeBytes(inflated) };
    }
    if (type === 'iTXt') {
        const key = cstring(data, 0);
        if (!key.text || key.next + 2 > data.length) return null;
        const flag = data[key.next];
        let cursor = key.next + 2;
        const language = cstring(data, cursor);
        cursor = language.next;
        const translated = cstring(data, cursor);
        cursor = translated.next;
        if (cursor > data.length) return null;
        let payload = data.subarray(cursor);
        if (flag === 1) {
            const inflated = await inflateZlib(payload);
            if (!inflated) return null;
            payload = inflated;
        }
        return { keyword: key.text, text: decodeBytes(payload) };
    }
    return null;
}

function formatPngTime(data) {
    if (!data || data.length < 7) return '';
    const year = (data[0] << 8) | data[1];
    const month = data[2];
    const day = data[3];
    const hour = data[4];
    const minute = data[5];
    const second = data[6];
    if (year < 1970 || month < 1 || month > 12 || day < 1 || day > 31) return '';
    if (hour > 23 || minute > 59 || second > 60) return '';
    const pad = (n) => String(n).padStart(2, '0');
    return year + '-' + pad(month) + '-' + pad(day) + ' ' + pad(hour) + ':' + pad(minute) + ':' + pad(second);
}

function linkId(value) {
    if (!Array.isArray(value) || value.length < 2) return null;
    if (typeof value[1] !== 'number') return null;
    if (typeof value[0] !== 'string' && typeof value[0] !== 'number') return null;
    return String(value[0]);
}

function resolveScalar(graph, value, depth) {
    if (typeof value === 'number' && Number.isFinite(value)) return String(value);
    if (typeof value === 'string' && value.trim()) return value.trim();
    const id = linkId(value);
    if (!id || depth > 6 || !graph[id] || !graph[id].inputs) return '';
    const inputs = graph[id].inputs;
    const next = inputs.value ?? inputs.text ?? inputs.string ?? inputs.seed ?? inputs.noise_seed ?? inputs.int;
    if (next === value) return '';
    return resolveScalar(graph, next, depth + 1);
}

function isSampler(type) {
    return type === 'KSampler' || type === 'KSamplerAdvanced' || type === 'SamplerCustom' || type === 'SamplerCustomAdvanced' || type.indexOf('KSampler') === 0;
}

function collectClipText(graph, nodeId, seen, polarity = 'positive') {
    if (!nodeId || seen.has(nodeId)) return [];
    seen.add(nodeId);
    const node = graph[nodeId];
    if (!node || typeof node !== 'object') return [];
    const type = String(node.class_type || '');
    const inputs = node.inputs || {};
    if (/CLIPTextEncode|TextEncode/i.test(type)) {
        const parts = [];
        const keys = polarity === 'negative'
            ? ['negative_prompt', 'text', 'text_g', 'text_l']
            : ['text', 'text_g', 'text_l', 'prompt'];
        keys.forEach((key) => {
            const text = resolveScalar(graph, inputs[key], 0);
            if (text) parts.push(text);
        });
        return parts;
    }
    const out = [];
    Object.keys(inputs).forEach((key) => {
        if (!/conditioning|positive|negative|cond|guider/i.test(key)) return;
        if (polarity === 'positive' && /negative/i.test(key)) return;
        if (polarity === 'negative' && /positive/i.test(key)) return;
        const id = linkId(inputs[key]);
        if (id) out.push(...collectClipText(graph, id, seen, polarity));
    });
    return out;
}

function readSamplerSeed(graph, node) {
    const inputs = node.inputs || {};
    const direct = resolveScalar(graph, inputs.seed, 0) || resolveScalar(graph, inputs.noise_seed, 0);
    if (direct) return direct;
    const noiseId = linkId(inputs.noise);
    if (!noiseId || !graph[noiseId] || !graph[noiseId].inputs) return '';
    const noise = graph[noiseId].inputs;
    return resolveScalar(graph, noise.noise_seed, 0) || resolveScalar(graph, noise.seed, 0);
}

function formatStrength(value) {
    const number = typeof value === 'number' ? value : Number(value);
    if (!Number.isFinite(number)) return '';
    const rounded = Math.round(number * 1000) / 1000;
    return String(rounded);
}

function asGraph(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    const nodes = Object.keys(value).filter((key) => {
        const node = value[key];
        return node && typeof node === 'object' && typeof node.class_type === 'string';
    });
    if (nodes.length) return value;
    if (value.prompt && typeof value.prompt === 'object') return asGraph(value.prompt);
    return null;
}

export function extractComfyGenMeta(text) {
    let parsed;
    try {
        parsed = JSON.parse(text);
    } catch (err) {
        return null;
    }
    const graph = asGraph(parsed);
    if (!graph) return null;

    const samplers = [];
    const models = [];
    const loras = [];
    Object.keys(graph).forEach((key) => {
        const node = graph[key];
        if (!node || typeof node !== 'object') return;
        const type = String(node.class_type || '');
        const inputs = node.inputs || {};
        if (isSampler(type)) samplers.push(node);
        if (/CheckpointLoader|UNETLoader|UnetLoader|DiffusionModel/i.test(type)) {
            const name = inputs.ckpt_name || inputs.unet_name || inputs.model_name;
            if (typeof name === 'string' && name.trim()) models.push(name.trim());
        }
        if (/LoraLoader/i.test(type) && typeof inputs.lora_name === 'string' && inputs.lora_name.trim()) {
            const strength = formatStrength(inputs.strength_model);
            loras.push(strength ? inputs.lora_name.trim() + ':' + strength : inputs.lora_name.trim());
        }
    });

    let positive = [];
    let negative = [];
    let seed = '';
    samplers.forEach((sampler) => {
        const inputs = sampler.inputs || {};
        if (!positive.length && inputs.positive != null) positive = collectClipText(graph, linkId(inputs.positive), new Set(), 'positive');
        if (!negative.length && inputs.negative != null) negative = collectClipText(graph, linkId(inputs.negative), new Set(), 'negative');
        if (inputs.guider != null) {
            const guiderId = linkId(inputs.guider);
            const guider = guiderId ? graph[guiderId] : null;
            const gInputs = guider?.inputs || {};
            if (!positive.length) {
                const posTarget = linkId(gInputs.positive) || linkId(gInputs.conditioning);
                if (posTarget) positive = collectClipText(graph, posTarget, new Set(), 'positive');
            }
            if (!negative.length && gInputs.negative != null) {
                negative = collectClipText(graph, linkId(gInputs.negative), new Set(), 'negative');
            }
        }
        if (!seed) seed = readSamplerSeed(graph, sampler);
    });

    return sanitizeGenMeta({
        prompt: positive.join('\n'),
        negativePrompt: negative.join('\n'),
        model: models.filter((name, index) => models.indexOf(name) === index).join(', '),
        seed: seed,
        loras: loras,
        tool: 'ComfyUI',
    });
}

export function parseA1111Parameters(text) {
    if (typeof text !== 'string' || !text.trim()) return null;
    const source = text.replace(/\r\n/g, '\n');
    let positive = source.trim();
    let negative = '';
    let settings = '';
    const negMatch = source.match(/(?:^|\n)Negative prompt:\s*/i);
    if (negMatch) {
        positive = source.slice(0, negMatch.index).trim();
        const rest = source.slice(negMatch.index + negMatch[0].length);
        const stepsAt = rest.search(/(?:^|\n)Steps:\s*/i);
        if (stepsAt >= 0) {
            negative = rest.slice(0, stepsAt).trim();
            settings = rest.slice(stepsAt).replace(/^\n/, '');
        } else {
            negative = rest.trim();
        }
    } else {
        const lines = source.split('\n');
        const stepsIndex = lines.findIndex((line) => /^Steps:\s*/i.test(line.trim()));
        if (stepsIndex >= 0) {
            positive = lines.slice(0, stepsIndex).join('\n').trim();
            settings = lines.slice(stepsIndex).join('\n');
        }
    }

    const seedMatch = settings.match(/(?:^|,)\s*Seed:\s*([^,\n]+)/i);
    const modelMatch = settings.match(/(?:^|,)\s*Model:\s*([^,\n]+)/i);
    const loras = [];
    const tag = /<lora:([^:>]+):([^>]+)>/gi;
    const haystack = positive + '\n' + negative;
    let match;
    while ((match = tag.exec(haystack))) {
        const name = match[1].trim();
        const weight = match[2].trim();
        if (name) loras.push(weight ? name + ':' + weight : name);
    }
    if (!loras.length) {
        const hashes = settings.match(/Lora hashes:\s*"([^"]*)"/i);
        if (hashes && hashes[1]) {
            hashes[1].split(',').forEach((part) => {
                const name = part.split(':')[0].trim().replace(/^"|"$/g, '');
                if (name) loras.push(name);
            });
        }
    }

    return sanitizeGenMeta({
        prompt: positive,
        negativePrompt: negative,
        model: modelMatch ? modelMatch[1].trim() : '',
        seed: seedMatch ? seedMatch[1].trim() : '',
        loras: loras,
        tool: 'A1111',
    });
}

function hasPngSignature(bytes) {
    const sig = [137, 80, 78, 71, 13, 10, 26, 10];
    if (!bytes || bytes.length < 8) return false;
    for (let i = 0; i < 8; i++) if (bytes[i] !== sig[i]) return false;
    return true;
}

function readU16LE(bytes, offset) {
    return (bytes[offset] | (bytes[offset + 1] << 8)) >>> 0;
}

function readU16BE(bytes, offset) {
    return ((bytes[offset] << 8) | bytes[offset + 1]) >>> 0;
}

function readU32LE(bytes, offset) {
    return ((bytes[offset]) | (bytes[offset + 1] << 8) | (bytes[offset + 2] << 16) | (bytes[offset + 3] << 24)) >>> 0;
}

function decodeExifUserComment(raw) {
    if (!raw || !raw.length) return '';
    if (raw.length >= 8) {
        const prefix = ascii(raw, 0, 8);
        if (prefix.startsWith('ASCII\0')) {
            return decodeBytes(raw.subarray(8)).replace(/\u0000+$/g, '').trim();
        }
        if (prefix.startsWith('UNICODE\0')) {
            const payload = raw.subarray(8);
            try {
                return new TextDecoder('utf-16le').decode(payload).replace(/\u0000+$/g, '').trim();
            } catch (_) {
                return decodeBytes(payload).replace(/\u0000+$/g, '').trim();
            }
        }
    }
    return decodeBytes(raw).replace(/\u0000+$/g, '').trim();
}

function parseExifTiffTexts(tiffBytes) {
    const out = [];
    if (!tiffBytes || tiffBytes.length < 8) return out;
    const endian = ascii(tiffBytes, 0, 2);
    const isLE = endian === 'II';
    if (!isLE && endian !== 'MM') return out;
    const u16 = (off) => (off + 2 <= tiffBytes.length ? (isLE ? readU16LE(tiffBytes, off) : readU16BE(tiffBytes, off)) : 0);
    const u32 = (off) => (off + 4 <= tiffBytes.length ? (isLE ? readU32LE(tiffBytes, off) : readU32(tiffBytes, off)) : 0);
    if (u16(2) !== 42) return out;
    const ifd0Offset = u32(4);
    const typeSizes = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 7: 1 };
    const visited = new Set();

    const walkIfd = (ifdOff) => {
        if (!ifdOff || ifdOff + 2 > tiffBytes.length || visited.has(ifdOff)) return;
        visited.add(ifdOff);
        const count = u16(ifdOff);
        for (let i = 0; i < count; i++) {
            const entry = ifdOff + 2 + i * 12;
            if (entry + 12 > tiffBytes.length) break;
            const tag = u16(entry);
            const type = u16(entry + 2);
            const cnt = u32(entry + 4);
            const unitSize = typeSizes[type] || 1;
            const totalBytes = cnt * unitSize;
            const valOffset = totalBytes <= 4 ? (entry + 8) : u32(entry + 8);
            if (tag === 0x8769) {
                walkIfd(u32(entry + 8));
                continue;
            }
            if ((tag === 0x9286 || tag === 0x010e || tag === 0x0132) && valOffset + totalBytes <= tiffBytes.length) {
                const slice = tiffBytes.subarray(valOffset, valOffset + totalBytes);
                const text = tag === 0x9286 ? decodeExifUserComment(slice) : decodeBytes(slice).replace(/\u0000+$/g, '').trim();
                if (text) out.push({ tag, text });
            }
        }
    };
    walkIfd(ifd0Offset);
    return out;
}

function unescapeXmlEntities(str) {
    return String(str || '')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&quot;/g, '"')
        .replace(/&#39;/g, "'")
        .replace(/&apos;/g, "'")
        .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
        .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(parseInt(dec, 10)))
        .replace(/&amp;/g, '&');
}

function parseMetaFromTextCandidate(rawText) {
    const trimmed = String(rawText || '').trim();
    if (!trimmed) return null;
    if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
        const comfy = extractComfyGenMeta(trimmed);
        if (comfy) return comfy;
        try {
            const obj = JSON.parse(trimmed);
            if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
                const direct = sanitizeGenMeta(obj);
                if (direct) return direct;
            }
        } catch (_) {}
    }
    if (/Negative prompt:|Steps:|Sampler:|Model:|Seed:|parameters/i.test(trimmed) || trimmed.includes('\n')) {
        const a1111 = parseA1111Parameters(trimmed);
        if (a1111) return a1111;
    }
    return null;
}

function extractXmpGenMeta(xmlText) {
    if (!xmlText || typeof xmlText !== 'string') return null;
    const liMatches = [...xmlText.matchAll(/<rdf:li\b[^>]*>([\s\S]*?)<\/rdf:li>/gi)];
    for (const m of liMatches) {
        const candidate = unescapeXmlEntities(m[1]).trim();
        const parsed = parseMetaFromTextCandidate(candidate);
        if (parsed) return parsed;
    }
    const ucMatch = xmlText.match(/<exif:UserComment\b[^>]*>([\s\S]*?)<\/exif:UserComment>/i);
    if (ucMatch) {
        const parsed = parseMetaFromTextCandidate(unescapeXmlEntities(ucMatch[1]));
        if (parsed) return parsed;
    }
    const readAttr = (name) => {
        const rx = new RegExp(`(?:mood|sd|gen):${name}\\s*=\\s*"([^"]*)"`, 'i');
        const m = xmlText.match(rx);
        return m ? unescapeXmlEntities(m[1]) : '';
    };
    const prompt = readAttr('prompt');
    const negativePrompt = readAttr('negativePrompt');
    const model = readAttr('model');
    const seed = readAttr('seed');
    if (prompt || negativePrompt || model || seed) {
        return sanitizeGenMeta({ prompt, negativePrompt, model, seed });
    }
    return null;
}

function extractExifGenMeta(exifBytes) {
    if (!exifBytes || exifBytes.length < 6) return null;
    let tiff = exifBytes;
    if (exifBytes.length >= 6 && ascii(exifBytes, 0, 4) === 'Exif' && exifBytes[4] === 0 && exifBytes[5] === 0) {
        tiff = exifBytes.subarray(6);
    }
    const texts = parseExifTiffTexts(tiff);
    let dateText = '';
    for (const item of texts) {
        if (item.tag === 0x0132 && !dateText) {
            dateText = item.text;
            continue;
        }
        const parsed = parseMetaFromTextCandidate(item.text);
        if (parsed) {
            if (dateText && !parsed.date) return sanitizeGenMeta({ ...parsed, date: dateText });
            return parsed;
        }
    }
    return null;
}

function extractWebpGenMeta(bytes) {
    if (!bytes || bytes.length < 16) return null;
    if (ascii(bytes, 0, 4) !== 'RIFF' || ascii(bytes, 8, 4) !== 'WEBP') return null;
    let offset = 12;
    let xmpFallback = null;
    while (offset + 8 <= bytes.length) {
        const chunkId = ascii(bytes, offset, 4);
        const chunkSize = readU32LE(bytes, offset + 4);
        const dataStart = offset + 8;
        const dataEnd = Math.min(bytes.length, dataStart + chunkSize);
        const slice = bytes.subarray(dataStart, dataEnd);
        if (chunkId === 'EXIF') {
            const m = extractExifGenMeta(slice);
            if (m) return m;
        } else if (chunkId === 'XMP ') {
            const m = extractXmpGenMeta(decodeBytes(slice));
            if (m && !xmpFallback) xmpFallback = m;
        }
        offset = dataStart + chunkSize + (chunkSize % 2);
    }
    return xmpFallback;
}

function extractJpegGenMeta(bytes) {
    if (!bytes || bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
    let offset = 2;
    let xmpFallback = null;
    while (offset + 4 <= bytes.length) {
        if (bytes[offset] !== 0xff) {
            offset++;
            continue;
        }
        while (offset < bytes.length && bytes[offset] === 0xff) offset++;
        if (offset >= bytes.length) break;
        const marker = bytes[offset++];
        if (marker === 0xd9 || marker === 0xda) break; // EOI or SOS
        if ((marker >= 0xd0 && marker <= 0xd8) || marker === 0x01 || marker === 0x00) continue;
        if (offset + 2 > bytes.length) break;
        const segLen = readU16BE(bytes, offset);
        if (segLen < 2 || offset + segLen > bytes.length) break;
        const payload = bytes.subarray(offset + 2, offset + segLen);
        if (marker === 0xe1) {
            if (payload.length >= 6 && ascii(payload, 0, 4) === 'Exif' && payload[4] === 0 && payload[5] === 0) {
                const m = extractExifGenMeta(payload.subarray(6));
                if (m) return m;
            } else if (payload.length >= 29 && ascii(payload, 0, 29) === 'http://ns.adobe.com/xap/1.0/\0') {
                const m = extractXmpGenMeta(decodeBytes(payload.subarray(29)));
                if (m && !xmpFallback) xmpFallback = m;
            }
        } else if (marker === 0xfe) {
            const m = parseMetaFromTextCandidate(decodeBytes(payload));
            if (m) return m;
        }
        offset += segLen;
    }
    return xmpFallback;
}

export async function readGenMetaFromBuffer(buffer) {
    try {
        const bytes = buffer instanceof Uint8Array
            ? buffer
            : buffer instanceof ArrayBuffer
                ? new Uint8Array(buffer)
                : null;
        if (!bytes || bytes.length < 8) return null;
        if (bytes.length >= 12 && ascii(bytes, 0, 4) === 'RIFF' && ascii(bytes, 8, 4) === 'WEBP') {
            return extractWebpGenMeta(bytes);
        }
        if (bytes[0] === 0xff && bytes[1] === 0xd8) {
            return extractJpegGenMeta(bytes);
        }
        if (!hasPngSignature(bytes)) return null;

        let promptText = null;
        let parametersText = null;
        let dateText = '';
        let offset = 8;
        while (offset + 12 <= bytes.length) {
            const length = readU32(bytes, offset);
            if (offset + 12 + length > bytes.length) break;
            const type = ascii(bytes, offset + 4, 4);
            const data = bytes.subarray(offset + 8, offset + 8 + length);
            offset += 12 + length;
            if (type === 'IEND') break;
            if (type === 'tIME' && !dateText) dateText = formatPngTime(data);
            if (type !== 'tEXt' && type !== 'iTXt' && type !== 'zTXt') continue;
            const parsed = await readTextChunk(type, data);
            if (!parsed || !parsed.keyword) continue;
            const key = parsed.keyword.trim();
            if (!key || key.toLowerCase() === 'workflow') continue;
            if (key === 'prompt' && promptText == null) promptText = parsed.text;
            else if (key === 'parameters' && parametersText == null) parametersText = parsed.text;
            else if (!dateText && /^(Creation Time|date:create|Date|datetime)$/i.test(key)) dateText = parsed.text || '';
        }

        let meta = null;
        if (promptText) meta = extractComfyGenMeta(promptText);
        if (!meta && parametersText) meta = parseA1111Parameters(parametersText);
        if (!meta) return null;
        if (dateText && !meta.date) {
            const withDate = sanitizeGenMeta({ ...meta, date: dateText });
            return withDate;
        }
        return meta;
    } catch (err) {
        return null;
    }
}

const GenMetaApi = {
    GEN_META_LIMITS,
    sanitizeGenMeta,
    stripGenMeta,
    itemMatchesGenQuery,
    extractComfyGenMeta,
    parseA1111Parameters,
    readGenMetaFromBuffer,
};

if (typeof window !== 'undefined') window.GenMeta = GenMetaApi;
