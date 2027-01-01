/**
 * Deterministic static build script for Moodinfinite -> dist/
 *
 * Copies ONLY whitelisted public frontend assets + _headers, bundles self-hosted
 * vendor libraries from node_modules/ into dist/vendor/, generates a minimal
 * offline Lucide icon subset (dist/vendor/lucide-icons.js), and runs strict
 * post-build integrity assertions.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(SCRIPT_DIR, '..');

const WHITELISTED_ROOT_FILES = [
    'index.html',
    'picker.html',
    'analytics.html',
    'privacy.html',
    'terms.html',
    '404.html',
    'google5b7d05c5585301d3.html',
    'manifest.webmanifest',
    'sw.js',
    'cloud.js',
    'fav_icon.png',
    'fav_icon_alternative.png',
    'og-image.jpg',
    '_headers',
];

const WHITELISTED_EXACT_ASSETS = [
    '_branding/_png/moodinfinite__Logotipo_alpha.png',
    '_branding/_png/moodinfinite__Iso_small.png',
    '_screenshots/01-canvas-moodboard.webp',
    '_screenshots/03-moodflow.webp',
];

const VENDOR_COPIES = [
    { src: 'node_modules/jszip/dist/jszip.min.js', dest: 'vendor/jszip.min.js' },
    { src: 'node_modules/jspdf/dist/jspdf.umd.min.js', dest: 'vendor/jspdf.umd.min.js' },
    { src: 'node_modules/iconify-icon/dist/iconify-icon.min.js', dest: 'vendor/iconify-icon.min.js' },
];

const DYNAMIC_FALLBACK_ICONS = [
    'cloud',
    'cloud-off',
    'cloud-sync',
    'cloud-alert',
    'check',
    'x',
    'alert-triangle',
    'folder',
    'search',
    'sparkles',
    'star',
    'info',
    'pipette',
    'file-text',
    'folder-kanban',
    'refresh-cw',
    'shield',
    'shield-alert',
    'lock',
    'unlock',
    'copy',
    'trash-2',
    'external-link',
    'languages',
    'plug',
    'send',
];

const FORBIDDEN_DIST_PATHS = [
    'script.js',
    'style.css',
    'server.js',
    'package.json',
    'package-lock.json',
    'lib',
    'functions',
    'migrations',
    'tests',
    'scripts',
    'node_modules',
    'wrangler.example.jsonc',
    'wrangler.jsonc',
    '.agents',
    '_media',
    'README.md',
    'ROADMAP.md',
    'SHARE_SETUP.md',
    '.env',
    '.env.example',
    '.mood-share-local.sqlite',
];

function collectFilesByExt(dirPath, ext, out = []) {
    if (!fs.existsSync(dirPath)) return out;
    for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
        const full = path.join(dirPath, entry.name);
        if (entry.isDirectory()) {
            collectFilesByExt(full, ext, out);
        } else if (entry.isFile() && entry.name.endsWith(ext)) {
            out.push(full);
        }
    }
    return out;
}

function copyDirFiltered(srcDir, destDir, ext) {
    if (!fs.existsSync(srcDir)) return 0;
    const files = collectFilesByExt(srcDir, ext);
    let copied = 0;
    for (const fullSrc of files) {
        const rel = path.relative(srcDir, fullSrc);
        const fullDest = path.join(destDir, rel);
        fs.mkdirSync(path.dirname(fullDest), { recursive: true });
        fs.copyFileSync(fullSrc, fullDest);
        copied += 1;
    }
    return copied;
}

export function collectLucideIconNames(rootDir = REPO_ROOT) {
    const names = new Set(DYNAMIC_FALLBACK_ICONS);
    const filesToScan = [
        'index.html',
        'analytics.html',
        'privacy.html',
        'terms.html',
        '404.html',
        'cloud.js',
    ]
        .map((f) => path.join(rootDir, f))
        .filter((f) => fs.existsSync(f));

    collectFilesByExt(path.join(rootDir, 'modules'), '.js', filesToScan);

    const iconRe = /lucide:([a-z0-9-]+)/g;
    for (const filePath of filesToScan) {
        const content = fs.readFileSync(filePath, 'utf8');
        let match;
        while ((match = iconRe.exec(content)) !== null) {
            if (match[1]) names.add(match[1]);
        }
    }
    return Array.from(names).sort();
}

export function buildLucideIconsBundle(rootDir = REPO_ROOT) {
    const lucideJsonPath = path.join(rootDir, 'node_modules', '@iconify-json', 'lucide', 'icons.json');
    if (!fs.existsSync(lucideJsonPath)) {
        throw new Error(`Missing @iconify-json/lucide at ${lucideJsonPath}. Run npm install first.`);
    }

    const lucideData = JSON.parse(fs.readFileSync(lucideJsonPath, 'utf8'));
    const allIcons = lucideData.icons || {};
    const allAliases = lucideData.aliases || {};
    const requested = collectLucideIconNames(rootDir);

    const subsetIcons = {};
    const subsetAliases = {};
    const missing = [];

    const resolveIcon = (name, depth = 0) => {
        if (depth > 5) return false;
        if (Object.prototype.hasOwnProperty.call(allIcons, name)) {
            subsetIcons[name] = allIcons[name];
            return true;
        }
        if (Object.prototype.hasOwnProperty.call(allAliases, name)) {
            const aliasDef = allAliases[name];
            if (aliasDef && typeof aliasDef.parent === 'string' && resolveIcon(aliasDef.parent, depth + 1)) {
                subsetAliases[name] = aliasDef;
                return true;
            }
        }
        return false;
    };

    for (const name of requested) {
        if (!resolveIcon(name)) {
            missing.push(name);
        }
    }

    const collection = {
        prefix: 'lucide',
        width: lucideData.width || 24,
        height: lucideData.height || 24,
        icons: subsetIcons,
    };
    if (Object.keys(subsetAliases).length > 0) {
        collection.aliases = subsetAliases;
    }

    const payloadJson = JSON.stringify(collection);
    const code = [
        '/* Auto-generated by scripts/build.mjs (offline Lucide icon subset) */',
        '(function(){',
        `var data=${payloadJson};`,
        "var ctor=(typeof customElements!=='undefined'&&typeof customElements.get==='function')?customElements.get('iconify-icon'):null;",
        "if(ctor&&typeof ctor.addCollection==='function'){ctor.addCollection(data);}",
        "else if(typeof window!=='undefined'&&window.IconifyIcon&&typeof window.IconifyIcon.addCollection==='function'){window.IconifyIcon.addCollection(data);}",
        "else if(typeof window!=='undefined'){window.IconifyPreload=window.IconifyPreload||[];window.IconifyPreload.push(data);}",
        '})();',
        '',
    ].join('');

    return {
        code,
        iconCount: Object.keys(subsetIcons).length,
        aliasCount: Object.keys(subsetAliases).length,
        missing,
    };
}

