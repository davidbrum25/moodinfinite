import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import JSZip from 'jszip';
import puppeteer from 'puppeteer';
import { getChromeExecutable } from './helpers/chrome.mjs';
import { createLocalD1 } from '../lib/local-d1.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

function findFreePort() {
    return new Promise((resolve, reject) => {
        const srv = net.createServer();
        srv.unref();
        srv.on('error', reject);
        srv.listen(0, '127.0.0.1', () => {
            const addr = srv.address();
            const port = typeof addr === 'object' && addr ? addr.port : 0;
            srv.close(() => resolve(port));
        });
    });
}

async function waitForServer(baseUrl, timeoutMs = 10000) {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
        try {
            const res = await fetch(`${baseUrl}/index.html`);
            if (res.ok) return;
        } catch (_) {}
        await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error(`Server did not respond within ${timeoutMs}ms`);
}

const TINY_PNG_BASE64 =
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

async function buildMoodZipBuffer(boardData, extraImages = {}) {
    const zip = new JSZip();
    const folder = zip.folder('board_export');
    const imagesDir = folder.folder('images');
    const data = JSON.parse(JSON.stringify(boardData));

    if (extraImages && Object.keys(extraImages).length > 0) {
        const cacheMap = {};
        for (const [id, b64] of Object.entries(extraImages)) {
            imagesDir.file(`${id}.webp`, Buffer.from(b64, 'base64'));
            cacheMap[id] = `images/${id}.webp`;
        }
        data.globalImageCache = cacheMap;
    }

    folder.file('data.json', JSON.stringify(data));
    return zip.generateAsync({ type: 'nodebuffer' });
}

async function readDataJsonFromMoodZip(buf) {
    const zip = await JSZip.loadAsync(buf);
    const dataKey = Object.keys(zip.files).find((k) => k === 'data.json' || k.endsWith('/data.json'));
    assert.ok(dataKey, 'Expected data.json inside .mood ZIP archive');
    const json = JSON.parse(await zip.files[dataKey].async('string'));
    return { zip, json };
}

async function seedMock(baseUrl, payload) {
    const res = await fetch(`${baseUrl}/__test__/share-mock`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
    });
    assert.equal(res.status, 200, 'seedMock failed');
}

async function getShareMockState(baseUrl) {
    const res = await fetch(`${baseUrl}/__test__/share-mock-state`);
    assert.equal(res.status, 200, 'getShareMockState failed');
    return res.json();
}

