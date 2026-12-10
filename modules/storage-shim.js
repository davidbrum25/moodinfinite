/**
 * Self-hosted, zero-dependency IndexedDB storage shim compatible with localForage.
 * Uses the exact `'localforage'` database and `'keyvaluepairs'` object store so
 * existing user data saved by localForage 1.10.0 loads transparently without migration.
 * Never throws synchronously on boot and falls back cleanly to an in-memory Map
 * when IndexedDB is unavailable or blocked.
 */
(function initMoodStorageShim(globalScope) {
    'use strict';

    const DEFAULT_DB_NAME = 'localforage';
    const DEFAULT_STORE_NAME = 'keyvaluepairs';

    const state = {
        dbName: DEFAULT_DB_NAME,
        storeName: DEFAULT_STORE_NAME,
        db: null,
        dbPromise: null,
        useMemory: false,
        memory: new Map(),
    };

    function bindDbLifecycle(db) {
        const clearCached = () => {
            if (state.db === db) {
                state.db = null;
                state.dbPromise = null;
            } else if (!state.db) {
                state.dbPromise = null;
            }
        };
        db.onversionchange = () => {
            clearCached();
            try {
                db.close();
            } catch {
                // ignore
            }
        };
        db.onclose = clearCached;
        db.onerror = clearCached;
    }

    function withCallback(promise, callback) {
        if (typeof callback !== 'function') return promise;
        return promise.then(
            (val) => {
                try {
                    callback(null, val);
                } catch {
                    // ignore user callback throw
                }
                return val;
            },
            (err) => {
                try {
                    callback(err);
                } catch {
                    // ignore user callback throw
                }
                throw err;
            }
        );
    }

    function openIndexedDb(dbName, storeName) {
        return new Promise((resolve, reject) => {
            let idb;
            try {
                idb = globalScope.indexedDB;
            } catch (err) {
                reject(err);
                return;
            }
            if (!idb || typeof idb.open !== 'function') {
                reject(new Error('IndexedDB unavailable'));
                return;
            }

            let openReq;
            try {
                // Open without an explicit version so existing DBs (e.g. localForage v2)
                // never trigger a VersionError downgrade, while new DBs start at v1.
                openReq = idb.open(dbName);
            } catch (err) {
                reject(err);
                return;
            }

            openReq.onupgradeneeded = () => {
                const db = openReq.result;
                if (!db.objectStoreNames.contains(storeName)) {
                    db.createObjectStore(storeName);
                }
            };

            openReq.onerror = () => {
                reject(openReq.error || new Error('IndexedDB open failed'));
            };

            openReq.onblocked = () => {
                reject(new Error('IndexedDB open blocked'));
            };

            openReq.onsuccess = () => {
                const db = openReq.result;
                bindDbLifecycle(db);

                if (db.objectStoreNames.contains(storeName)) {
                    resolve(db);
                    return;
                }

                // Existing DB lacks the expected objectStore: bump version by +1 to create it.
                const nextVersion = (Number(db.version) || 1) + 1;
                try {
                    db.close();
                } catch {
                    // ignore
                }
                let upgradeReq;
                try {
                    upgradeReq = idb.open(dbName, nextVersion);
                } catch (err) {
                    reject(err);
                    return;
                }
                upgradeReq.onupgradeneeded = () => {
                    const upgradedDb = upgradeReq.result;
                    if (!upgradedDb.objectStoreNames.contains(storeName)) {
                        upgradedDb.createObjectStore(storeName);
                    }
                };
                upgradeReq.onerror = () => reject(upgradeReq.error || new Error('IndexedDB upgrade failed'));
                upgradeReq.onblocked = () => reject(new Error('IndexedDB upgrade blocked'));
                upgradeReq.onsuccess = () => {
                    const upgradedDb = upgradeReq.result;
                    bindDbLifecycle(upgradedDb);
                    resolve(upgradedDb);
                };
            };
        });
    }

    function getDb() {
        if (state.useMemory) return Promise.resolve(null);
        if (state.db) return Promise.resolve(state.db);
        if (!state.dbPromise) {
            const openPromise = openIndexedDb(state.dbName, state.storeName)
                .then((db) => {
                    if (state.dbPromise === openPromise) {
                        state.db = db;
                    }
                    return db;
                })
                .catch(() => {
                    if (state.dbPromise === openPromise) {
                        state.db = null;
                        state.dbPromise = null;
                    }
                    state.useMemory = true;
                    return null;
                });
            state.dbPromise = openPromise;
        }
        return state.dbPromise;
    }

    function executeOnTransaction(tx, executor) {
        return new Promise((resolve, reject) => {
            const store = tx.objectStore(state.storeName);
            let result;
            let hasResult = false;
            let settled = false;

            tx.oncomplete = () => {
                if (!settled) {
                    settled = true;
                    resolve(hasResult ? result : undefined);
                }
            };
            tx.onerror = () => {
                if (!settled) {
                    settled = true;
                    reject(tx.error || new Error('IndexedDB transaction failed'));
                }
            };
            tx.onabort = () => {
                if (!settled) {
                    settled = true;
                    reject(tx.error || new Error('IndexedDB transaction aborted'));
                }
            };

            try {
                executor(store, (val) => {
                    result = val;
                    hasResult = true;
                }, tx);
            } catch (err) {
                if (!settled) {
                    settled = true;
                    reject(err);
                }
            }
        });
    }

    function runTransaction(mode, executor, fallbackFn) {
        if (state.useMemory) {
            return Promise.resolve().then(fallbackFn);
        }
        if (state.db) {
            try {
                const tx = state.db.transaction([state.storeName], mode);
                return executeOnTransaction(tx, executor);
            } catch {
                // Connection may have closed; clear handle and fall through to reopen cleanly
                state.db = null;
                state.dbPromise = null;
            }
        }
        return getDb().then((db) => {
            if (!db) {
                return fallbackFn();
            }
            let tx;
            try {
                tx = db.transaction([state.storeName], mode);
            } catch {
                // Connection may have closed or store missing; fall back safely
                if (state.db === db) state.db = null;
                state.dbPromise = null;
                state.useMemory = true;
                return fallbackFn();
            }
            return executeOnTransaction(tx, executor);
        });
    }

    function normalizeKey(key) {
        return typeof key === 'string' ? key : String(key);
    }

    const api = {
        INDEXEDDB: 'asyncStorage',
        WEBSQL: 'webSQLStorage',
        LOCALSTORAGE: 'localStorageWrapper',

        driver() {
            return state.useMemory ? 'memoryStorage' : 'asyncStorage';
        },

        config(options) {
            if (options && typeof options === 'object') {
                if (state.dbPromise && !state.useMemory) {
                    // Already initialized; ignore structural changes gracefully
                    return false;
                }
                if (typeof options.name === 'string' && options.name.trim()) {
                    state.dbName = options.name.trim();
                }
                if (typeof options.storeName === 'string' && options.storeName.trim()) {
                    state.storeName = options.storeName.trim();
                }
                return true;
            }
            if (typeof options === 'string') {
                if (options === 'name') return state.dbName;
                if (options === 'storeName') return state.storeName;
                return undefined;
            }
            return {
                name: state.dbName,
                storeName: state.storeName,
                driver: api.driver(),
            };
        },

        ready(callback) {
            const p = getDb().then(() => undefined);
            return withCallback(p, callback);
        },

        getItem(key, callback) {
            const k = normalizeKey(key);
            const p = runTransaction(
                'readonly',
                (store, setResult) => {
                    const req = store.get(k);
                    req.onsuccess = () => {
                        setResult(req.result === undefined ? null : req.result);
                    };
                },
                () => (state.memory.has(k) ? state.memory.get(k) : null)
            );
            return withCallback(p, callback);
        },

        setItem(key, value, callback) {
            const k = normalizeKey(key);
            const stored = value === undefined ? null : value;
            const p = runTransaction(
                'readwrite',
                (store, setResult) => {
                    const req = store.put(stored, k);
                    req.onsuccess = () => {
                        setResult(stored);
                    };
                },
                () => {
                    state.memory.set(k, stored);
                    return stored;
                }
            );
            return withCallback(p, callback);
        },

        removeItem(key, callback) {
            const k = normalizeKey(key);
            const p = runTransaction(
                'readwrite',
                (store) => {
                    store.delete(k);
                },
                () => {
                    state.memory.delete(k);
                    return undefined;
                }
            );
            return withCallback(p, callback);
        },

        clear(callback) {
            const p = runTransaction(
                'readwrite',
                (store) => {
                    store.clear();
                },
                () => {
                    state.memory.clear();
                    return undefined;
                }
            );
            return withCallback(p, callback);
        },

        keys(callback) {
            const p = runTransaction(
                'readonly',
                (store, setResult) => {
                    if (typeof store.getAllKeys === 'function') {
                        const req = store.getAllKeys();
                        req.onsuccess = () => {
                            setResult((req.result || []).map((entry) => String(entry)));
                        };
                        return;
                    }
                    const out = [];
                    const cursorReq = store.openCursor();
                    cursorReq.onsuccess = () => {
                        const cursor = cursorReq.result;
                        if (cursor) {
                            out.push(String(cursor.key));
                            cursor.continue();
                        } else {
                            setResult(out);
                        }
                    };
                },
                () => Array.from(state.memory.keys())
            );
            return withCallback(p, callback);
        },

        length(callback) {
            const p = runTransaction(
                'readonly',
                (store, setResult) => {
                    const req = store.count();
                    req.onsuccess = () => {
                        setResult(Number(req.result) || 0);
                    };
                },
                () => state.memory.size
            );
            return withCallback(p, callback);
        },

        iterate(iteratorCallback, callback) {
            const p = runTransaction(
                'readonly',
                (store, setResult) => {
                    let iterationNumber = 1;
                    const cursorReq = store.openCursor();
                    cursorReq.onsuccess = () => {
                        const cursor = cursorReq.result;
                        if (!cursor) {
                            setResult(undefined);
                            return;
                        }
                        const val = cursor.value === undefined ? null : cursor.value;
                        const ret = iteratorCallback(val, String(cursor.key), iterationNumber++);
                        if (ret !== undefined) {
                            setResult(ret);
                            return;
                        }
                        cursor.continue();
                    };
                },
                () => {
                    let iterationNumber = 1;
                    for (const [k, v] of state.memory.entries()) {
                        const ret = iteratorCallback(v, k, iterationNumber++);
                        if (ret !== undefined) return ret;
                    }
                    return undefined;
                }
            );
            return withCallback(p, callback);
        },
    };

    try {
        globalScope.localforage = api;
    } catch {
        // ignore frozen global
    }
})(typeof window !== 'undefined' ? window : globalThis);