function parseSwPrecachePaths(swSource) {
    const match = swSource.match(/const\s+PRECACHE_PATHS\s*=\s*\[([\s\S]*?)\];/);
    if (!match) {
        throw new Error('Could not parse PRECACHE_PATHS array from sw.js');
    }
    const paths = [];
    const strRe = /['"]([^'"]+)['"]/g;
    let m;
    while ((m = strRe.exec(match[1])) !== null) {
        paths.push(m[1]);
    }
    if (paths.length === 0) {
        throw new Error('Parsed empty PRECACHE_PATHS from sw.js');
    }
    return paths;
}

function verifyDistIntegrity(rootDir, distDir) {
    const errors = [];

    // 1. Every path in sw.js PRECACHE_PATHS exists in dist/, and every styles/*.css and offline modules/*.js is precached & built
    const swPath = path.join(distDir, 'sw.js');
    if (!fs.existsSync(swPath)) {
        errors.push('dist/sw.js is missing');
    } else {
        const precachePaths = parseSwPrecachePaths(fs.readFileSync(swPath, 'utf8'));
        const precacheSet = new Set(precachePaths.map((rel) => rel.replace(/^\.\//, '')));
        for (const rel of precachePaths) {
            const normalized = rel.replace(/^\.\//, '');
            const target = normalized === '' ? path.join(distDir, 'index.html') : path.join(distDir, normalized);
            if (!fs.existsSync(target)) {
                errors.push(`SW precache path missing in dist/: ${rel}`);
            }
        }
        const cssFiles = collectFilesByExt(path.join(rootDir, 'styles'), '.css');
        if (cssFiles.length === 0) {
            errors.push('No styles/*.css files found in repo root');
        }
        for (const cssFile of cssFiles) {
            const rel = 'styles/' + path.relative(path.join(rootDir, 'styles'), cssFile).replace(/\\/g, '/');
            if (!fs.existsSync(path.join(distDir, rel))) {
                errors.push(`Stylesheet missing in dist/: ${rel}`);
            }
            if (!precacheSet.has(rel)) {
                errors.push(`Stylesheet missing from sw.js PRECACHE_PATHS: ./${rel}`);
            }
        }
        const moduleFiles = collectFilesByExt(path.join(rootDir, 'modules'), '.js');
        if (moduleFiles.length === 0) {
            errors.push('No modules/*.js files found in repo root');
        }
        for (const modFile of moduleFiles) {
            const rel = 'modules/' + path.relative(path.join(rootDir, 'modules'), modFile).replace(/\\/g, '/');
            if (!fs.existsSync(path.join(distDir, rel))) {
                errors.push(`Module missing in dist/: ${rel}`);
            }
            if (rel !== 'modules/analytics-dashboard.js' && !precacheSet.has(rel)) {
                errors.push(`Offline module missing from sw.js PRECACHE_PATHS: ./${rel}`);
            }
        }
    }

    // 2. Every icon & screenshot in manifest.webmanifest exists in dist/
    const manifestPath = path.join(distDir, 'manifest.webmanifest');
    if (!fs.existsSync(manifestPath)) {
        errors.push('dist/manifest.webmanifest is missing');
    } else {
        const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
        const assetRefs = [];
        for (const icon of manifest.icons || []) {
            if (icon?.src) assetRefs.push(icon.src);
        }
        for (const shot of manifest.screenshots || []) {
            if (shot?.src) assetRefs.push(shot.src);
        }
        for (const shortcut of manifest.shortcuts || []) {
            for (const icon of shortcut?.icons || []) {
                if (icon?.src) assetRefs.push(icon.src);
            }
        }
        for (const src of assetRefs) {
            const clean = String(src).replace(/^\.\//, '');
            if (!fs.existsSync(path.join(distDir, clean))) {
                errors.push(`Manifest asset missing in dist/: ${src}`);
            }
        }
    }

    // 3. dist/_headers exists and contains Content-Security-Policy & Cross-Origin-Opener-Policy
    const headersPath = path.join(distDir, '_headers');
    if (!fs.existsSync(headersPath)) {
        errors.push('dist/_headers is missing');
    } else {
        const headersText = fs.readFileSync(headersPath, 'utf8');
        if (!headersText.includes('Content-Security-Policy:')) {
            errors.push('dist/_headers missing Content-Security-Policy');
        }
        if (!headersText.includes('Cross-Origin-Opener-Policy:')) {
            errors.push('dist/_headers missing Cross-Origin-Opener-Policy');
        }
    }

    // 4. None of the forbidden paths exist in dist/
    for (const forbidden of FORBIDDEN_DIST_PATHS) {
        if (fs.existsSync(path.join(distDir, forbidden))) {
            errors.push(`Forbidden path leaked into dist/: ${forbidden}`);
        }
    }

    if (errors.length > 0) {
        throw new Error(`Post-build integrity verification failed:\n - ${errors.join('\n - ')}`);
    }
}

function computeAssetBuildHash(distDir) {
    const hash = crypto.createHash('sha256');
    const relPaths = [];
    for (const file of ['index.html', 'picker.html', 'cloud.js']) {
        if (fs.existsSync(path.join(distDir, file))) relPaths.push(file);
    }
    for (const cssFile of collectFilesByExt(path.join(distDir, 'styles'), '.css')) {
        relPaths.push('styles/' + path.relative(path.join(distDir, 'styles'), cssFile).replace(/\\/g, '/'));
    }
    for (const modFile of collectFilesByExt(path.join(distDir, 'modules'), '.js')) {
        relPaths.push('modules/' + path.relative(path.join(distDir, 'modules'), modFile).replace(/\\/g, '/'));
    }
    relPaths.sort();
    for (const rel of relPaths) {
        hash.update(rel);
        hash.update('\0');
        hash.update(fs.readFileSync(path.join(distDir, rel)));
        hash.update('\0');
    }
    return hash.digest('hex').slice(0, 8);
}

function stampDistAssetVersions(distDir, buildHash) {
    const linkRe = /(<link\b[^>]*\bhref=["'])(\.\/)?(styles\/[a-zA-Z0-9_-]+\.css)(?:\?[^"']*)?(["'])/g;
    const scriptRe = /(<script\b[^>]*\bsrc=["'])(\.\/)?(modules\/[a-zA-Z0-9_-]+\.js|cloud\.js)(?:\?[^"']*)?(["'])/g;
    for (const htmlFile of ['index.html', 'picker.html']) {
        const htmlPath = path.join(distDir, htmlFile);
        if (!fs.existsSync(htmlPath)) continue;
        const orig = fs.readFileSync(htmlPath, 'utf8');
        const updated = orig
            .replace(linkRe, `$1$2$3?v=${buildHash}$4`)
            .replace(scriptRe, `$1$2$3?v=${buildHash}$4`);
        if (updated !== orig) {
            fs.writeFileSync(htmlPath, updated, 'utf8');
        }
    }

    const fromRe = /(\bfrom\s*)(['"])(\.\/[a-zA-Z0-9_-]+\.js)(?:\?[^'"]*)?\2/g;
    const dynImportRe = /(\bimport\s*\(\s*)(['"])(\.\/[a-zA-Z0-9_-]+\.js)(?:\?[^'"]*)?\2/g;
    for (const modFile of collectFilesByExt(path.join(distDir, 'modules'), '.js')) {
        const orig = fs.readFileSync(modFile, 'utf8');
        const updated = orig
            .replace(fromRe, `$1$2$3?v=${buildHash}$2`)
            .replace(dynImportRe, `$1$2$3?v=${buildHash}$2`);
        if (updated !== orig) {
            fs.writeFileSync(modFile, updated, 'utf8');
        }
    }
}

export function buildDist(rootDir = REPO_ROOT) {
    const distDir = path.join(rootDir, 'dist');
    fs.rmSync(distDir, { recursive: true, force: true });
    fs.mkdirSync(distDir, { recursive: true });

    // 1. Copy whitelisted root files
    for (const file of WHITELISTED_ROOT_FILES) {
        const src = path.join(rootDir, file);
        if (!fs.existsSync(src)) {
            throw new Error(`Required root asset missing: ${file}`);
        }
        fs.copyFileSync(src, path.join(distDir, file));
    }

    // 2. Copy whitelisted directories
    const copiedModules = copyDirFiltered(path.join(rootDir, 'modules'), path.join(distDir, 'modules'), '.js');
    if (copiedModules === 0) {
        throw new Error('Required modules/ directory missing or empty');
    }
    const stylesDir = path.join(rootDir, 'styles');
    if (!fs.existsSync(stylesDir)) {
        throw new Error('Required styles/ directory missing');
    }
    const copiedStyles = copyDirFiltered(stylesDir, path.join(distDir, 'styles'), '.css');
    if (copiedStyles === 0) {
        throw new Error('Required styles/ directory has no .css files');
    }
    copyDirFiltered(path.join(rootDir, 'workflows'), path.join(distDir, 'workflows'), '.json');
    copyDirFiltered(path.join(rootDir, 'icons'), path.join(distDir, 'icons'), '.png');
    copyDirFiltered(path.join(rootDir, 'data'), path.join(distDir, 'data'), '.bin');
    copyDirFiltered(path.join(rootDir, 'data'), path.join(distDir, 'data'), '.txt');

    for (const rel of WHITELISTED_EXACT_ASSETS) {
        const src = path.join(rootDir, rel);
        if (!fs.existsSync(src)) {
            throw new Error(`Required whitelisted asset missing: ${rel}`);
        }
        const dest = path.join(distDir, rel);
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.copyFileSync(src, dest);
    }

    // 3. Generate dist/vendor/
    const vendorDir = path.join(distDir, 'vendor');
    fs.mkdirSync(vendorDir, { recursive: true });
    for (const item of VENDOR_COPIES) {
        const src = path.join(rootDir, item.src);
        if (!fs.existsSync(src)) {
            throw new Error(`Missing vendor artifact: ${item.src}. Run npm install first.`);
        }
        fs.copyFileSync(src, path.join(distDir, item.dest));
    }

    const lucideBundle = buildLucideIconsBundle(rootDir);
    fs.writeFileSync(path.join(vendorDir, 'lucide-icons.js'), lucideBundle.code, 'utf8');

    // 4. Stamp deterministic build hash on HTML asset links and ES module imports
    const buildHash = computeAssetBuildHash(distDir);
    stampDistAssetVersions(distDir, buildHash);

    // 5. Post-build integrity checks
    verifyDistIntegrity(rootDir, distDir);

    return {
        distDir,
        buildHash,
        lucideIconCount: lucideBundle.iconCount,
        lucideAliasCount: lucideBundle.aliasCount,
        missingLucideIcons: lucideBundle.missing,
    };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
    try {
        const result = buildDist(REPO_ROOT);
        console.log(
            `[build] Built dist/ cleanly (hash=${result.buildHash}, ${result.lucideIconCount} Lucide icons + ${result.lucideAliasCount} aliases bundled).`
        );
        if (result.missingLucideIcons.length > 0) {
            console.warn(`[build] Note: unmapped Lucide icon names skipped: ${result.missingLucideIcons.join(', ')}`);
        }
    } catch (err) {
        console.error(`[build] FAILED: ${err instanceof Error ? err.message : String(err)}`);
        process.exit(1);
    }
}
