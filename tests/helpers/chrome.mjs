import fs from 'node:fs';
import puppeteer from 'puppeteer';

export const CHROME_CANDIDATES = [
    '/usr/bin/google-chrome-stable',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
];

function isExecutableFile(filePath) {
    try {
        if (fs.existsSync(filePath)) {
            if (!fs.statSync(filePath).isFile()) return false;
            fs.accessSync(filePath, fs.constants.X_OK);
            return true;
        }
    } catch {
        // Non-executable or inaccessible candidate
    }
    return false;
}

/**
 * Resolves the first executable Chrome/Chromium binary.
 * Precedence:
 *  1. Env overrides (CHROME_PATH, PUPPETEER_EXECUTABLE_PATH, CHROME_BIN)
 *  2. Standard system Chrome/Chromium locations
 *  3. Puppeteer's bundled executablePath() fallback
 */
export function getChromeExecutable() {
    const envCandidates = [
        process.env.CHROME_PATH,
        process.env.PUPPETEER_EXECUTABLE_PATH,
        process.env.CHROME_BIN,
    ];

    let puppeteerPath = '';
    try {
        if (typeof puppeteer.executablePath === 'function') {
            puppeteerPath = puppeteer.executablePath() || '';
        }
    } catch {
        puppeteerPath = '';
    }

    const candidates = [...envCandidates, ...CHROME_CANDIDATES, puppeteerPath]
        .filter((entry) => typeof entry === 'string' && entry.trim().length > 0)
        .map((entry) => entry.trim());

    const seen = new Set();
    for (const candidate of candidates) {
        if (seen.has(candidate)) continue;
        seen.add(candidate);
        if (isExecutableFile(candidate)) {
            return candidate;
        }
    }

    throw new Error(
        `No Chrome/Chromium executable found. Checked: ${[...seen].join(', ')}. ` +
        'Set CHROME_PATH or PUPPETEER_EXECUTABLE_PATH to a valid browser binary.'
    );
}
