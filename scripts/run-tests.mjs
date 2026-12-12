#!/usr/bin/env node
/**
 * Unified 8-suite test runner for Moodinfinite.
 * Usage:
 *   node scripts/run-tests.mjs                 # Run all 8 suites sequentially
 *   node scripts/run-tests.mjs comfy auth pwa  # Run selected suites by name
 */
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

export const SUITES = [
    { name: 'comfy', args: ['--test', 'tests/comfy.test.mjs'] },
    { name: 'backend-unit', args: ['--test', 'tests/backend-unit.test.mjs'] },
    { name: 'auth', args: ['tests/auth.test.mjs'] },
    { name: 'share', args: ['tests/share.test.mjs'] },
    { name: 'metrics', args: ['tests/metrics.test.mjs'] },
    { name: 'cloud', args: ['tests/cloud.test.mjs'] },
    { name: 'pwa', args: ['tests/pwa.test.mjs'] },
    { name: 'app', args: ['tests/app.test.mjs'] },
];

function formatDuration(ms) {
    if (ms < 1000) return `${Math.round(ms)}ms`;
    return `${(ms / 1000).toFixed(2)}s`;
}

function runSuite(suite) {
    return new Promise((resolve) => {
        const startedAt = Date.now();
        console.log(`\n======================================================================`);
        console.log(`[SUITE] ${suite.name}  ->  node ${suite.args.join(' ')}`);
        console.log(`======================================================================`);

        const child = spawn(process.execPath, suite.args, {
            cwd: ROOT,
            env: process.env,
            stdio: 'inherit',
        });

        child.on('error', (err) => {
            const durationMs = Date.now() - startedAt;
            console.error(`[SUITE ERROR] ${suite.name}: ${err.message}`);
            resolve({ name: suite.name, ok: false, code: 1, durationMs });
        });

        child.on('exit', (code, signal) => {
            const durationMs = Date.now() - startedAt;
            const exitCode = code === null ? 1 : code;
            const ok = exitCode === 0 && !signal;
            console.log(
                `[SUITE ${ok ? 'PASS' : 'FAIL'}] ${suite.name} (${formatDuration(durationMs)})` +
                (signal ? ` [signal=${signal}]` : ` [exit=${exitCode}]`)
            );
            resolve({ name: suite.name, ok, code: exitCode, signal: signal || null, durationMs });
        });
    });
}

async function main() {
    const requested = process.argv.slice(2).map((s) => s.trim()).filter(Boolean);
    const byName = new Map(SUITES.map((s) => [s.name, s]));

    let selected = SUITES;
    if (requested.length > 0) {
        const unknown = requested.filter((name) => !byName.has(name));
        if (unknown.length > 0) {
            console.error(`Unknown test suite(s): ${unknown.join(', ')}`);
            console.error(`Available suites: ${SUITES.map((s) => s.name).join(', ')}`);
            process.exit(2);
        }
        const seen = new Set();
        selected = [];
        for (const name of requested) {
            if (seen.has(name)) continue;
            seen.add(name);
            selected.push(byName.get(name));
        }
    }

    const totalStart = Date.now();
    const results = [];
    for (const suite of selected) {
        const res = await runSuite(suite);
        results.push(res);
    }
    const totalMs = Date.now() - totalStart;

    const passed = results.filter((r) => r.ok).length;
    const failed = results.length - passed;

    console.log(`\n======================================================================`);
    console.log(`TEST SUMMARY (${passed}/${results.length} suites passed in ${formatDuration(totalMs)})`);
    console.log(`======================================================================`);
    console.log(`${'SUITE'.padEnd(16)} ${'STATUS'.padEnd(10)} ${'DURATION'.padEnd(12)} EXIT`);
    console.log(`${'-'.repeat(16)} ${'-'.repeat(10)} ${'-'.repeat(12)} ----`);
    for (const r of results) {
        const status = r.ok ? 'PASS' : 'FAIL';
        const exitInfo = r.signal ? `sig:${r.signal}` : String(r.code);
        console.log(
            `${r.name.padEnd(16)} ${status.padEnd(10)} ${formatDuration(r.durationMs).padEnd(12)} ${exitInfo}`
        );
    }
    console.log(`======================================================================`);

    if (failed > 0) {
        process.exit(1);
    }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
    main().catch((err) => {
        console.error('[run-tests] Fatal error:', err);
        process.exit(1);
    });
}