async function runApiTests(baseUrl, dbPath) {
    console.log('1) Running Share API + SQLite + WebCrypto + genMeta Stripping + Dual-Bucket PIN Rate-Limit tests...');

    const sampleMoodBuf = await buildMoodZipBuffer({
        items: [
            {
                id: 'img_item_1',
                type: 'image',
                imageId: 'img_1',
                x: 0,
                y: 0,
                width: 200,
                height: 150,
                rotation: 0,
                genMeta: { prompt: 'secret prompt', model: 'flux' },
            },
        ],
        cameraOffset: { x: 400, y: 300 },
        cameraZoom: 1,
    }, { img_1: TINY_PNG_BASE64 });

    await seedMock(baseUrl, {
        reset: true,
        tokens: {
            tok_owner: { sub: 'owner-1', email: 'owner@example.com', name: 'Owner' },
            tok_other: { sub: 'other-2', email: 'other@example.com', name: 'Other' },
        },
        files: {
            file_ok_01: {
                ownerSub: 'owner-1',
                name: 'Brand Mood.mood',
                canShare: true,
                publicReadable: true,
                bytesBase64: sampleMoodBuf.toString('base64'),
            },
            file_no_share: {
                ownerSub: 'owner-1',
                name: 'NoShare.mood',
                canShare: false,
                publicReadable: false,
                bytesBase64: sampleMoodBuf.toString('base64'),
            },
            file_rate: {
                ownerSub: 'owner-1',
                name: 'RateLimit.mood',
                canShare: true,
                publicReadable: true,
                bytesBase64: sampleMoodBuf.toString('base64'),
            },
            file_rate_global: {
                ownerSub: 'owner-1',
                name: 'RateLimitGlobal.mood',
                canShare: true,
                publicReadable: true,
                bytesBase64: sampleMoodBuf.toString('base64'),
            },
        },
    });

    // Unauthenticated POST rejected
    const unauthPost = await fetch(`${baseUrl}/api/share`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ driveFileId: 'file_ok_01', boardTitle: 'Unauth' }),
    });
    assert.equal(unauthPost.status, 401);

    // File with capabilities.canShare=false rejected
    const forbiddenDrivePost = await fetch(`${baseUrl}/api/share`, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            Authorization: 'Bearer tok_owner',
        },
        body: JSON.stringify({ driveFileId: 'file_no_share', boardTitle: 'Blocked' }),
    });
    assert.equal(forbiddenDrivePost.status, 403);

    // Owner creates share
    const createRes = await fetch(`${baseUrl}/api/share`, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            Authorization: 'Bearer tok_owner',
        },
        body: JSON.stringify({
            driveFileId: 'file_ok_01',
            boardTitle: 'Brand Mood',
            boardType: 'moodinfinite',
            accessMode: 'view',
            allowApproval: true,
        }),
    });
    assert.equal(createRes.status, 201);
    const createdJson = await createRes.json();
    const shareId = createdJson.share?.id;
    assert.ok(shareId && shareId.length >= 8);
    assert.equal(createdJson.share.driveFileId, 'file_ok_01');
    assert.equal(createdJson.share.accessMode, 'view');

    // Public GET must NOT leak driveFileId, ownerEmail, or reviews
    const publicGet = await fetch(`${baseUrl}/api/share/${shareId}`);
    assert.equal(publicGet.status, 200);
    const publicJson = await publicGet.json();
    assert.equal(publicJson.isOwner, false);
    assert.equal('driveFileId' in publicJson.share, false);
    assert.equal('ownerEmail' in publicJson.share, false);
    assert.equal('reviews' in publicJson, false);

    // Non-owner cannot list, patch, read reviews, or delete
    const otherList = await fetch(`${baseUrl}/api/share`, {
        headers: { Authorization: 'Bearer tok_other' },
    });
    assert.equal(otherList.status, 200);
    assert.equal((await otherList.json()).shares.length, 0);

    const otherPatch = await fetch(`${baseUrl}/api/share/${shareId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer tok_other' },
        body: JSON.stringify({ accessMode: 'copy' }),
    });
    assert.equal(otherPatch.status, 403);

    const otherReviews = await fetch(`${baseUrl}/api/share/${shareId}/reviews`, {
        headers: { Authorization: 'Bearer tok_other' },
    });
    assert.equal(otherReviews.status, 403);

    const otherDelete = await fetch(`${baseUrl}/api/share/${shareId}`, {
        method: 'DELETE',
        headers: { Authorization: 'Bearer tok_other' },
    });
    assert.equal(otherDelete.status, 403);

    // M-03: File proxy strips genMeta server-side BEFORE caching (verified on BOTH MISS & HIT!)
    const fileRes = await fetch(`${baseUrl}/api/share/${shareId}/file`);
    assert.equal(fileRes.status, 200);
    assert.equal(fileRes.headers.get('X-Mood-Share-Mode'), 'view');
    assert.equal(fileRes.headers.get('X-Mood-Cache'), 'MISS');
    assert.equal(fileRes.headers.get('X-Mood-Cache-Version'), '1');
    assert.equal(fileRes.headers.get('X-Mood-GenMeta-Stripped'), '1');
    assert.equal(fileRes.headers.get('Cache-Control'), 'no-store');
    const fetchedBuf = Buffer.from(await fileRes.arrayBuffer());
    const missUnzipped = await readDataJsonFromMoodZip(fetchedBuf);
    assert.equal(missUnzipped.json.items.length, 1);
    assert.equal(missUnzipped.json.items[0].id, 'img_item_1');
    assert.equal(missUnzipped.json.items[0].genMeta, undefined, 'M-03: genMeta must be stripped server-side on MISS');
    assert.equal('genMeta' in missUnzipped.json.items[0], false);
    assert.ok(missUnzipped.zip.file('board_export/images/img_1.webp'), 'Non-sensitive media must remain intact');

    const mockCountsAfterMiss = (await getShareMockState(baseUrl)).driveMediaFetchCounts;
    assert.equal(mockCountsAfterMiss.file_ok_01, 1, 'First /file fetch should hit Drive once');

    // Second fetch serves from edge cache (0 extra Drive fetches) and ALSO has genMeta stripped
    const cachedFileRes = await fetch(`${baseUrl}/api/share/${shareId}/file`);
    assert.equal(cachedFileRes.status, 200);
    assert.equal(cachedFileRes.headers.get('X-Mood-Cache'), 'HIT');
    assert.equal(cachedFileRes.headers.get('X-Mood-Cache-Version'), '1');
    assert.equal(cachedFileRes.headers.get('X-Mood-GenMeta-Stripped'), '1');
    assert.equal(cachedFileRes.headers.get('Cache-Control'), 'no-store');
    const cachedBuf = Buffer.from(await cachedFileRes.arrayBuffer());
    const hitUnzipped = await readDataJsonFromMoodZip(cachedBuf);
    assert.equal(hitUnzipped.json.items[0].genMeta, undefined, 'M-03: genMeta must be stripped server-side on HIT');
    assert.equal(Buffer.compare(cachedBuf, fetchedBuf), 0, 'Cached sanitized bytes must match MISS response');

    const mockCountsAfterHit = (await getShareMockState(baseUrl)).driveMediaFetchCounts;
    assert.equal(mockCountsAfterHit.file_ok_01, 1, 'Cached /file fetch must NOT hit Drive');

    // Owner resets cache -> increments cacheVersion
    const resetCacheRes = await fetch(`${baseUrl}/api/share/${shareId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer tok_owner' },
        body: JSON.stringify({ action: 'reset_cache' }),
    });
    assert.equal(resetCacheRes.status, 200);
    const resetCacheJson = await resetCacheRes.json();
    assert.equal(resetCacheJson.cacheReset, true);
    assert.equal(resetCacheJson.share.cacheVersion, 2);

    // Drive missing -> 410 DRIVE_UNAVAILABLE (and 410 errors are NOT cached)
    await seedMock(baseUrl, {
        files: {
            file_ok_01: {
                ownerSub: 'owner-1',
                name: 'Brand Mood.mood',
                canShare: true,
                publicReadable: true,
                driveStatus: 404,
                bytesBase64: sampleMoodBuf.toString('base64'),
            },
        },
    });
    const missingDriveFile = await fetch(`${baseUrl}/api/share/${shareId}/file`);
    assert.equal(missingDriveFile.status, 410);

    const updatedMoodBuf = await buildMoodZipBuffer({
        items: [
            { id: 'updated_item_1', type: 'note', title: 'Updated board', content: 'Fresh v2', x: 0, y: 0, width: 200, height: 120 },
        ],
        cameraOffset: { x: 400, y: 300 },
        cameraZoom: 1,
    });
    await seedMock(baseUrl, {
        files: {
            file_ok_01: {
                ownerSub: 'owner-1',
                name: 'Brand Mood.mood',
                canShare: true,
                publicReadable: true,
                driveStatus: 200,
                bytesBase64: updatedMoodBuf.toString('base64'),
            },
        },
    });

    // Next fetch sees MISS at v2 and returns updated clean Drive bytes via zero-copy fast path
    const freshAfterResetRes = await fetch(`${baseUrl}/api/share/${shareId}/file`);
    assert.equal(freshAfterResetRes.status, 200);
    assert.equal(freshAfterResetRes.headers.get('X-Mood-Cache'), 'MISS');
    assert.equal(freshAfterResetRes.headers.get('X-Mood-Cache-Version'), '2');
    assert.equal(Buffer.compare(Buffer.from(await freshAfterResetRes.arrayBuffer()), updatedMoodBuf), 0);

    // Live switch to 'copy' keeps slug unchanged
    const patchCopy = await fetch(`${baseUrl}/api/share/${shareId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer tok_owner' },
        body: JSON.stringify({ accessMode: 'copy' }),
    });
    assert.equal(patchCopy.status, 200);
    const patchCopyJson = await patchCopy.json();
    assert.equal(patchCopyJson.share.id, shareId);
    assert.equal(patchCopyJson.share.accessMode, 'copy');

    const copyFileHeader = await fetch(`${baseUrl}/api/share/${shareId}/file`);
    assert.equal(copyFileHeader.headers.get('X-Mood-Share-Mode'), 'copy');

    // PIN protection + token verification + re-key invalidation (cache must NEVER bypass auth)
    const setPinRes = await fetch(`${baseUrl}/api/share/${shareId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer tok_owner' },
        body: JSON.stringify({ passcode: '1234' }),
    });
    assert.equal(setPinRes.status, 200);
    assert.equal((await setPinRes.json()).share.hasPasscode, true);

    assert.equal((await fetch(`${baseUrl}/api/share/${shareId}/file`)).status, 401);
    const blockedReview = await fetch(`${baseUrl}/api/share/${shareId}/reviews`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reviewerName: 'Anon', decision: 'approved', comment: 'ok' }),
    });
    assert.equal(blockedReview.status, 401);

    const wrongUnlock = await fetch(`${baseUrl}/api/share/${shareId}/unlock`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ passcode: '9999' }),
    });
    assert.equal(wrongUnlock.status, 401);

    const unlockRes = await fetch(`${baseUrl}/api/share/${shareId}/unlock`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ passcode: '1234' }),
    });
    assert.equal(unlockRes.status, 200);
    const { unlockToken } = await unlockRes.json();
    assert.ok(unlockToken);

    const unlockedFile = await fetch(`${baseUrl}/api/share/${shareId}/file`, {
        headers: { 'X-Share-Token': unlockToken },
    });
    assert.equal(unlockedFile.status, 200);

    // Request WITHOUT X-Share-Token must still get 401 even when file cache is warm
    assert.equal((await fetch(`${baseUrl}/api/share/${shareId}/file`)).status, 401);

    // Changing PIN invalidates previous unlock token
    await fetch(`${baseUrl}/api/share/${shareId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer tok_owner' },
        body: JSON.stringify({ passcode: '5678' }),
    });
    const staleTokenFile = await fetch(`${baseUrl}/api/share/${shareId}/file`, {
        headers: { 'X-Share-Token': unlockToken },
    });
    assert.equal(staleTokenFile.status, 401);

    // Remove PIN -> accessible without token
    await fetch(`${baseUrl}/api/share/${shareId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer tok_owner' },
        body: JSON.stringify({ passcode: null }),
    });
    assert.equal((await fetch(`${baseUrl}/api/share/${shareId}/file`)).status, 200);

    // M-27: Rate limiting check — XFF spoof ignored + per-IP 10/15m cap + auto-cleanup of expired buckets
    const rateCreate = await fetch(`${baseUrl}/api/share`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer tok_owner' },
        body: JSON.stringify({
            driveFileId: 'file_rate',
            boardTitle: 'Rate Limit Board',
            passcode: 'secret1',
        }),
    });
    const rateShareId = (await rateCreate.json()).share.id;
    const shareDb = new DatabaseSync(dbPath);
    // Prune window is now 60m so global 60m buckets aren't prematurely evicted; seed >65m expired rows
    const expiredTs = Date.now() - 65 * 60 * 1000;
    const seedRateStmt = shareDb.prepare('INSERT OR REPLACE INTO share_rate_limits (bucket_key, count, window_start) VALUES (?, ?, ?)');
    seedRateStmt.run('unlock:expired_a:deadbeef', 3, expiredTs);
    seedRateStmt.run('unlock:expired_b:deadbeef', 2, expiredTs);
    seedRateStmt.run('reviews:expired_c:deadbeef', 4, expiredTs);

    // Rotate spoofed X-Forwarded-For on every attempt -> server MUST ignore XFF and hit per-IP cap at 11th!
    for (let i = 0; i < 10; i++) {
        const failAttempt = await fetch(`${baseUrl}/api/share/${rateShareId}/unlock`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'X-Forwarded-For': `10.99.0.${i + 1}`,
            },
            body: JSON.stringify({ passcode: 'wrong' }),
        });
        assert.equal(failAttempt.status, 401);
        if (i === 0) {
            const expiredLeft = shareDb.prepare("SELECT COUNT(*) AS cnt FROM share_rate_limits WHERE bucket_key LIKE '%expired_%'").get();
            assert.equal(Number(expiredLeft.cnt), 0, 'Expired >60m share_rate_limits rows must be pruned automatically');
            const activeCount = shareDb.prepare('SELECT COUNT(*) AS cnt FROM share_rate_limits WHERE bucket_key LIKE ?').get(`unlock:${rateShareId}:%`);
            assert.equal(Number(activeCount.cnt), 1, 'Active rate limit bucket must remain intact');
        }
    }
    const rateLimitedAttempt = await fetch(`${baseUrl}/api/share/${rateShareId}/unlock`, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            'X-Forwarded-For': '10.99.99.99',
        },
        body: JSON.stringify({ passcode: 'secret1' }),
    });
    assert.equal(rateLimitedAttempt.status, 429, 'XFF spoof must NOT bypass 10/15m per-IP PIN rate limit');
    assert.equal(rateLimitedAttempt.headers.get('Retry-After'), '900');

    // M-27: Global per-share 50/60m PIN cap across distinct authoritative CF-Connecting-IPs
    const globalRateCreate = await fetch(`${baseUrl}/api/share`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer tok_owner' },
        body: JSON.stringify({
            driveFileId: 'file_rate_global',
            boardTitle: 'Global Rate Limit Board',
            passcode: 'global99',
        }),
    });
    const globalRateShareId = (await globalRateCreate.json()).share.id;
    // Send 50 failures spread across 6 distinct IPs (max 9 per IP -> none hits per-IP cap of 10)
    for (let i = 0; i < 50; i++) {
        const ipOctet = Math.floor(i / 9) + 1;
        const attempt = await fetch(`${baseUrl}/api/share/${globalRateShareId}/unlock`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'CF-Connecting-IP': `198.51.100.${ipOctet}`,
            },
            body: JSON.stringify({ passcode: 'wrong' }),
        });
        assert.equal(attempt.status, 401, `Attempt ${i + 1}/50 from IP ${ipOctet} should return 401`);
    }
    // 51st attempt from a brand-new 7th IP MUST be blocked by global 50/60m cap (429, Retry-After: 3600)
    const globalCapped = await fetch(`${baseUrl}/api/share/${globalRateShareId}/unlock`, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            'CF-Connecting-IP': '198.51.100.200',
        },
        body: JSON.stringify({ passcode: 'global99' }),
    });
    assert.equal(globalCapped.status, 429, 'Global 50/60m PIN cap must block 51st attempt from new IP');
    assert.equal(globalCapped.headers.get('Retry-After'), '3600');
    shareDb.close();

    // Client review validation, privacy, status updates, and new_round + Round 2 review
    const emptyCommentChanges = await fetch(`${baseUrl}/api/share/${shareId}/reviews`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reviewerName: 'Client', decision: 'changes_requested', comment: '' }),
    });
    assert.equal(emptyCommentChanges.status, 400);

    const changesRes = await fetch(`${baseUrl}/api/share/${shareId}/reviews`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
            reviewerName: 'Client Uno',
            reviewerContact: 'uno@studio.test',
            decision: 'changes_requested',
            comment: 'Ajustar contraste del bloque B',
        }),
    });
    assert.equal(changesRes.status, 201);
    const changesJson = await changesRes.json();
    assert.equal(changesJson.approvalStatus, 'changes_requested');
    assert.equal(changesJson.currentRound, 1);
    assert.equal(changesJson.review.reviewerContact, 'uno@studio.test');

    const publicAfterReview = await fetch(`${baseUrl}/api/share/${shareId}`);
    const publicAfterText = await publicAfterReview.text();
    assert.equal(publicAfterText.includes('Ajustar contraste del bloque B'), false);
    assert.equal(publicAfterText.includes('uno@studio.test'), false);
    assert.equal(JSON.parse(publicAfterText).share.approvalStatus, 'changes_requested');

    const ownerReviews = await fetch(`${baseUrl}/api/share/${shareId}/reviews`, {
        headers: { Authorization: 'Bearer tok_owner' },
    });
    assert.equal(ownerReviews.status, 200);
    const ownerReviewsJson = await ownerReviews.json();
    assert.equal(ownerReviewsJson.reviews.length, 1);
    assert.equal(ownerReviewsJson.reviews[0].comment, 'Ajustar contraste del bloque B');
    assert.equal(ownerReviewsJson.reviews[0].reviewerContact, 'uno@studio.test');

    const approveRes = await fetch(`${baseUrl}/api/share/${shareId}/reviews`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
            reviewerName: 'Director',
            decision: 'approved',
            comment: 'Todo perfecto',
        }),
    });
    assert.equal(approveRes.status, 201);
    assert.equal((await approveRes.json()).approvalStatus, 'approved');

    const roundRes = await fetch(`${baseUrl}/api/share/${shareId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer tok_owner' },
        body: JSON.stringify({ action: 'new_round' }),
    });
    assert.equal(roundRes.status, 200);
    const roundJson = await roundRes.json();
    assert.equal(roundJson.share.currentRound, 2);
    assert.equal(roundJson.share.approvalStatus, 'pending');

    // Submit Round 2 review and verify roundNumber === 2
    const round2Review = await fetch(`${baseUrl}/api/share/${shareId}/reviews`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
            reviewerName: 'Director R2',
            decision: 'approved',
            comment: 'Aprobado en ronda 2',
        }),
    });
    assert.equal(round2Review.status, 201);
    const round2ReviewJson = await round2Review.json();
    assert.equal(round2ReviewJson.review.roundNumber, 2);

    // CORS preflight & response headers for configured proxy origin / disallowed origins
    const corsPreflight = await fetch(`${baseUrl}/api/share`, {
        method: 'OPTIONS',
        headers: {
            Origin: 'https://proxy.example.test',
            'Access-Control-Request-Method': 'POST',
            'Access-Control-Request-Headers': 'Authorization, Content-Type, X-Share-Token',
        },
    });
    assert.equal(corsPreflight.status, 204);
    assert.equal(corsPreflight.headers.get('access-control-allow-origin'), 'https://proxy.example.test');
    assert.ok((corsPreflight.headers.get('access-control-allow-methods') || '').includes('POST'));
    assert.ok((corsPreflight.headers.get('access-control-allow-methods') || '').includes('PATCH'));
    assert.ok((corsPreflight.headers.get('access-control-allow-methods') || '').includes('DELETE'));
    assert.ok((corsPreflight.headers.get('access-control-allow-headers') || '').includes('Authorization'));
    assert.ok((corsPreflight.headers.get('access-control-allow-headers') || '').includes('X-Share-Token'));

    const corsMetaRes = await fetch(`${baseUrl}/api/share/${shareId}`, {
        headers: { Origin: 'https://proxy.example.test' },
    });
    assert.equal(corsMetaRes.status, 200);
    assert.equal(corsMetaRes.headers.get('access-control-allow-origin'), 'https://proxy.example.test');
    assert.ok((corsMetaRes.headers.get('vary') || '').toLowerCase().includes('origin'));

    const corsFileRes = await fetch(`${baseUrl}/api/share/${shareId}/file`, {
        headers: { Origin: 'https://proxy.example.test' },
    });
    assert.equal(corsFileRes.status, 200);
    assert.equal(corsFileRes.headers.get('access-control-allow-origin'), 'https://proxy.example.test');
    assert.ok((corsFileRes.headers.get('access-control-expose-headers') || '').includes('X-Mood-Cache'));
    assert.ok((corsFileRes.headers.get('access-control-expose-headers') || '').includes('X-Mood-GenMeta-Stripped'));

    const corsDeniedRes = await fetch(`${baseUrl}/api/share/${shareId}`, {
        headers: { Origin: 'https://evil.example' },
    });
    assert.equal(corsDeniedRes.status, 200);
    assert.equal(corsDeniedRes.headers.get('access-control-allow-origin'), null);

    // Revoking share deletes both per-IP & global rate-limit buckets AND excludes it from GET /api/share (M-17, M-27)
    const delRateRes = await fetch(`${baseUrl}/api/share/${rateShareId}`, {
        method: 'DELETE',
        headers: { Authorization: 'Bearer tok_owner' },
    });
    assert.equal(delRateRes.status, 200);
    const delGlobalRateRes = await fetch(`${baseUrl}/api/share/${globalRateShareId}`, {
        method: 'DELETE',
        headers: { Authorization: 'Bearer tok_owner' },
    });
    assert.equal(delGlobalRateRes.status, 200);

    const checkDelDb = new DatabaseSync(dbPath);
    const remainingRateBuckets = checkDelDb
        .prepare('SELECT COUNT(*) AS cnt FROM share_rate_limits WHERE bucket_key LIKE ? OR bucket_key = ?')
        .get(`%:${rateShareId}:%`, `unlock_global:${rateShareId}`);
    assert.equal(Number(remainingRateBuckets.cnt), 0, 'DELETE /api/share/:id must clean up both per-IP and global rate-limit buckets');
    const remainingGlobalBucket = checkDelDb
        .prepare('SELECT COUNT(*) AS cnt FROM share_rate_limits WHERE bucket_key = ?')
        .get(`unlock_global:${globalRateShareId}`);
    assert.equal(Number(remainingGlobalBucket.cnt), 0);
    checkDelDb.close();

    // M-17: GET /api/share excludes revoked shares by default, ?includeRevoked=1 includes them
    const activeOnlyList = await (await fetch(`${baseUrl}/api/share`, {
        headers: { Authorization: 'Bearer tok_owner' },
    })).json();
    assert.deepEqual(
        activeOnlyList.shares.map((s) => s.id),
        [shareId],
        'GET /api/share must exclude revoked shares by default'
    );
    const withRevokedList = await (await fetch(`${baseUrl}/api/share?includeRevoked=1`, {
        headers: { Authorization: 'Bearer tok_owner' },
    })).json();
    assert.equal(withRevokedList.shares.length, 3);
    assert.ok(withRevokedList.shares.some((s) => s.id === rateShareId && s.active === false));

    // Idempotent local SQLite migrations on already-migrated DB
    const idempotentD1 = await createLocalD1({ dbPath });
    idempotentD1.close();

    // Revoke share
    const delRes = await fetch(`${baseUrl}/api/share/${shareId}`, {
        method: 'DELETE',
        headers: { Authorization: 'Bearer tok_owner' },
    });
    assert.equal(delRes.status, 200);
    assert.equal((await fetch(`${baseUrl}/api/share/${shareId}`)).status, 404);
    assert.equal((await fetch(`${baseUrl}/api/share/${shareId}/file`)).status, 404);

    console.log('   OK: Backend Share API tests passed.');
}

async function runBrowserE2ETests(baseUrl) {
    console.log('2) Running Puppeteer Share UI & Read-Only Viewer E2E tests...');

    const browser = await puppeteer.launch({
        headless: true,
        executablePath: getChromeExecutable(),
        args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage'],
    });

    const pageErrors = [];
    const trackErrors = (page) => {
        page.on('pageerror', (err) => pageErrors.push(err.message || String(err)));
    };

    try {
        // Prepare realistic .mood zips for all 4 board types
        const moodinfiniteBuf = await buildMoodZipBuffer({
            items: [
                {
                    id: 'img_shared_node_1',
                    type: 'image',
                    imageId: 'img_shared_1',
                    x: -140,
                    y: -90,
                    width: 240,
                    height: 160,
                    rotation: 0,
                    genMeta: { prompt: 'secret creator prompt', model: 'ComfyUI', loras: ['style:0.8'] },
                },
                {
                    id: 'mt_1',
                    type: 'moodtone',
                    x: 130,
                    y: -90,
                    width: 340,
                    height: 220,
                    rotation: 0,
                    mode: 'shades',
                    baseColor: '#D4A359',
                    colors: ['#D4A359', '#B88940', '#7A6E60', '#24201B', '#F4F1EA'],
                    lockedColors: [],
                },
                {
                    id: 'lnk_1',
                    type: 'link',
                    x: -140,
                    y: 100,
                    width: 220,
                    height: 60,
                    rotation: 0,
                    title: 'Brief ref',
                    url: 'https://example.com/brief',
                },
            ],
            bookmarks: [
                { id: 'bm_e2e_1', name: 'Hero Framing', centerX: 120, centerY: -40, zoom: 1.8 },
            ],
            cameraOffset: { x: 400, y: 300 },
            cameraZoom: 1,
        }, { img_shared_1: TINY_PNG_BASE64 });

        const storyflowBuf = await buildMoodZipBuffer({
            frames: [
                { id: 'f1', title: 'Plano 1', description: 'Intro visual', image: `data:image/png;base64,${TINY_PNG_BASE64}`, meta: { duration: '3s', camera: 'Wide Shot', audio: '' } },
                { id: 'f2', title: 'Plano 2', description: 'Cierre', image: null, meta: { duration: '2s', camera: 'Close Up', audio: '' } },
            ],
        });

        const moodpromptBuf = await buildMoodZipBuffer({
            prompts: [
                { id: 'p1', title: 'Hero Shot', platform: 'midjourney', mediaType: 'image', text: 'cinematic mineral architecture --v 6', tags: ['hero'], image1: `data:image/png;base64,${TINY_PNG_BASE64}` },
                { id: 'p2', title: 'Detail Shot', platform: 'flux', mediaType: 'image', text: 'matte brass hardware macro', tags: ['detail'] },
            ],
            variables: {},
        });

        const moodganttBuf = await buildMoodZipBuffer({
            viewStartDate: '2026-12-01',
            viewEndDate: '2026-12-20',
            zoomLevel: 'week',
            zoomScale: 1,
            groups: [
                {
                    id: 101,
                    name: 'Preproducción',
                    color: '#D4A359',
                    collapsed: false,
                    tasks: [
                        { id: 201, name: 'Moodboard inicial', startDate: '2026-12-02', endDate: '2026-12-06', progress: 50, status: 'review', assignee: 'Ana', notes: 'Revisar paleta', dependsOn: '' },
                    ],
                },
            ],
        });

        await seedMock(baseUrl, {
            reset: true,
            tokens: {
                tok_owner: { sub: 'owner-e2e', email: 'creator@example.com', name: 'Creator' },
            },
            files: {
                e2e_owner_file: { ownerSub: 'owner-e2e', name: 'Proyecto Cliente.mood', canShare: true, publicReadable: true, bytesBase64: moodinfiniteBuf.toString('base64') },
                e2e_story: { ownerSub: 'owner-e2e', name: 'Story.mood', canShare: true, publicReadable: true, bytesBase64: storyflowBuf.toString('base64') },
                e2e_prompt: { ownerSub: 'owner-e2e', name: 'Prompts.mood', canShare: true, publicReadable: true, bytesBase64: moodpromptBuf.toString('base64') },
                e2e_gantt: { ownerSub: 'owner-e2e', name: 'Crono.mood', canShare: true, publicReadable: true, bytesBase64: moodganttBuf.toString('base64') },
            },
        });

        // Create shares for the 4 board types via API cleanly
        const createViaApi = async (body) => {
            const r = await fetch(`${baseUrl}/api/share`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', Authorization: 'Bearer tok_owner' },
                body: JSON.stringify(body),
            });
            assert.equal(r.status, 201);
            return (await r.json()).share;
        };

        const storyShare = await createViaApi({ driveFileId: 'e2e_story', boardTitle: 'Animatic E2E', boardType: 'storyflow', accessMode: 'view', allowApproval: true });
        const promptShare = await createViaApi({ driveFileId: 'e2e_prompt', boardTitle: 'Prompts E2E', boardType: 'moodprompt', accessMode: 'view', allowApproval: false });
        const ganttShare = await createViaApi({ driveFileId: 'e2e_gantt', boardTitle: 'Timeline E2E', boardType: 'moodgantt', accessMode: 'view', allowApproval: false });

        // ── A. Owner Flow E2E ──
        const ownerCtx = await browser.createBrowserContext();
        const ownerPage = await ownerCtx.newPage();
        trackErrors(ownerPage);
        await ownerPage.setViewport({ width: 1280, height: 800 });
        await ownerPage.goto(baseUrl, { waitUntil: 'domcontentloaded' });
        await ownerPage.waitForFunction(() => window.__moodinfiniteBootReady === true);

        await ownerPage.evaluate(() => {
            window.__drivePermCalls = [];
            window.__ensureSyncedCalls = 0;
            window.__failNextDriveRevoke = false;
            window.CloudSync = {
                init() {},
                updateIndicator() {},
                async getAccessToken() { return 'tok_owner'; },
                async signIn() { return true; },
                async ensureSyncedForShare(proj) {
                    window.__ensureSyncedCalls += 1;
                    if (proj && proj.data) proj.data._cloudFileId = 'e2e_owner_file';
                    return { fileId: 'e2e_owner_file', name: proj?.name || 'Proyecto Cliente', type: proj?.type || 'moodinfinite', accessToken: 'tok_owner' };
                },
                async setFilePublicReadable(fid) {
                    window.__drivePermCalls.push({ op: 'grant', fid });
                    return { id: 'anyoneWithLink' };
                },
                async revokeFilePublicReadable(fid) {
                    window.__drivePermCalls.push({ op: 'revoke', fid });
                    if (window.__failNextDriveRevoke) {
                        window.__failNextDriveRevoke = false;
                        throw new Error('Drive permission timeout');
                    }
                    return true;
                },
            };
            window.CloudSync.isLoggedIn = true;
            document.getElementById('cloud-user-menu')?.classList.remove('is-logged-out');
        });

        await ownerPage.click('#share-board-btn');
        await ownerPage.waitForSelector('#share-config-form');
        await ownerPage.click('#share-config-form input[name="accessMode"][value="copy"]');
        await ownerPage.type('#share-config-pin', '2026');
        await ownerPage.click('#share-save-btn');
        await ownerPage.waitForSelector('#share-link-url');

        const ownerShareUrl = await ownerPage.$eval('#share-link-url', (el) => el.value);
        const ownerSlug = new URL(ownerShareUrl).searchParams.get('share');
        assert.ok(ownerSlug, 'Owner share slug missing');

        await ownerPage.click('#share-copy-link-btn');
        await ownerPage.waitForFunction(() => document.getElementById('share-copy-status')?.textContent?.includes('Copied'));

        const badgeActive = await ownerPage.$eval('#share-board-btn', (el) => el.classList.contains('has-active-share'));
        assert.equal(badgeActive, true, 'Share button badge must activate');

        await ownerPage.click('#share-dialog-close-btn');

        // ── B. Visitor Flow with pre-existing IndexedDB board & colliding image key ──
        const visitorCtx = await browser.createBrowserContext();
        const visitorPage = await visitorCtx.newPage();
        trackErrors(visitorPage);
        await visitorPage.setViewport({ width: 1280, height: 800 });
        await visitorPage.goto(baseUrl, { waitUntil: 'domcontentloaded' });
        await visitorPage.waitForFunction(() => window.__moodinfiniteBootReady === true);

        // Seed private local board + colliding image cache key in IndexedDB
        // Wait for initial boot autosave to complete first so M-05 pagehide flush does not overwrite the seeded DB on navigation
        await visitorPage.evaluate(async () => {
            if (typeof window.saveToBrowser === 'function') {
                await window.saveToBrowser();
            }
            try { localStorage.removeItem('moodinfinite_pending_autosave_v1'); } catch {}
            await window.MoodStorage.seedWorkspaceForTest({
                activeProjectId: 999001,
                projects: [
                    {
                        id: 999001,
                        type: 'moodinfinite',
                        name: 'Visitor Private Board',
                        pinned: false,
                        data: {
                            items: [],
                            cameraOffset: { x: 400, y: 300 },
                            cameraZoom: 1,
                            canvasBackgroundColor: '#121110',
                            accentColor: '#D4A359',
                            gridColor: '#F4F1EA',
                        },
                    },
                ],
                imageCache: {
                    img_shared_1: 'data:image/png;base64,VISITOR_KEEP_ME',
                },
            });
        });

        // Navigate as visitor to PIN-protected copy share (?share=ownerSlug)
        await visitorPage.goto(`${baseUrl}/?share=${encodeURIComponent(ownerSlug)}`, { waitUntil: 'domcontentloaded' });
        await visitorPage.waitForSelector('#share-pin-input');

        // Wrong PIN rejected
        await visitorPage.type('#share-pin-input', '0000');
        await visitorPage.click('#share-pin-submit-btn');
        await visitorPage.waitForFunction(() => {
            const err = document.getElementById('share-pin-error');
            return err && !err.hidden && err.textContent.trim().length > 0;
        });

        // Correct PIN unlocks & loads canvas
        await visitorPage.$eval('#share-pin-input', (el) => { el.value = ''; });
        await visitorPage.type('#share-pin-input', '2026');
        await visitorPage.click('#share-pin-submit-btn');
        await visitorPage.waitForFunction(() => {
            const bar = document.getElementById('share-viewer-bar');
            const gate = document.getElementById('share-viewer-gate');
            return bar && !bar.hidden && gate && gate.hidden && window.projects.length === 1;
        });

        // Verify viewer chrome, isolation, genMeta stripped, read-only guards, PNG label, Print
        const moodCheck = await visitorPage.evaluate(() => {
            const tabsHidden = getComputedStyle(document.getElementById('tabs-bar')).display === 'none';
            const leftHidden = getComputedStyle(document.getElementById('left-bar')).display === 'none';
            const cloneBtnVisible = !document.getElementById('share-viewer-clone-btn').hidden;
            const genSearchHidden = document.getElementById('gen-meta-search').hidden;
            const hasGenMetaInItems = (window.projects[0]?.data?.items || []).some((it) => Boolean(it.genMeta));
            const exportLabel = document.querySelector('#share-viewer-png-btn span')?.textContent?.trim() || '';
            return {
                viewerMode: window.__moodShareViewerMode,
                tabsHidden,
                leftHidden,
                cloneBtnVisible,
                genSearchHidden,
                hasGenMetaInItems,
                exportLabel,
                itemCount: window.projects[0]?.data?.items?.length || 0,
            };
        });
        assert.equal(moodCheck.viewerMode, true);
        assert.equal(moodCheck.tabsHidden, true);
        assert.equal(moodCheck.leftHidden, true);
        assert.equal(moodCheck.cloneBtnVisible, true);
        assert.equal(moodCheck.genSearchHidden, true);
        assert.equal(moodCheck.hasGenMetaInItems, false);
        assert.equal(moodCheck.exportLabel, 'PNG');
        assert.equal(moodCheck.itemCount, 3);

        // Verify context menu & Delete key blocked, Print works cleanly
        await visitorPage.mouse.click(640, 400, { button: 'right' });
        await visitorPage.keyboard.press('Delete');
        const readOnlyBehavior = await visitorPage.evaluate(async () => {
            window.__printCount = 0;
            await new Promise((resolve) => {
                const done = setTimeout(resolve, 2000);
                window.print = () => {
                    window.__printCount++;
                    clearTimeout(done);
                    resolve();
                };
                document.getElementById('share-viewer-print-btn').click();
            });
            const ctxDisplay = getComputedStyle(document.getElementById('context-menu')).display;
            return {
                ctxDisplay,
                itemCountAfterDel: window.items.length,
                printCount: window.__printCount,
                cloneBtnExists: !document.getElementById('share-viewer-clone-btn').hidden,
            };
        });
        assert.equal(readOnlyBehavior.ctxDisplay, 'none');
        assert.equal(readOnlyBehavior.itemCountAfterDel, 3);
        assert.equal(readOnlyBehavior.printCount, 1);

        // Visitor IndexedDB remains untouched before cloning!
        const untouchedSaved = await visitorPage.evaluate(async () => {
            const saved = await window.MoodStorage.getAllProjects();
            return saved.map((p) => p.name);
        });
        assert.deepEqual(untouchedSaved, ['Visitor Private Board']);

        // Fase 3 & 4 Share Viewer: Present, Laser (Z), Bookmark jump (1), and Anchored Comment (x, y)
        const viewerFase34 = await visitorPage.evaluate(() => ({
            presentHidden: document.getElementById('share-viewer-present-btn')?.hidden,
            laserHidden: document.getElementById('share-viewer-laser-btn')?.hidden,
            bookmarksHidden: document.getElementById('share-viewer-bookmarks-btn')?.hidden,
            commentPinHidden: document.getElementById('share-viewer-comment-pin-btn')?.hidden,
        }));
        assert.equal(viewerFase34.presentHidden, false, 'Share Viewer Present button must be visible');
        assert.equal(viewerFase34.laserHidden, false, 'Share Viewer Laser button must be visible');
        assert.equal(viewerFase34.bookmarksHidden, false, 'Share Viewer Bookmarks button must be visible');
        assert.equal(viewerFase34.commentPinHidden, false, 'Share Viewer Comment Pin button must be visible');

        await visitorPage.keyboard.press('z');
        await visitorPage.waitForFunction(() => window.getCurrentTool?.() === 'laser');
        await visitorPage.mouse.move(480, 360);
        await visitorPage.mouse.down();
        await visitorPage.mouse.move(620, 410, { steps: 4 });
        await visitorPage.mouse.up();
        await visitorPage.keyboard.press('z');
        const laserAfter = await visitorPage.evaluate(() => ({
            tool: window.getCurrentTool?.(),
            itemsCount: window.items.length,
        }));
        assert.equal(laserAfter.tool, null);
        assert.equal(laserAfter.itemsCount, 3, 'Drawing with Laser in Share Viewer must NOT mutate board items');

        await visitorPage.keyboard.press('1');
        await visitorPage.waitForFunction(() => Math.abs((window.cameraZoom || 1) - 1.8) < 0.08, { timeout: 5000 });

        await visitorPage.click('#share-viewer-comment-pin-btn');
        await visitorPage.waitForFunction(() => window.getCurrentTool?.() === 'shareComment');
        await visitorPage.mouse.click(640, 390);
        await visitorPage.waitForFunction(() => !document.getElementById('share-comment-composer')?.hidden);
        await visitorPage.type('#share-comment-author-input', 'Visitante Pin');
        await visitorPage.type('#share-comment-body-input', 'Revisar contraste en el héroe');
        await visitorPage.click('#share-comment-submit-btn');
        await visitorPage.waitForFunction(() => document.querySelectorAll('#canvas-comment-pins-layer .share-comment-pin').length === 1);
        await visitorPage.keyboard.press('Escape');

        // Client submits Round 1 changes_requested review via UI (with XSS payload in reviewerContact for M-42!)
        const xssContact = 'cliente@estudio.com <img src=x onerror="window.__contactXss=1">';
        await visitorPage.click('#share-viewer-review-btn');
        await visitorPage.waitForSelector('#share-review-dialog[open]');
        await visitorPage.type('#share-review-name', 'Cliente E2E');
        await visitorPage.type('#share-review-contact', xssContact);
        await visitorPage.click('#share-review-form input[name="decision"][value="changes_requested"]');
        await visitorPage.type('#share-review-comment', 'Cambiar tono dorado a cobre');
        await visitorPage.click('#share-review-submit-btn');
        await visitorPage.waitForFunction(() => {
            const pill = document.getElementById('share-viewer-status-pill');
            return pill && pill.textContent.includes('Changes requested');
        });
        const contactCleared = await visitorPage.$eval('#share-review-contact', (el) => el.value);
        assert.equal(contactCleared, '', 'M-42: #share-review-contact must reset after submission');
        await visitorPage.click('#share-review-close-btn');

        // Verify owner sees private comment + safe textContent reviewerContact, and Start new round syncs Drive (M-17)
        await ownerPage.evaluate(() => document.getElementById('cloud-user-menu')?.classList.add('open'));
        await ownerPage.click('#cloud-menu-shares');
        await ownerPage.waitForSelector('#share-manager-dialog[open] .share-manager-row');
        await ownerPage.click(`#share-manager-dialog .share-manager-row[data-share-id="${ownerSlug}"] button:nth-of-type(2)`);
        await ownerPage.waitForSelector('#share-reviews-section .share-review-comment');

        const ownerR1Check = await ownerPage.evaluate(() => ({
            comment: document.querySelector('#share-reviews-section .share-review-comment')?.textContent || '',
            contactText: document.querySelector('#share-reviews-section .share-review-contact')?.textContent || '',
            contactHasChildHtml: (document.querySelector('#share-reviews-section .share-review-contact')?.children?.length || 0) > 0,
            contactXssTriggered: Boolean(window.__contactXss),
            ensureSyncedBefore: window.__ensureSyncedCalls,
        }));
        assert.equal(ownerR1Check.comment, 'Cambiar tono dorado a cobre');
        assert.equal(ownerR1Check.contactText, xssContact, 'M-42: reviewerContact must render verbatim via textContent');
        assert.equal(ownerR1Check.contactHasChildHtml, false, 'M-42: reviewerContact must NOT parse HTML');
        assert.equal(ownerR1Check.contactXssTriggered, false);

        await ownerPage.click('#share-new-round-btn');
        await ownerPage.waitForFunction(() => {
            const meta = document.querySelector('#share-board-dialog .share-status-pill');
            return meta && meta.textContent.includes('Round 2') && meta.textContent.includes('In review');
        });
        const ensureSyncedAfterNewRound = await ownerPage.evaluate(() => window.__ensureSyncedCalls);
        assert.equal(
            ensureSyncedAfterNewRound,
            ownerR1Check.ensureSyncedBefore + 1,
            'M-17: Start new round must call CloudSync.ensureSyncedForShare(project) before PATCH'
        );
        await ownerPage.click('#share-dialog-close-btn');

        // M-08: Submit a Round 2 review from visitor UI and verify owner UI groups "Round 2" separately from "Round 1"!
        await visitorPage.click('#share-viewer-review-btn');
        await visitorPage.waitForSelector('#share-review-dialog[open]');
        await visitorPage.type('#share-review-name', 'Directora Arte');
        await visitorPage.type('#share-review-contact', '@directora');
        await visitorPage.click('#share-review-form input[name="decision"][value="approved"]');
        await visitorPage.type('#share-review-comment', 'Ronda 2 aprobada sin cambios');
        await visitorPage.click('#share-review-submit-btn');
        await visitorPage.waitForFunction(() => {
            const pill = document.getElementById('share-viewer-status-pill');
            return pill && pill.textContent.includes('Approved') && pill.textContent.includes('Round 2');
        });
        await visitorPage.click('#share-review-close-btn');

        // Re-open owner Share dialog and verify Round 2 and Round 1 are grouped separately
        await ownerPage.click('#share-board-btn');
        await ownerPage.waitForFunction(() => document.querySelectorAll('#share-reviews-section .share-round-group').length === 2);
        const roundGroups = await ownerPage.evaluate(() => (
            Array.from(document.querySelectorAll('#share-reviews-section .share-round-group')).map((g) => ({
                heading: g.querySelector('.share-round-heading')?.textContent?.trim() || '',
                comments: Array.from(g.querySelectorAll('.share-review-comment')).map((c) => c.textContent),
                contacts: Array.from(g.querySelectorAll('.share-review-contact')).map((c) => c.textContent),
            }))
        ));
        assert.equal(roundGroups.length, 2, 'M-08: Owner UI must render separate round groups for Round 2 and Round 1');
        assert.ok(roundGroups[0].heading.includes('Round 2'), `Expected first group heading to include "Round 2", got "${roundGroups[0].heading}"`);
        assert.deepEqual(roundGroups[0].comments, ['Ronda 2 aprobada sin cambios']);
        assert.deepEqual(roundGroups[0].contacts, ['@directora']);
        assert.equal(roundGroups[1].heading, 'Round 1', `Expected second group heading "Round 1", got "${roundGroups[1].heading}"`);
        assert.deepEqual(roundGroups[1].comments, ['Cambiar tono dorado a cobre']);
        await ownerPage.click('#share-dialog-close-btn');

        // Owner loads anchored comment pin from D1, resolves it, and deletes it
        await ownerPage.evaluate(() => window.MoodProductivity?.refreshShareComments?.());
        await ownerPage.waitForFunction(() => document.querySelectorAll('#canvas-comment-pins-layer .share-comment-pin').length === 1);
        await ownerPage.click('#canvas-comment-pins-layer .share-comment-pin');
        await ownerPage.waitForFunction(() => !document.getElementById('share-comment-thread')?.hidden);
        const threadText = await ownerPage.$eval('#share-comment-thread .share-comment-thread-body', (el) => el.textContent);
        assert.equal(threadText, 'Revisar contraste en el héroe');
        await ownerPage.click('#share-comment-thread .share-comment-action-btn:not(.share-comment-action-btn--danger)');
        await ownerPage.waitForFunction(() => document.querySelector('#canvas-comment-pins-layer .share-comment-pin')?.classList.contains('is-resolved'));
        await ownerPage.click('#share-comment-thread .share-comment-action-btn--danger');
        await ownerPage.waitForFunction(() => document.querySelectorAll('#canvas-comment-pins-layer .share-comment-pin').length === 0);

        // Test Visitor clicking "Hacer copia editable" (must merge with visitor workspace & remap colliding img_shared_1!)
        await visitorPage.click('#share-viewer-clone-btn');
        await visitorPage.waitForFunction(() => {
            return window.__moodShareViewerMode === false &&
                !document.body.classList.contains('share-viewer-mode') &&
                !new URL(window.location.href).searchParams.has('share');
        });
        await visitorPage.waitForFunction(async () => {
            const p = await window.MoodStorage.getAllProjects();
            const c = await window.MoodStorage.getAllMediaMap('image');
            return Array.isArray(p) && p.some((x) => x.name && x.name.includes('(Copy)')) && c && Object.keys(c).length >= 2;
        });

        const afterClone = await visitorPage.evaluate(async () => {
            const persistedProjects = await window.MoodStorage.getAllProjects();
            const persistedImages = await window.MoodStorage.getAllMediaMap('image');
            return {
                projectNames: (persistedProjects || []).map((p) => p.name),
                visitorOriginalImgIntact: persistedImages?.img_shared_1 === 'data:image/png;base64,VISITOR_KEEP_ME',
                imageKeyCount: Object.keys(persistedImages || {}).length,
                clonedItemHasNewImageKey: (window.items || []).some((it) => it.type === 'image' && it.imageId && it.imageId !== 'img_shared_1'),
            };
        });
        assert.ok(afterClone.projectNames.includes('Visitor Private Board'));
        assert.ok(afterClone.projectNames.some((n) => n.includes('(Copy)')));
        assert.equal(afterClone.visitorOriginalImgIntact, true, 'Existing visitor media key must not be overwritten');
        assert.equal(afterClone.clonedItemHasNewImageKey, true, 'Colliding imageId must be remapped on clone');
        assert.ok(afterClone.imageKeyCount >= 2);

        // M-08: bootViewer network failure renders retryable error card and Retry button recovers cleanly
        {
            const retryTab = await visitorCtx.newPage();
            trackErrors(retryTab);
            await retryTab.setViewport({ width: 1280, height: 800 });
            let abortFirstShareMeta = true;
            await retryTab.setRequestInterception(true);
            retryTab.on('request', (req) => {
                if (abortFirstShareMeta && req.url().includes(`/api/share/${storyShare.id}`)) {
                    abortFirstShareMeta = false;
                    req.abort('failed');
                    return;
                }
                req.continue();
            });
            await retryTab.goto(`${baseUrl}/?share=${encodeURIComponent(storyShare.id)}`, { waitUntil: 'domcontentloaded' });
            await retryTab.waitForSelector('#share-viewer-retry-btn', { timeout: 10000 });
            const gateTitle = await retryTab.$eval('#share-viewer-gate .share-gate-title', (el) => el.textContent);
            assert.ok(gateTitle.includes('Failed to load board'), `Expected retryable error gate, got "${gateTitle}"`);

            // Click Retry -> recovers and opens Storyflow viewer cleanly!
            await retryTab.click('#share-viewer-retry-btn');
            await retryTab.waitForFunction(() => {
                const bar = document.getElementById('share-viewer-bar');
                const gate = document.getElementById('share-viewer-gate');
                return bar && !bar.hidden && gate && gate.hidden && window.projects.length === 1;
            }, { timeout: 15000 });
            await retryTab.close();
        }

        // Test remaining 3 board types in isolated view-only mode (using fresh viewer tabs)
        const checkViewBoard = async (slug, boardType, assertFn) => {
            const tab = await visitorCtx.newPage();
            trackErrors(tab);
            await tab.setViewport({ width: 1280, height: 800 });
            await tab.goto(`${baseUrl}/?share=${encodeURIComponent(slug)}`, { waitUntil: 'domcontentloaded' });
            try {
                await tab.waitForFunction(() => {
                    const bar = document.getElementById('share-viewer-bar');
                    return bar && !bar.hidden && window.projects.length === 1;
                }, { timeout: 15000 });
            } catch (err) {
                const diag = await tab.evaluate(() => ({
                    barHidden: document.getElementById('share-viewer-bar')?.hidden,
                    gateText: document.getElementById('share-viewer-gate')?.textContent?.trim(),
                    projectsLen: Array.isArray(window.projects) ? window.projects.length : null,
                })).catch(() => ({}));
                throw new Error(`${boardType} viewer wait failed: ${err.message}; diag=${JSON.stringify(diag)}; pageErrors=${JSON.stringify(pageErrors)}`);
            }
            const cloneBtnHidden = await tab.$eval('#share-viewer-clone-btn', (el) => el.hidden);
            assert.equal(cloneBtnHidden, true, `${boardType} view-only share must hide clone button`);
            await assertFn(tab);
            await tab.close();
        };

        await checkViewBoard(storyShare.id, 'storyflow', async (tab) => {
            const state = await tab.evaluate(() => {
                const expBtn = document.getElementById('share-viewer-png-btn');
                return {
                    addHidden: document.getElementById('storyflow-add-frame-btn')?.hidden,
                    titleReadOnly: document.querySelector('#storyflow-scroll-area .story-title-input')?.readOnly,
                    frameCount: document.querySelectorAll('#storyflow-scroll-area .story-card').length,
                    exportLabel: expBtn?.querySelector('span')?.textContent?.trim() || '',
                    exportIcon: expBtn?.querySelector('iconify-icon')?.getAttribute('icon') || '',
                    exportAria: expBtn?.getAttribute('aria-label') || '',
                };
            });
            assert.equal(state.addHidden, true);
            assert.equal(state.titleReadOnly, true);
            assert.equal(state.frameCount, 2);
            // M-42: Storyflow share viewer export button displays "PDF"
            assert.equal(state.exportLabel, 'PDF', 'M-42: Storyflow viewer export button must display "PDF"');
            assert.equal(state.exportIcon, 'lucide:file-text');
            assert.equal(state.exportAria, 'Export PDF');
        });

        await checkViewBoard(promptShare.id, 'moodprompt', async (tab) => {
            const state = await tab.evaluate(() => {
                const viewer = document.getElementById('share-legacy-moodprompt-viewer');
                const panel = document.getElementById('moodprompts-panel');
                const toggleBtn = document.getElementById('moodprompts-toggle-btn');
                const typePill = document.getElementById('share-viewer-type-pill');
                const pngBtn = document.getElementById('share-viewer-png-btn');
                const printBtn = document.getElementById('share-viewer-print-btn');
                const titleInput = viewer?.querySelector('.prompt-title-input');
                const textArea = viewer?.querySelector('.prompt-text-area');
                const firstImg = viewer?.querySelector('.image-upload-slot img');
                const searchInput = viewer?.querySelector('input[type="search"]');
                const countBeforeFilter = viewer?.querySelectorAll('.prompt-card').length || 0;
                if (searchInput) {
                    searchInput.value = 'Detail Shot';
                    searchInput.dispatchEvent(new Event('input', { bubbles: true }));
                }
                const countAfterFilter = viewer?.querySelectorAll('.prompt-card').length || 0;
                return {
                    viewerDisplay: viewer ? getComputedStyle(viewer).display : 'missing',
                    panelHidden: panel ? panel.hidden : null,
                    toggleHidden: toggleBtn ? toggleBtn.hidden : null,
                    typeLabel: typePill ? typePill.textContent.trim() : '',
                    pngHidden: pngBtn ? pngBtn.hidden : null,
                    printHidden: printBtn ? printBtn.hidden : null,
                    titleReadOnly: titleInput ? titleInput.readOnly : null,
                    textReadOnly: textArea ? textArea.readOnly : null,
                    hasImageSrc: Boolean(firstImg && firstImg.getAttribute('src')?.startsWith('data:image/')),
                    countBeforeFilter,
                    countAfterFilter,
                };
            });
            assert.equal(state.viewerDisplay, 'flex', 'Legacy moodprompt share must render in #share-legacy-moodprompt-viewer');
            assert.equal(state.panelHidden, true, 'Global Moodprompts sidepanel must stay hidden in read-only share viewer');
            assert.equal(state.toggleHidden, true, 'Global Moodprompts toggle must stay hidden in read-only share viewer');
            assert.equal(state.typeLabel, 'Moodprompt (Legacy)', 'Share viewer badge must label legacy moodprompt shares');
            assert.equal(state.pngHidden, true, 'Legacy moodprompt viewer hides PNG export button');
            assert.equal(state.printHidden, false, 'Legacy moodprompt viewer keeps Print button visible');
            assert.equal(state.titleReadOnly, true);
            assert.equal(state.textReadOnly, true);
            assert.equal(state.hasImageSrc, true);
            assert.equal(state.countBeforeFilter, 2);
            assert.equal(state.countAfterFilter, 1, 'Legacy viewer search must filter cards');
        });

        await checkViewBoard(ganttShare.id, 'moodgantt', async (tab) => {
            await tab.click('.gantt-task-sidebar-row');
            const state = await tab.evaluate(() => ({
                addGroupHidden: document.getElementById('gantt-add-group-btn')?.hidden,
                detailOpen: document.getElementById('gantt-detail-panel')?.classList.contains('open'),
                nameReadOnly: document.getElementById('gantt-detail-name')?.readOnly,
                deleteHidden: document.getElementById('gantt-detail-delete')?.hidden,
                exportLabel: document.querySelector('#share-viewer-png-btn span')?.textContent?.trim() || '',
            }));
            assert.equal(state.addGroupHidden, true);
            assert.equal(state.detailOpen, true);
            assert.equal(state.nameReadOnly, true);
            assert.equal(state.deleteHidden, true);
            assert.equal(state.exportLabel, 'PNG');
        });

        // Owner resets cache via Share panel button -> next fetch gets MISS at bumped version with fresh bytes
        const visitorUnlockToken = await visitorPage.evaluate(
            (slug) => window.sessionStorage.getItem(`mood_share_token_${slug}`),
            ownerSlug
        );
        assert.ok(visitorUnlockToken, 'Expected visitor unlock token in sessionStorage');

        const e2eUpdatedBuf = await buildMoodZipBuffer({
            items: [
                {
                    id: 'img_shared_node_v3',
                    type: 'note',
                    title: 'Fresh update',
                    content: 'Post cache reset',
                    x: 0,
                    y: 0,
                    width: 240,
                    height: 120,
                },
            ],
            cameraOffset: { x: 400, y: 300 },
            cameraZoom: 1,
        });
        await seedMock(baseUrl, {
            files: {
                e2e_owner_file: {
                    ownerSub: 'owner-e2e',
                    name: 'Proyecto Cliente.mood',
                    canShare: true,
                    publicReadable: true,
                    bytesBase64: e2eUpdatedBuf.toString('base64'),
                },
            },
        });

        await ownerPage.click('#share-board-btn');
        await ownerPage.waitForSelector('#share-reset-cache-btn');
        await ownerPage.click('#share-reset-cache-btn');
        await ownerPage.waitForFunction(() => {
            const status = document.getElementById('share-dialog-status');
            return status && !status.hidden && status.classList.contains('is-success') && status.textContent.includes('Cache reset');
        });

        const afterResetFile = await fetch(`${baseUrl}/api/share/${ownerSlug}/file`, {
            headers: { 'X-Share-Token': visitorUnlockToken },
        });
        assert.equal(afterResetFile.status, 200);
        assert.equal(afterResetFile.headers.get('X-Mood-Cache'), 'MISS');
        assert.equal(afterResetFile.headers.get('X-Mood-Cache-Version'), '3');
        assert.equal(Buffer.compare(Buffer.from(await afterResetFile.arrayBuffer()), e2eUpdatedBuf), 0);

        const afterResetHit = await fetch(`${baseUrl}/api/share/${ownerSlug}/file`, {
            headers: { 'X-Share-Token': visitorUnlockToken },
        });
        assert.equal(afterResetHit.status, 200);
        assert.equal(afterResetHit.headers.get('X-Mood-Cache'), 'HIT');

        // M-08: Owner revokes link while Drive permission revoke fails -> displays role="alert" warning + working Retry button!
        await ownerPage.evaluate(() => { window.__failNextDriveRevoke = true; });
        await ownerPage.waitForSelector('#share-revoke-btn');
        await ownerPage.click('#share-revoke-btn');
        await ownerPage.waitForFunction(() => {
            const status = document.getElementById('share-dialog-status');
            return status && !status.hidden && status.getAttribute('role') === 'alert' && Boolean(status.querySelector('[data-retry-drive-revoke="1"]'));
        });
        const revokeWarning = await ownerPage.evaluate(() => {
            const status = document.getElementById('share-dialog-status');
            return {
                role: status?.getAttribute('role'),
                isError: status?.classList.contains('is-error'),
                text: status?.textContent || '',
                badgeActive: document.getElementById('share-board-btn')?.classList.contains('has-active-share'),
            };
        });
        assert.equal(revokeWarning.role, 'alert', 'M-08: Drive revoke error must render role="alert" warning');
        assert.equal(revokeWarning.isError, true);
        assert.ok(revokeWarning.text.includes('Google Drive'));
        assert.equal(revokeWarning.badgeActive, false);

        // Retry removing Drive permission succeeds and updates banner to role="status"
        await ownerPage.click('#share-dialog-status [data-retry-drive-revoke="1"]');
        await ownerPage.waitForFunction(() => {
            const status = document.getElementById('share-dialog-status');
            return status && status.classList.contains('is-success') && status.getAttribute('role') === 'status';
        });
        await ownerPage.click('#share-dialog-close-btn');

        // M-17: Revoked share is excluded from Shares Manager UI
        await ownerPage.evaluate(() => document.getElementById('cloud-user-menu')?.classList.add('open'));
        await ownerPage.click('#cloud-menu-shares');
        await ownerPage.waitForSelector('#share-manager-dialog[open] .share-manager-row');
        const managerShareIds = await ownerPage.evaluate(() => (
            Array.from(document.querySelectorAll('#share-manager-dialog .share-manager-row')).map((r) => r.dataset.shareId)
        ));
        assert.equal(managerShareIds.includes(ownerSlug), false, 'M-17: Revoked share must NOT appear in Shares Manager');
        assert.equal(managerShareIds.length, 3);
        await ownerPage.click('#share-manager-close-btn');

        const revokedCheck = await visitorCtx.newPage();
        trackErrors(revokedCheck);
        await revokedCheck.goto(`${baseUrl}/?share=${encodeURIComponent(ownerSlug)}`, { waitUntil: 'domcontentloaded' });
        await revokedCheck.waitForFunction(() => document.getElementById('share-viewer-gate')?.textContent?.includes('Link unavailable'));
        await revokedCheck.close();

        const permCalls = await ownerPage.evaluate(() => window.__drivePermCalls);
        assert.ok(permCalls.some((c) => c.op === 'grant' && c.fid === 'e2e_owner_file'), 'Expected Drive public-read grant call');
        assert.ok(permCalls.filter((c) => c.op === 'revoke' && c.fid === 'e2e_owner_file').length >= 2, 'Expected initial failed + retried Drive revoke calls');

        // Path D (M4A): Cloning a legacy moodprompt copy-mode share merges into visitor's global Moodprompts without adding a moodprompt tab or wiping existing store/images
        {
            const legacyCopyBuf = await buildMoodZipBuffer(
                {
                    prompts: [
                        {
                            id: 'leg_cp_1',
                            title: 'Shared Legacy Hero',
                            platform: 'custom_studio_x',
                            mediaType: 'image',
                            text: 'architecture in {{shared_style}}',
                            tags: ['legacy-share'],
                            image1: 'img_shared_1',
                        },
                        {
                            id: 'leg_cp_2',
                            title: 'Shared Legacy Detail',
                            platform: 'midjourney',
                            mediaType: 'image',
                            text: 'copper detail macro',
                            tags: [],
                        },
                    ],
                    variables: { shared_style: 'brutalist limestone' },
                    customProviders: [{ id: 'custom_studio_x', name: 'Studio X Model', category: 'image' }],
                },
                { img_shared_1: TINY_PNG_BASE64 }
            );
            await seedMock(baseUrl, {
                files: {
                    e2e_prompt_copy: {
                        ownerSub: 'owner-e2e',
                        name: 'LegacyCopyPrompts.mood',
                        canShare: true,
                        publicReadable: true,
                        bytesBase64: legacyCopyBuf.toString('base64'),
                    },
                },
            });
            const promptCopyShare = await createViaApi({
                driveFileId: 'e2e_prompt_copy',
                boardTitle: 'Legacy Prompts Copy',
                boardType: 'moodprompt',
                accessMode: 'copy',
                allowApproval: false,
            });

            const mpCloneCtx = await browser.createBrowserContext();
            try {
                const mpClonePage = await mpCloneCtx.newPage();
                trackErrors(mpClonePage);
                await mpClonePage.setViewport({ width: 1280, height: 800 });
                await mpClonePage.goto(baseUrl, { waitUntil: 'domcontentloaded' });
                await mpClonePage.waitForFunction(() => window.__moodinfiniteBootReady === true);

                await mpClonePage.evaluate(async () => {
                    if (typeof window.saveToBrowser === 'function') await window.saveToBrowser();
                    try { localStorage.removeItem('moodinfinite_pending_autosave_v1'); } catch {}
                    await window.MoodStorage.seedWorkspaceForTest({
                        activeProjectId: 999111,
                        projects: [
                            {
                                id: 999111,
                                type: 'moodinfinite',
                                name: 'Visitor Existing Board',
                                pinned: false,
                                data: {
                                    items: [],
                                    cameraOffset: { x: 400, y: 300 },
                                    cameraZoom: 1,
                                    canvasBackgroundColor: '#121110',
                                    accentColor: '#D4A359',
                                    gridColor: '#F4F1EA',
                                },
                            },
                        ],
                        imageCache: {
                            img_shared_1: 'data:image/png;base64,VISITOR_MP_KEEP',
                        },
                        moodprompts: {
                            schemaVersion: 2,
                            updatedAt: 1700000000000,
                            prompts: [
                                {
                                    id: 'visitor-existing-prompt',
                                    title: 'Visitor Existing Prompt',
                                    platform: 'flux',
                                    mediaType: 'image',
                                    text: 'keep my prompt safe',
                                    tags: ['mine'],
                                },
                            ],
                            variables: { my_var: 'keep_me' },
                            customProviders: [],
                            uiState: { desktopOpen: false, panelWidth: 400, filterPlatform: 'all', filterTag: 'all', searchQuery: '', showPreview: false },
                        },
                    });
                });

                await mpClonePage.goto(`${baseUrl}/?share=${encodeURIComponent(promptCopyShare.id)}`, { waitUntil: 'domcontentloaded' });
                await mpClonePage.waitForFunction(() => {
                    const bar = document.getElementById('share-viewer-bar');
                    const viewer = document.getElementById('share-legacy-moodprompt-viewer');
                    const cloneBtn = document.getElementById('share-viewer-clone-btn');
                    return bar && !bar.hidden && viewer && getComputedStyle(viewer).display === 'flex' && cloneBtn && !cloneBtn.hidden;
                }, { timeout: 15000 });

                await mpClonePage.click('#share-viewer-clone-btn');
                await mpClonePage.waitForFunction(() => (
                    window.__moodShareViewerMode === false
                    && !document.body.classList.contains('share-viewer-mode')
                    && !new URL(window.location.href).searchParams.has('share')
                ), { timeout: 15000 });

                const clonedResult = await mpClonePage.evaluate(async () => {
                    const persistedProjects = await window.MoodStorage.getAllProjects();
                    const persistedMp = await window.MoodStorage.getMeta('moodprompts');
                    const persistedImages = await window.MoodStorage.getAllMediaMap('image');
                    const store = window.MoodpromptsManager?.getStore?.();
                    const panel = document.getElementById('moodprompts-panel');
                    return {
                        ramProjectNames: (window.projects || []).map((p) => p.name),
                        hasMoodpromptTabRam: (window.projects || []).some((p) => p && p.type === 'moodprompt'),
                        hasMoodpromptTabIdb: (persistedProjects || []).some((p) => p && p.type === 'moodprompt'),
                        ramTitles: (store?.prompts || []).map((p) => p.title),
                        idbTitles: (persistedMp?.prompts || []).map((p) => p.title),
                        vars: store?.variables || {},
                        customProviderNames: (store?.customProviders || []).map((cp) => cp.name),
                        visitorImgIntact: persistedImages?.img_shared_1 === 'data:image/png;base64,VISITOR_MP_KEEP',
                        panelOpen: Boolean(panel && !panel.hidden),
                    };
                });

                assert.ok(clonedResult.ramProjectNames.includes('Visitor Existing Board'), 'Visitor board must remain intact');
                assert.equal(clonedResult.hasMoodpromptTabRam, false, 'Cloning legacy moodprompt share must NOT add a moodprompt tab in RAM');
                assert.equal(clonedResult.hasMoodpromptTabIdb, false, 'Cloning legacy moodprompt share must NOT persist a moodprompt tab in IDB');
                assert.ok(clonedResult.ramTitles.includes('Visitor Existing Prompt'), 'Visitor existing global prompts must not be wiped');
                assert.ok(clonedResult.ramTitles.includes('Shared Legacy Hero'), 'Cloned legacy prompt 1 must import into global Moodprompts');
                assert.ok(clonedResult.ramTitles.includes('Shared Legacy Detail'), 'Cloned legacy prompt 2 must import into global Moodprompts');
                assert.equal(clonedResult.idbTitles.length, 3, 'All 3 prompts must be persisted to moodinfinite_v2 meta.moodprompts');
                assert.equal(clonedResult.vars.my_var, 'keep_me');
                assert.equal(clonedResult.vars.shared_style, 'brutalist limestone');
                assert.ok(clonedResult.customProviderNames.includes('Studio X Model'), 'Custom provider from legacy share must merge cleanly');
                assert.equal(clonedResult.visitorImgIntact, true, 'Visitor colliding image key must stay untouched');
                assert.equal(clonedResult.panelOpen, true, 'Desktop Moodprompts sidepanel must open after cloning legacy moodprompt share');
                await mpClonePage.close();
            } finally {
                await mpCloneCtx.close();
            }
        }

        // Fase 3: Share Viewer Presentation Mode + Laser Overlay
        {
            const presentBuf = await buildMoodZipBuffer({
                items: [
                    { id: 'fr_1', type: 'frame', title: 'Acto 1', order: 0, x: -200, y: -150, width: 400, height: 300, color: '#D4A359' },
                    { id: 'bx_1', type: 'box', x: -120, y: -80, width: 200, height: 120, color: '#D4A359', style: 'fill' },
                ],
                cameraOffset: { x: 400, y: 300 },
                cameraZoom: 1,
            });
            await seedMock(baseUrl, {
                files: {
                    e2e_present_board: {
                        ownerSub: 'owner-e2e',
                        name: 'Present.mood',
                        canShare: true,
                        publicReadable: true,
                        bytesBase64: presentBuf.toString('base64'),
                    },
                },
            });
            const presentShare = await createViaApi({
                driveFileId: 'e2e_present_board',
                boardTitle: 'Deck Presentación',
                boardType: 'moodinfinite',
                accessMode: 'view',
                allowApproval: false,
            });
            const presentPage = await visitorCtx.newPage();
            trackErrors(presentPage);
            await presentPage.setViewport({ width: 1280, height: 720 });
            await presentPage.goto(`${baseUrl}/?share=${encodeURIComponent(presentShare.id)}`, { waitUntil: 'domcontentloaded' });
            await presentPage.waitForFunction(() => !document.getElementById('share-viewer-present-btn')?.hidden);
            await presentPage.click('#share-viewer-present-btn');
            await presentPage.waitForFunction(() => !document.getElementById('presentation-overlay')?.hidden);
            const presTitle = await presentPage.$eval('#presentation-slide-title', (el) => el.textContent.trim());
            assert.equal(presTitle, 'Acto 1');
            await presentPage.click('#presentation-laser-btn');
            const laserPressed = await presentPage.$eval('#presentation-laser-btn', (el) => el.getAttribute('aria-pressed'));
            assert.equal(laserPressed, 'true');
            await presentPage.mouse.move(400, 300);
            await presentPage.mouse.down();
            await presentPage.mouse.move(520, 350, { steps: 3 });
            await presentPage.mouse.up();
            await presentPage.keyboard.press('Escape');
            await presentPage.waitForFunction(() => document.getElementById('presentation-overlay')?.hidden === true);
            await presentPage.close();
        }

        await ownerCtx.close();
        await visitorCtx.close();

        assert.deepEqual(pageErrors, [], `Unexpected page errors: ${pageErrors.join(' | ')}`);
        console.log('   OK: Browser Share UI & Read-Only Viewer E2E tests passed with 0 pageerrors.');
    } finally {
        await browser.close();
    }
}

