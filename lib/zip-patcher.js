/**
 * Memory-Safe Central-Directory ZIP Patcher for Cloudflare Workers & Node 22+.
 * Uses pure Uint8Array slicing + Web CompressionStream/DecompressionStream ('deflate-raw')
 * so only targeted JSON entries (~KB) are ever decompressed/recompressed, while multi-MB
 * binary media entries (images, videos, PDFs, audio) are copied verbatim with zero re-deflate.
 */

const TEXT_ENCODER = new TextEncoder();
const TEXT_DECODER = new TextDecoder();

const SIG_LFH = 0x04034b50;
const SIG_CDH = 0x02014b50;
const SIG_EOCD = 0x06054b50;
const SIG_ZIP64_EOCD_LOCATOR = 0x07064b50;

const CRC32_TABLE = (() => {
    const tbl = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
        let c = n;
        for (let k = 0; k < 8; k++) {
            c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
        }
        tbl[n] = c >>> 0;
    }
    return tbl;
})();

export function computeCrc32(bytes) {
    let crc = 0xffffffff;
    for (let i = 0; i < bytes.byteLength; i++) {
        crc = CRC32_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
    }
    return (crc ^ 0xffffffff) >>> 0;
}

async function runStreamTransform(bytes, stream) {
    const writer = stream.writable.getWriter();
    const writePromise = writer.write(bytes).then(() => writer.close());
    const reader = stream.readable.getReader();
    const chunks = [];
    let total = 0;
    try {
        while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            if (value && value.byteLength > 0) {
                chunks.push(value);
                total += value.byteLength;
            }
        }
    } finally {
        reader.releaseLock();
    }
    await writePromise;
    const out = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
        out.set(chunk, offset);
        offset += chunk.byteLength;
    }
    return out;
}

async function inflateRawBytes(bytes) {
    if (typeof DecompressionStream === 'function') {
        return runStreamTransform(bytes, new DecompressionStream('deflate-raw'));
    }
    const zlib = await import('node:zlib');
    return new Uint8Array(zlib.inflateRawSync(bytes));
}

async function deflateRawBytes(bytes) {
    if (typeof CompressionStream === 'function') {
        return runStreamTransform(bytes, new CompressionStream('deflate-raw'));
    }
    const zlib = await import('node:zlib');
    return new Uint8Array(zlib.deflateRawSync(bytes, { level: 6 }));
}

function findEocdOffset(bytes, view) {
    if (bytes.byteLength < 22) {
        throw new Error('Invalid ZIP archive: too small for EOCD');
    }
    const minOff = Math.max(0, bytes.byteLength - 65557);
    for (let pos = bytes.byteLength - 22; pos >= minOff; pos--) {
        if (bytes[pos] === 0x50 && view.getUint32(pos, true) === SIG_EOCD) {
            const commentLen = view.getUint16(pos + 20, true);
            if (pos + 22 + commentLen === bytes.byteLength) {
                return pos;
            }
        }
    }
    throw new Error('Invalid ZIP archive: End of Central Directory not found');
}

function parseCentralDirectory(bytes) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const eocdOffset = findEocdOffset(bytes, view);

    // Reject ZIP64 or multi-disk spanning cleanly rather than corrupting offsets
    if (eocdOffset >= 20 && view.getUint32(eocdOffset - 20, true) === SIG_ZIP64_EOCD_LOCATOR) {
        throw new Error('ZIP64 archives are not supported by share sanitizer');
    }

    const diskNo = view.getUint16(eocdOffset + 4, true);
    const cdDisk = view.getUint16(eocdOffset + 6, true);
    const totalEntries = view.getUint16(eocdOffset + 10, true);
    const cdSize = view.getUint32(eocdOffset + 12, true);
    const cdOffset = view.getUint32(eocdOffset + 16, true);
    const eocdCommentLen = view.getUint16(eocdOffset + 20, true);
    const eocdComment = bytes.subarray(eocdOffset + 22, eocdOffset + 22 + eocdCommentLen);

    if (diskNo !== 0 || cdDisk !== 0 || totalEntries === 0xffff || cdOffset === 0xffffffff) {
        throw new Error('Unsupported multi-disk or ZIP64 archive');
    }
    if (cdOffset + cdSize > eocdOffset) {
        throw new Error('Corrupt ZIP archive: Central Directory exceeds bounds');
    }

    const entries = [];
    let ptr = cdOffset;
    for (let i = 0; i < totalEntries; i++) {
        if (ptr + 46 > cdOffset + cdSize || view.getUint32(ptr, true) !== SIG_CDH) {
            throw new Error('Corrupt ZIP archive: invalid Central Directory Header');
        }
        const versionMadeBy = view.getUint16(ptr + 4, true);
        const versionNeeded = view.getUint16(ptr + 6, true);
        const flags = view.getUint16(ptr + 8, true);
        const method = view.getUint16(ptr + 10, true);
        const modTime = view.getUint16(ptr + 12, true);
        const modDate = view.getUint16(ptr + 14, true);
        const crc32 = view.getUint32(ptr + 16, true);
        const compSize = view.getUint32(ptr + 20, true);
        const uncompSize = view.getUint32(ptr + 24, true);
        const nameLen = view.getUint16(ptr + 28, true);
        const extraLen = view.getUint16(ptr + 30, true);
        const commentLen = view.getUint16(ptr + 32, true);
        const diskStart = view.getUint16(ptr + 34, true);
        const internalAttr = view.getUint16(ptr + 36, true);
        const externalAttr = view.getUint32(ptr + 38, true);
        const localHeaderOffset = view.getUint32(ptr + 42, true);

        const metaEnd = ptr + 46 + nameLen + extraLen + commentLen;
        if (metaEnd > cdOffset + cdSize) {
            throw new Error('Corrupt ZIP archive: Central Directory entry overflow');
        }

        const nameBytes = bytes.subarray(ptr + 46, ptr + 46 + nameLen);
        const cdExtra = bytes.subarray(ptr + 46 + nameLen, ptr + 46 + nameLen + extraLen);
        const cdComment = bytes.subarray(ptr + 46 + nameLen + extraLen, metaEnd);
        const name = TEXT_DECODER.decode(nameBytes);

        if (localHeaderOffset + 30 > cdOffset || view.getUint32(localHeaderOffset, true) !== SIG_LFH) {
            throw new Error(`Corrupt ZIP archive: invalid Local File Header for ${name}`);
        }
        const lfhNameLen = view.getUint16(localHeaderOffset + 26, true);
        const lfhExtraLen = view.getUint16(localHeaderOffset + 28, true);
        const dataStart = localHeaderOffset + 30 + lfhNameLen + lfhExtraLen;
        if (dataStart + compSize > cdOffset) {
            throw new Error(`Corrupt ZIP archive: compressed payload out of bounds for ${name}`);
        }

        const isDir = name.endsWith('/');
        const payload = bytes.subarray(dataStart, dataStart + compSize);
        const lfhExtra = bytes.subarray(localHeaderOffset + 30 + lfhNameLen, dataStart);

        entries.push({
            name,
            nameBytes,
            isDir,
            versionMadeBy,
            versionNeeded,
            flags,
            method,
            modTime,
            modDate,
            crc32,
            compSize,
            uncompSize,
            diskStart,
            internalAttr,
            externalAttr,
            lfhExtra,
            cdExtra,
            cdComment,
            payload,
        });

        ptr = metaEnd;
    }

    return { entries, eocdComment };
}

/**
 * Inspects matching JSON entries inside a ZIP archive via Central Directory indexing.
 * If zero entries change, returns `{ bytes: inputBytes, modified: false }` (zero-copy!).
 * Otherwise rebuilds the archive copying all non-modified binary payloads verbatim without
 * ever inflating/re-compressing images, videos, PDFs, or audio.
 *
 * @param {Uint8Array} rawBytes
 * @param {(name: string) => boolean} matchPath
 * @param {(name: string, text: string) => Promise<string | null> | string | null} transformJsonText
 */