async function main() {
    const port = await findFreePort();
    const dbPath = path.join(os.tmpdir(), `mood-share-test-${Date.now()}-${process.pid}.sqlite`);
    const baseUrl = `http://127.0.0.1:${port}`;

    const proc = spawn('node', ['server.js'], {
        cwd: ROOT,
        env: {
            ...process.env,
            PORT: String(port),
            HOST: '127.0.0.1',
            MOOD_SHARE_TEST_MODE: '1',
            MOOD_SHARE_DB_PATH: dbPath,
            SHARE_TOKEN_SECRET: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
        },
        stdio: ['ignore', 'pipe', 'pipe'],
    });

    let stderr = '';
    proc.stderr.on('data', (d) => { stderr += d.toString(); });

    try {
        await waitForServer(baseUrl);
        await runApiTests(baseUrl, dbPath);
        await runBrowserE2ETests(baseUrl);
        console.log('\nALL SHARE TESTS PASSED!');
    } finally {
        proc.kill('SIGTERM');
        await new Promise((r) => setTimeout(r, 200));
        for (const ext of ['', '-wal', '-shm']) {
            try {
                fs.rmSync(dbPath + ext, { force: true });
            } catch (_) {}
        }
        if (stderr.trim()) {
            console.error('[server stderr]', stderr.trim());
        }
    }
}

main().catch((err) => {
    console.error('SHARE TEST FAILED:', err);
    process.exit(1);
});