export async function patchZipJsonEntries(rawBytes, matchPath, transformJsonText) {
    const input = rawBytes instanceof Uint8Array ? rawBytes : new Uint8Array(rawBytes || 0);
    const { entries, eocdComment } = parseCentralDirectory(input);

    let modified = false;
    const processed = [];

    for (let i = 0; i < entries.length; i++) {
        const entry = entries[i];
        let replacement = null;

        if (!entry.isDir && matchPath(entry.name)) {
            if ((entry.flags & 0x0001) !== 0) {
                throw new Error(`Encrypted ZIP entry cannot be sanitized: ${entry.name}`);
            }
            let rawTextBytes;
            if (entry.method === 0) {
                rawTextBytes = entry.payload;
            } else if (entry.method === 8) {
                rawTextBytes = await inflateRawBytes(entry.payload);
            } else {
                throw new Error(`Unsupported ZIP compression method (${entry.method}) on ${entry.name}`);
            }
            const text = TEXT_DECODER.decode(rawTextBytes);
            const updatedText = await transformJsonText(entry.name, text);
            if (typeof updatedText === 'string') {
                const encoded = TEXT_ENCODER.encode(updatedText);
                const crc = computeCrc32(encoded);
                const deflated = await deflateRawBytes(encoded);
                replacement = {
                    flags: (entry.flags & ~0x0008) | 0x0800,
                    method: 8,
                    crc32: crc,
                    compSize: deflated.byteLength,
                    uncompSize: encoded.byteLength,
                    payload: deflated,
                    lfhExtra: new Uint8Array(0),
                    cdExtra: new Uint8Array(0),
                };
                modified = true;
            }
        }

        processed.push({ entry, replacement });
    }

    if (!modified) {
        return { bytes: input, modified: false };
    }

    // Calculate exact byte length for single allocation
    let dataSectionLen = 0;
    let cdSectionLen = 0;
    for (let i = 0; i < processed.length; i++) {
        const { entry, replacement } = processed[i];
        const compPayload = replacement ? replacement.payload : entry.payload;
        const lfhExtra = replacement ? replacement.lfhExtra : entry.lfhExtra;
        const cdExtra = replacement ? replacement.cdExtra : entry.cdExtra;
        dataSectionLen += 30 + entry.nameBytes.byteLength + lfhExtra.byteLength + compPayload.byteLength;
        cdSectionLen += 46 + entry.nameBytes.byteLength + cdExtra.byteLength + entry.cdComment.byteLength;
    }
    const eocdLen = 22 + eocdComment.byteLength;
    const totalLen = dataSectionLen + cdSectionLen + eocdLen;

    const out = new Uint8Array(totalLen);
    const outView = new DataView(out.buffer, out.byteOffset, out.byteLength);

    let writePtr = 0;
    const offsets = new Array(processed.length);

    for (let i = 0; i < processed.length; i++) {
        const { entry, replacement } = processed[i];
        offsets[i] = writePtr;

        // Clear bit 3 (data descriptor) since we always stamp exact CRC/sizes from CD into LFH
        const flags = replacement ? replacement.flags : (entry.flags & ~0x0008);
        const method = replacement ? replacement.method : entry.method;
        const crc32 = replacement ? replacement.crc32 : entry.crc32;
        const compSize = replacement ? replacement.compSize : entry.compSize;
        const uncompSize = replacement ? replacement.uncompSize : entry.uncompSize;
        const lfhExtra = replacement ? replacement.lfhExtra : entry.lfhExtra;
        const payload = replacement ? replacement.payload : entry.payload;

        outView.setUint32(writePtr, SIG_LFH, true);
        outView.setUint16(writePtr + 4, Math.max(20, entry.versionNeeded || 20), true);
        outView.setUint16(writePtr + 6, flags, true);
        outView.setUint16(writePtr + 8, method, true);
        outView.setUint16(writePtr + 10, entry.modTime, true);
        outView.setUint16(writePtr + 12, entry.modDate, true);
        outView.setUint32(writePtr + 14, crc32 >>> 0, true);
        outView.setUint32(writePtr + 18, compSize >>> 0, true);
        outView.setUint32(writePtr + 22, uncompSize >>> 0, true);
        outView.setUint16(writePtr + 26, entry.nameBytes.byteLength, true);
        outView.setUint16(writePtr + 28, lfhExtra.byteLength, true);
        writePtr += 30;

        out.set(entry.nameBytes, writePtr);
        writePtr += entry.nameBytes.byteLength;
        if (lfhExtra.byteLength > 0) {
            out.set(lfhExtra, writePtr);
            writePtr += lfhExtra.byteLength;
        }
        if (payload.byteLength > 0) {
            out.set(payload, writePtr);
            writePtr += payload.byteLength;
        }
    }

    const cdStartOffset = writePtr;
    for (let i = 0; i < processed.length; i++) {
        const { entry, replacement } = processed[i];
        const flags = replacement ? replacement.flags : (entry.flags & ~0x0008);
        const method = replacement ? replacement.method : entry.method;
        const crc32 = replacement ? replacement.crc32 : entry.crc32;
        const compSize = replacement ? replacement.compSize : entry.compSize;
        const uncompSize = replacement ? replacement.uncompSize : entry.uncompSize;
        const cdExtra = replacement ? replacement.cdExtra : entry.cdExtra;

        outView.setUint32(writePtr, SIG_CDH, true);
        outView.setUint16(writePtr + 4, entry.versionMadeBy || 20, true);
        outView.setUint16(writePtr + 6, Math.max(20, entry.versionNeeded || 20), true);
        outView.setUint16(writePtr + 8, flags, true);
        outView.setUint16(writePtr + 10, method, true);
        outView.setUint16(writePtr + 12, entry.modTime, true);
        outView.setUint16(writePtr + 14, entry.modDate, true);
        outView.setUint32(writePtr + 16, crc32 >>> 0, true);
        outView.setUint32(writePtr + 20, compSize >>> 0, true);
        outView.setUint32(writePtr + 24, uncompSize >>> 0, true);
        outView.setUint16(writePtr + 28, entry.nameBytes.byteLength, true);
        outView.setUint16(writePtr + 30, cdExtra.byteLength, true);
        outView.setUint16(writePtr + 32, entry.cdComment.byteLength, true);
        outView.setUint16(writePtr + 34, entry.diskStart, true);
        outView.setUint16(writePtr + 36, entry.internalAttr, true);
        outView.setUint32(writePtr + 38, entry.externalAttr >>> 0, true);
        outView.setUint32(writePtr + 42, offsets[i] >>> 0, true);
        writePtr += 46;

        out.set(entry.nameBytes, writePtr);
        writePtr += entry.nameBytes.byteLength;
        if (cdExtra.byteLength > 0) {
            out.set(cdExtra, writePtr);
            writePtr += cdExtra.byteLength;
        }
        if (entry.cdComment.byteLength > 0) {
            out.set(entry.cdComment, writePtr);
            writePtr += entry.cdComment.byteLength;
        }
    }

    const actualCdSize = writePtr - cdStartOffset;
    outView.setUint32(writePtr, SIG_EOCD, true);
    outView.setUint16(writePtr + 4, 0, true);
    outView.setUint16(writePtr + 6, 0, true);
    outView.setUint16(writePtr + 8, processed.length, true);
    outView.setUint16(writePtr + 10, processed.length, true);
    outView.setUint32(writePtr + 12, actualCdSize >>> 0, true);
    outView.setUint32(writePtr + 16, cdStartOffset >>> 0, true);
    outView.setUint16(writePtr + 20, eocdComment.byteLength, true);
    writePtr += 22;
    if (eocdComment.byteLength > 0) {
        out.set(eocdComment, writePtr);
    }

    return { bytes: out, modified: true };
}
