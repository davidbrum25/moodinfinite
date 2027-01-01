// Layer 1 (Rank R14): Local Background Removal (WebGPU U2-Netp + Classic CPU Fallback)
// Adapted from anomalyco/bleed web/host/bd-seg-webgpu.js (MIT License) with
// U2-Netp weights (Apache-2.0, ./data/u2netp-q8.bin, zero upload, 100% local).

import { state, isShareReadOnly } from './state.js';
import { registerImageBlob, scheduleAutoSave } from './storage.js';
import { evictImageLods } from './media-lod.js';
import { evictImageFxCache, rgbToOklab } from './image-fx.js';
import { showToast } from './ui-modals.js';
import { t } from './i18n.js';

const MAGIC = 0x32554442;
const SIZE = 320;
const NPX = SIZE * SIZE;
const MODEL_URL = './data/u2netp-q8.bin';
const MODEL_BYTES = 1342480;
const MODEL_SHA256 = '38d80cb6437b2015df4912ca9d0766a22fb8ea921abdce75691b9784c41bc481';
const MEAN = [0.485, 0.456, 0.406];
const ISTD = [1 / 0.229, 1 / 0.224, 1 / 0.225];
const f32v = new Float32Array(1);
const u32v = new Uint32Array(f32v.buffer);
const noop = () => {};

const CONV_WGSL = /* wgsl */`
struct P { h:u32, w:u32, ih:u32, iw:u32, ic0:u32, ic1:u32, oc4:u32, flags:u32, dil:u32, wOff:u32, sbOff:u32, pad:u32 }
@group(0) @binding(0) var<uniform> p: P; @group(0) @binding(1) var<storage, read> W: array<u32>; @group(0) @binding(2) var<storage, read> SB: array<vec4f>;
@group(0) @binding(3) var<storage, read> in0: array<vec2u>; @group(0) @binding(4) var<storage, read> in1: array<vec2u>;
@group(0) @binding(5) var<storage, read> res: array<vec2u>; @group(0) @binding(6) var<storage, read_write> out: array<vec2u>;
fn up4(v: vec2u) -> vec4f { return vec4f(unpack2x16float(v.x), unpack2x16float(v.y)); }
fn pk4(v: vec4f) -> vec2u { let c = clamp(v, vec4f(-65504.0), vec4f(65504.0)); return vec2u(pack2x16float(c.xy), pack2x16float(c.zw)); }
fn rd0(i: u32, f: bool) -> vec4f { if (f) { return vec4f(bitcast<vec2f>(in0[i*2u]), bitcast<vec2f>(in0[i*2u+1u])); } return up4(in0[i]); }
fn lw(base: u32, k: u32, i16: bool) -> vec4f {
  if (i16) { let a = W[base+k*2u]; let b = W[base+k*2u+1u]; return vec4f(f32(bitcast<i32>(a<<16u)>>16), f32(bitcast<i32>(a)>>16), f32(bitcast<i32>(b<<16u)>>16), f32(bitcast<i32>(b)>>16)); }
  let a = W[base+k]; return vec4f(f32(bitcast<i32>(a<<24u)>>24), f32(bitcast<i32>(a<<16u)>>24), f32(bitcast<i32>(a<<8u)>>24), f32(bitcast<i32>(a)>>24));
}
fn samp(ic: u32, x: i32, y: i32) -> vec4f {
  if (x < 0 || y < 0 || u32(x) >= p.w || u32(y) >= p.h) { return vec4f(0.0); }
  let ux = u32(x); let uy = u32(y);
  if (ic >= p.ic0) { return up4(in1[(ic-p.ic0)*p.h*p.w + uy*p.w + ux]); }
  let f = (p.flags & 32u) != 0u;
  if ((p.flags & 8u) == 0u) { return rd0(ic*p.h*p.w + uy*p.w + ux, f); }
  let fx = clamp((f32(ux)+0.5)*(f32(p.iw)/f32(p.w))-0.5, 0.0, f32(p.iw-1u)); let fy = clamp((f32(uy)+0.5)*(f32(p.ih)/f32(p.h))-0.5, 0.0, f32(p.ih-1u));
  let x0 = u32(fx); let y0 = u32(fy); let x1 = min(x0+1u, p.iw-1u); let y1 = min(y0+1u, p.ih-1u); let b = ic*p.ih*p.iw; let tx = fx-f32(x0);
  return mix(mix(rd0(b+y0*p.iw+x0,f), rd0(b+y0*p.iw+x1,f), tx), mix(rd0(b+y1*p.iw+x0,f), rd0(b+y1*p.iw+x1,f), tx), fy-f32(y0));
}
fn storeOut(oc: u32, x: u32, y: u32, acc: vec4f) {
  if (x >= p.w || y >= p.h) { return; }
  let i = oc*p.h*p.w + y*p.w + x; var v = acc * SB[p.sbOff+oc] + SB[p.sbOff+p.oc4+oc];
  if ((p.flags & 1u) != 0u) { v = max(v, vec4f(0.0)); } if ((p.flags & 4u) != 0u) { v += up4(res[i]); }
  if ((p.flags & 64u) != 0u) { out[i*2u] = bitcast<vec2u>(v.xy); out[i*2u+1u] = bitcast<vec2u>(v.zw); } else { out[i] = pk4(v); }
}
var<workgroup> tile: array<vec4f, 324>; var<workgroup> wt: array<vec4f, 144>;
@compute @workgroup_size(8, 8, 1)
fn conv_d1(@builtin(local_invocation_id) lid: vec3u, @builtin(workgroup_id) wid: vec3u) {
  let tid = lid.y*8u+lid.x; let bx = i32(wid.x*16u)-1; let by = i32(wid.y*16u)-1; let tx = lid.x*2u; let ty = lid.y*2u;
  let icT = p.ic0+p.ic1; let i16 = (p.flags & 16u) != 0u; let step = select(144u, 288u, i16);
  var a0 = array<vec4f,4>(); var a1 = array<vec4f,4>(); var a2 = array<vec4f,4>(); var a3 = array<vec4f,4>();
  for (var ic = 0u; ic < icT; ic++) {
    for (var i = tid; i < 324u; i += 64u) { tile[i] = samp(ic, bx + i32(i%18u), by + i32(i/18u)); }
    let wb = p.wOff + (wid.z*icT + ic)*step;
    for (var i = tid; i < 144u; i += 64u) { wt[i] = lw(wb, i, i16); }
    workgroupBarrier();
    for (var ky = 0u; ky < 3u; ky++) { for (var kx = 0u; kx < 3u; kx++) {
      let r = (ty+ky)*18u + tx + kx; let tap = (ky*3u+kx)*4u;
      let q0 = tile[r]; let q1 = tile[r+1u]; let q2 = tile[r+18u]; let q3 = tile[r+19u];
      for (var g = 0u; g < 4u; g++) { let o = g*36u+tap; let m = mat4x4f(wt[o],wt[o+1u],wt[o+2u],wt[o+3u]); a0[g]+=m*q0; a1[g]+=m*q1; a2[g]+=m*q2; a3[g]+=m*q3; }
    }}
    workgroupBarrier();
  }
  let ox = wid.x*16u+tx; let oy = wid.y*16u+ty;
  for (var g = 0u; g < 4u; g++) { let oc = wid.z*4u+g; storeOut(oc,ox,oy,a0[g]); storeOut(oc,ox+1u,oy,a1[g]); storeOut(oc,ox,oy+1u,a2[g]); storeOut(oc,ox+1u,oy+1u,a3[g]); }
}
@compute @workgroup_size(8, 8, 1)
fn conv_gen(@builtin(global_invocation_id) gid: vec3u) {
  let x = gid.x; let y = gid.y; let oc = gid.z; if (x >= p.w || y >= p.h || oc >= p.oc4) { return; }
  let icT = p.ic0+p.ic1; let i16 = (p.flags & 16u) != 0u; let gSz = min(p.oc4, 4u); let d = i32(p.dil); let mul = select(1u, 2u, i16);
  var acc = vec4f(0.0);
  for (var ic = 0u; ic < icT; ic++) {
    let wb = p.wOff + ((((oc>>2u)*icT + ic)*gSz + (oc&3u))*36u)*mul;
    for (var ky = 0u; ky < 3u; ky++) { for (var kx = 0u; kx < 3u; kx++) {
      let q = samp(ic, i32(x)+(i32(kx)-1)*d, i32(y)+(i32(ky)-1)*d); let t = (ky*3u+kx)*4u;
      acc += mat4x4f(lw(wb,t,i16), lw(wb,t+1u,i16), lw(wb,t+2u,i16), lw(wb,t+3u,i16)) * q;
    }}
  }
  storeOut(oc, x, y, acc);
}`;

const POOL_WGSL = /* wgsl */`
struct P { oh:u32, ow:u32, ih:u32, iw:u32, c4:u32, a:u32, b:u32, c:u32 }
@group(0) @binding(0) var<uniform> p: P; @group(0) @binding(1) var<storage, read> src: array<vec2u>; @group(0) @binding(2) var<storage, read_write> dst: array<vec2u>;
fn up(i: u32) -> vec4f { let v = src[i]; return vec4f(unpack2x16float(v.x), unpack2x16float(v.y)); }
@compute @workgroup_size(8, 8, 1)
fn main(@builtin(global_invocation_id) g: vec3u) {
  if (g.x >= p.ow || g.y >= p.oh || g.z >= p.c4) { return; }
  let x0 = g.x*2u; let y0 = g.y*2u; let x1 = min(x0+1u, p.iw-1u); let y1 = min(y0+1u, p.ih-1u); let b = g.z*p.ih*p.iw;
  let m = max(max(up(b+y0*p.iw+x0), up(b+y0*p.iw+x1)), max(up(b+y1*p.iw+x0), up(b+y1*p.iw+x1)));
  dst[g.z*p.oh*p.ow + g.y*p.ow + g.x] = vec2u(pack2x16float(m.xy), pack2x16float(m.zw));
}`;

const FUSE_WGSL = /* wgsl */`
struct FP { d0: vec4u, d1: vec4u, w0: vec4f, w1: vec4f }
@group(0) @binding(0) var<uniform> p: FP;
@group(0) @binding(1) var<storage, read> s0: array<vec2u>; @group(0) @binding(2) var<storage, read> s1: array<vec2u>;
@group(0) @binding(3) var<storage, read> s2: array<vec2u>; @group(0) @binding(4) var<storage, read> s3: array<vec2u>;
@group(0) @binding(5) var<storage, read> s4: array<vec2u>; @group(0) @binding(6) var<storage, read> s5: array<vec2u>;
@group(0) @binding(7) var<storage, read_write> out: array<f32>;
fn rd(k: u32, i: u32) -> f32 {
  var u = 0u; switch k { case 0u:{u=s0[i].x;} case 1u:{u=s1[i].x;} case 2u:{u=s2[i].x;} case 3u:{u=s3[i].x;} case 4u:{u=s4[i].x;} default:{u=s5[i].x;} }
  return unpack2x16float(u).x;
}
fn bl(k: u32, n: u32, x: u32, y: u32, sz: u32) -> f32 {
  if (n == sz) { return rd(k, y*n + x); }
  let sc = f32(n)/f32(sz); let fx = clamp((f32(x)+0.5)*sc-0.5, 0.0, f32(n-1u)); let fy = clamp((f32(y)+0.5)*sc-0.5, 0.0, f32(n-1u));
  let x0 = u32(fx); let y0 = u32(fy); let x1 = min(x0+1u, n-1u); let y1 = min(y0+1u, n-1u); let tx = fx-f32(x0);
  return mix(mix(rd(k,y0*n+x0), rd(k,y0*n+x1), tx), mix(rd(k,y1*n+x0), rd(k,y1*n+x1), tx), fy-f32(y0));
}
@compute @workgroup_size(16, 16, 1)
fn main(@builtin(global_invocation_id) g: vec3u) {
  let sz = p.d0.x; if (g.x >= sz || g.y >= sz) { return; }
  let z = p.w1.z + p.w0.x*bl(0u,p.d0.z,g.x,g.y,sz) + p.w0.y*bl(1u,p.d0.w,g.x,g.y,sz) + p.w0.z*bl(2u,p.d1.x,g.x,g.y,sz)
    + p.w0.w*bl(3u,p.d1.y,g.x,g.y,sz) + p.w1.x*bl(4u,p.d1.z,g.x,g.y,sz) + p.w1.y*bl(5u,p.d1.w,g.x,g.y,sz);
  out[g.y*sz + g.x] = 1.0 / (1.0 + exp(-clamp(z, -80.0, 80.0)));
}`;

let _crcTab = null;
function _crc32(u8) {
    if (!_crcTab) {
        _crcTab = new Uint32Array(256);
        for (let i = 0; i < 256; i++) {
            let c = i;
            for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
            _crcTab[i] = c >>> 0;
        }
    }
    let c = 0xffffffff;
    for (let i = 0; i < u8.length; i++) c = _crcTab[(c ^ u8[i]) & 255] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
}

function _f16(x) {
    f32v[0] = x;
    const b = u32v[0];
    const s = (b >>> 16) & 0x8000;
    const e = (b >>> 23) & 255;
    const m = b & 0x7fffff;
    if (e <= 112) return s;
    if (e >= 143) return s | 0x7bff;
    return s | Math.min(0x7bff, ((e - 112) << 10) + ((m + 0xfff + ((m >>> 13) & 1)) >>> 13));
}

function _mkTri(inLen, outLen) {
    const sc = inLen / outLen;
    const fs = Math.max(1, sc);
    const inv = 1 / fs;
    const maxK = Math.ceil(fs * 2) + 2;
    const off = new Int32Array(outLen);
    const len = new Int32Array(outLen);
    const wt = new Float32Array(outLen * maxK);
    for (let i = 0; i < outLen; i++) {
        const c = (i + 0.5) * sc;
        const x0 = Math.max(0, Math.floor(c - fs + 0.5));
        const x1 = Math.min(inLen, Math.floor(c + fs + 0.5));
        const base = i * maxK;
        let sum = 0;
        let n = 0;
        for (let x = x0; x < x1; x++) {
            const v = Math.max(0, 1 - Math.abs(x + 0.5 - c) * inv);
            wt[base + n++] = v;
            sum += v;
        }
        if (!n || sum <= 0) {
            off[i] = Math.min(inLen - 1, Math.max(0, Math.floor(c)));
            len[i] = 1;
            wt[base] = 1;
        } else {
            off[i] = x0;
            len[i] = n;
            for (let k = 0; k < n; k++) wt[base + k] /= sum;
        }
    }
    return { off, len, wt, maxK };
}

function _preprocess(rgba, w, h, dst) {
    const kx = _mkTri(w, SIZE);
    const ky = _mkTri(h, SIZE);
    const acc = new Float32Array(NPX * 3);
    const row = new Float32Array(SIZE * 3);
    for (let sy = 0, oyLo = 0; sy < h; sy++) {
        while (oyLo < SIZE && ky.off[oyLo] + ky.len[oyLo] <= sy) oyLo++;
        if (oyLo >= SIZE || ky.off[oyLo] > sy) continue;
        const rBase = sy * w * 4;
        for (let ox = 0; ox < SIZE; ox++) {
            const sx0 = kx.off[ox];
            const n = kx.len[ox];
            const wb = ox * kx.maxK;
            let r = 0, g = 0, b = 0;
            for (let k = 0; k < n; k++) {
                const p = rBase + (sx0 + k) * 4;
                const wk = kx.wt[wb + k];
                const a = rgba[p + 3];
                if (a === 255) {
                    r += rgba[p] * wk; g += rgba[p + 1] * wk; b += rgba[p + 2] * wk;
                } else {
                    const af = a / 255;
                    const bg = 128 * (1 - af);
                    r += (rgba[p] * af + bg) * wk;
                    g += (rgba[p + 1] * af + bg) * wk;
                    b += (rgba[p + 2] * af + bg) * wk;
                }
            }
            const o = ox * 3;
            row[o] = r; row[o + 1] = g; row[o + 2] = b;
        }
        for (let oy = oyLo; oy < SIZE && ky.off[oy] <= sy; oy++) {
            const d = sy - ky.off[oy];
            if (d >= ky.len[oy]) continue;
            const wy = ky.wt[oy * ky.maxK + d];
            const ab = oy * SIZE * 3;
            if (wy) for (let i = 0; i < SIZE * 3; i++) acc[ab + i] += row[i] * wy;
        }
    }
    for (let i = 0; i < NPX; i++) {
        const s = i * 3;
        const d = i * 4;
        dst[d] = _f16((acc[s] / 255 - MEAN[0]) * ISTD[0]);
        dst[d + 1] = _f16((acc[s + 1] / 255 - MEAN[1]) * ISTD[1]);
        dst[d + 2] = _f16((acc[s + 2] / 255 - MEAN[2]) * ISTD[2]);
        dst[d + 3] = 0;
    }
}

async function _verifyModelBytes(ab) {
    if (!ab || ab.byteLength !== MODEL_BYTES) return false;
    const subtle = globalThis.crypto?.subtle;
    if (!subtle || typeof subtle.digest !== 'function') return false;
    const digest = new Uint8Array(await subtle.digest('SHA-256', ab));
    let hex = '';
    for (let i = 0; i < digest.length; i++) hex += digest[i].toString(16).padStart(2, '0');
    return hex === MODEL_SHA256;
}

function _parseBdu2(ab) {
    if (!ab || ab.byteLength < 48) return null;
    const [magic, ver, flags, inSz, nSlots, nOps, inSlot, outSlot, wCnt, sbCnt, total, wantCrc] = new Uint32Array(ab, 0, 12);
    if (magic !== MAGIC || ver !== 1 || flags !== 1 || inSz !== SIZE || total !== ab.byteLength) return null;
    if (!nSlots || nSlots > 128 || !nOps || nOps > 1024 || inSlot >= nSlots || outSlot >= nSlots || (sbCnt & 3)) return null;
    const opOff = 48 + nSlots * 4;
    const wOff = opOff + nOps * 40;
    const sbOff = wOff + wCnt * 4;
    if (sbOff + sbCnt * 4 !== total || _crc32(new Uint8Array(ab, 48)) !== wantCrc) return null;
    const slots = new Uint32Array(ab, 48, nSlots);
    const ops = new Uint32Array(ab, opOff, nOps * 10);
    if (slots[inSlot] < NPX * 8 || slots[outSlot] < NPX * 4) return null;
    return { slots, ops, nSlots, nOps, inSlot, outSlot, wCnt, sbCnt, wU8: new Uint8Array(ab, wOff, wCnt * 4), sbF32: new Float32Array(ab, sbOff, sbCnt) };
}

function _scoped(dev, fn) {
    dev.pushErrorScope('validation');
    try {
        const val = fn();
        return [val, dev.popErrorScope()];
    } catch (e) {
        dev.popErrorScope().catch(noop);
        throw e;
    }
}

let _segState = null;
let _segInitP = null;
let _segChain = Promise.resolve();
let _inBufCpu = null;

function _killSeg(s) {
    if (!s || s.dead) return;
    s.dead = true;
    for (const b of s.bufs) { try { b.destroy(); } catch (_) {} }
    if (s.ownDev) { try { s.dev.destroy(); } catch (_) {} }
}

async function _initWebGpuSegmenter() {
    if (typeof navigator === 'undefined' || !navigator.gpu || typeof navigator.gpu.requestAdapter !== 'function') {
        return null;
    }
    const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' }).catch(() => null);
    if (!adapter) return null;
    const dev = await adapter.requestDevice({ label: 'moodinfinite-seg-webgpu' }).catch(() => null);
    if (!dev) return null;
    const bufs = [];
    const fail = () => { _killSeg({ dev, ownDev: true, bufs, dead: false }); return null; };
    try {
        const res = await fetch(MODEL_URL);
        if (!res.ok) return fail();
        const ab = await res.arrayBuffer();
        if (!(await _verifyModelBytes(ab))) return fail();
        const m = _parseBdu2(ab);
        if (!m) return fail();
        const [[cm, pm, fm], modErrP] = _scoped(dev, () => [CONV_WGSL, POOL_WGSL, FUSE_WGSL].map((code) => dev.createShaderModule({ code })));
        if (await modErrP) return fail();
        const mkP = (module, entryPoint) => dev.createComputePipelineAsync({ layout: 'auto', compute: { module, entryPoint } });
        const [pD1, pGen, pPool, pFuse] = await Promise.all([mkP(cm, 'conv_d1'), mkP(cm, 'conv_gen'), mkP(pm, 'main'), mkP(fm, 'main')]);
        const BU = globalThis.GPUBufferUsage;
        const uStride = Math.max(256, dev.limits?.minUniformBufferOffsetAlignment || 256);
        const mkBuf = (size, usage) => { const b = dev.createBuffer({ size, usage }); bufs.push(b); return b; };
        const bg = (pipe, list) => dev.createBindGroup({ layout: pipe.getBindGroupLayout(0), entries: list.map((resource, binding) => ({ binding, resource })) });
        const [built, bErrP] = _scoped(dev, () => {
            const sb = Array.from(m.slots, (sz, i) => mkBuf(sz, BU.STORAGE | (i === m.inSlot ? BU.COPY_DST : 0) | (i === m.outSlot ? BU.COPY_SRC : 0)));
            const wBuf = mkBuf(m.wU8.byteLength, BU.STORAGE | BU.COPY_DST);
            const sbBuf = mkBuf(m.sbF32.byteLength, BU.STORAGE | BU.COPY_DST);
            const uBuf = mkBuf(m.nOps * uStride, BU.UNIFORM | BU.COPY_DST);
            const rbBuf = mkBuf(NPX * 4, BU.MAP_READ | BU.COPY_DST);
            const uCpu = new ArrayBuffer(m.nOps * uStride);
            const plan = [];
            const o = m.ops;
            for (let i = 0; i < m.nOps; i++) {
                const k = i * 10;
                const w0 = o[k], kind = w0 & 255, fl = (w0 >>> 8) & 255, dil = (w0 >>> 16) & 255;
                const out = o[k + 1] & 0xffff, i0 = o[k + 1] >>> 16, i1 = o[k + 2] & 0xffff, rs = o[k + 2] >>> 16;
                const h = o[k + 3] & 0xffff, w = o[k + 3] >>> 16, ih = o[k + 4] & 0xffff, iw = o[k + 4] >>> 16;
                const uOff = i * uStride;
                const u32 = new Uint32Array(uCpu, uOff, 16);
                const uRes = { buffer: uBuf, offset: uOff, size: 64 };
                if (kind === 0) {
                    const ic0 = o[k + 5] & 0xffff, ic1 = o[k + 5] >>> 16, oc4 = o[k + 6] & 0xffff, wo = o[k + 7], sbo = o[k + 8];
                    const b1 = (fl & 2) ? i1 : i0;
                    const br = (fl & 4) ? rs : i0;
                    u32.set([h, w, ih, iw, ic0, ic1, oc4, fl, dil, wo, sbo >>> 2, 0]);
                    const fast = dil === 1 && oc4 >= 4 && (oc4 & 3) === 0;
                    const pipe = fast ? pD1 : pGen;
                    const ts = fast ? 16 : 8;
                    plan.push([pipe, bg(pipe, [uRes, { buffer: wBuf }, { buffer: sbBuf }, { buffer: sb[i0] }, { buffer: sb[b1] }, { buffer: sb[br] }, { buffer: sb[out] }]), Math.ceil(w / ts), Math.ceil(h / ts), fast ? oc4 >>> 2 : oc4]);
                } else if (kind === 1) {
                    const c4 = o[k + 5] & 0xffff;
                    u32.set([h, w, ih, iw, c4, 0, 0, 0]);
                    plan.push([pPool, bg(pPool, [uRes, { buffer: sb[i0] }, { buffer: sb[out] }]), Math.ceil(w / 8), Math.ceil(h / 8), c4]);
                } else if (kind === 2) {
                    const ss = [i0, i1, rs, o[k + 7] & 0xffff, o[k + 7] >>> 16, o[k + 9] & 0xffff];
                    const sbo = o[k + 8];
                    u32.set([h, w, ih, iw, o[k + 5] & 0xffff, o[k + 5] >>> 16, o[k + 6] & 0xffff, o[k + 6] >>> 16]);
                    new Float32Array(uCpu, uOff + 32, 8).set(m.sbF32.subarray(sbo, sbo + 8));
                    plan.push([pFuse, bg(pFuse, [uRes, ...ss.map((s) => ({ buffer: sb[s] })), { buffer: sb[out] }]), Math.ceil(w / 16), Math.ceil(h / 16), 1]);
                } else {
                    throw new Error('Bad op');
                }
            }
            dev.queue.writeBuffer(wBuf, 0, m.wU8);
            dev.queue.writeBuffer(sbBuf, 0, m.sbF32);
            dev.queue.writeBuffer(uBuf, 0, uCpu);
            return { plan, inBuf: sb[m.inSlot], outBuf: sb[m.outSlot], rbBuf };
        });
        if (await bErrP) return fail();
        const s = { dev, ownDev: true, bufs, ...built, dead: false };
        dev.lost?.then(() => { if (_segState === s) _segState = null; _killSeg(s); }).catch(noop);
        return s;
    } catch (_) {
        return fail();
    }
}

async function _runWebGpuCutout(rgba, w, h) {
    if (!_segState || _segState.dead) {
        if (!_segInitP) _segInitP = _initWebGpuSegmenter().finally(() => { _segInitP = null; });
        const got = await _segInitP;
        if (!got) return null;
        _segState = got;
    }
    const s = _segState;
    _preprocess(rgba, w, h, (_inBufCpu ||= new Uint16Array(NPX * 4)));
    let mapped = false;
    try {
        const [, errP] = _scoped(s.dev, () => {
            s.dev.queue.writeBuffer(s.inBuf, 0, _inBufCpu);
            const enc = s.dev.createCommandEncoder();
            const pass = enc.beginComputePass();
            for (let i = 0; i < s.plan.length; i++) {
                const [pipe, g, x, y, z] = s.plan[i];
                pass.setPipeline(pipe);
                pass.setBindGroup(0, g);
                pass.dispatchWorkgroups(x, y, z);
            }
            pass.end();
            enc.copyBufferToBuffer(s.outBuf, 0, s.rbBuf, 0, NPX * 4);
            s.dev.queue.submit([enc.finish()]);
        });
        const [, err] = await Promise.all([
            s.rbBuf.mapAsync(globalThis.GPUMapMode.READ).then(() => { mapped = true; }),
            errP.catch(() => true),
        ]);
        if (err || s.dead) return null;
        const f = new Float32Array(s.rbBuf.getMappedRange(0, NPX * 4));
        let mn = Infinity, mx = -Infinity;
        for (let i = 0; i < NPX; i++) {
            const v = f[i];
            if (!(v >= 0 && v <= 1)) return null;
            if (v < mn) mn = v;
            if (v > mx) mx = v;
        }
        const mask = new Uint8Array(NPX);
        const span = mx - mn;
        const stretch = span > 0.05;
        const inv = stretch ? 255 / Math.max(span, 1e-6) : 255;
        const lo = stretch ? mn : 0;
        for (let i = 0; i < NPX; i++) mask[i] = Math.min(255, Math.max(0, Math.round((f[i] - lo) * inv)));
        return { mask, maskW: SIZE, maskH: SIZE, engine: 'WebGPU' };
    } catch (_) {
        return null;
    } finally {
        if (mapped) {
            try { s.rbBuf.unmap(); } catch (_) {}
        }
    }
}

/** Deterministic CPU fallback: border-seeded OKLab flood-fill cutout with soft feathering. */
export function runClassicCutout(rgba, w, h) {
    const pxCount = w * h;
    const seeds = [];
    const samplePx = (x, y) => {
        const p = (y * w + x) * 4;
        if (rgba[p + 3] < 40) return;
        const lab = rgbToOklab(rgba[p] / 255, rgba[p + 1] / 255, rgba[p + 2] / 255);
        seeds.push(lab);
    };
    const stepX = Math.max(1, Math.floor(w / 16));
    const stepY = Math.max(1, Math.floor(h / 16));
    for (let x = 0; x < w; x += stepX) { samplePx(x, 0); samplePx(x, h - 1); }
    for (let y = 0; y < h; y += stepY) { samplePx(0, y); samplePx(w - 1, y); }

    const mask = new Uint8Array(pxCount);
    mask.fill(255);
    if (seeds.length === 0) return { mask, maskW: w, maskH: h, engine: 'Local' };

    // Estimate dominant border color (median-like average around closest cluster)
    let sumL = 0, sumA = 0, sumB = 0;
    for (let i = 0; i < seeds.length; i++) {
        sumL += seeds[i][0]; sumA += seeds[i][1]; sumB += seeds[i][2];
    }
    const avg = [sumL / seeds.length, sumA / seeds.length, sumB / seeds.length];
    let spread = 0;
    for (let i = 0; i < seeds.length; i++) {
        const dl = seeds[i][0] - avg[0], da = seeds[i][1] - avg[1], db = seeds[i][2] - avg[2];
        spread += Math.sqrt(dl * dl + da * da + db * db);
    }
    const avgSpread = spread / seeds.length;
    const thresh = Math.min(0.24, Math.max(0.08, avgSpread * 2.2 + 0.065));
    const softBand = 0.045;

    const visited = new Uint8Array(pxCount);
    const queue = new Int32Array(pxCount);
    let head = 0;
    let tail = 0;
    const distToBg = (idx) => {
        const p = idx * 4;
        if (rgba[p + 3] < 40) return 0;
        const [L, a, b] = rgbToOklab(rgba[p] / 255, rgba[p + 1] / 255, rgba[p + 2] / 255);
        const dl = L - avg[0], da = a - avg[1], db = b - avg[2];
        return Math.sqrt(dl * dl + da * da + db * db);
    };

    const pushIfSeed = (x, y) => {
        const idx = y * w + x;
        if (visited[idx]) return;
        const d = distToBg(idx);
        if (d <= thresh + softBand) {
            visited[idx] = 1;
            queue[tail++] = idx;
        }
    };
    for (let x = 0; x < w; x++) { pushIfSeed(x, 0); pushIfSeed(x, h - 1); }
    for (let y = 1; y < h - 1; y++) { pushIfSeed(0, y); pushIfSeed(w - 1, y); }

    while (head < tail) {
        const idx = queue[head++];
        const d = distToBg(idx);
        if (d <= thresh) mask[idx] = 0;
        else {
            const alpha = Math.min(1, Math.max(0, (d - thresh) / softBand));
            mask[idx] = Math.round(alpha * 255);
            continue;
        }
        const x = idx % w;
        const y = (idx - x) / w;
        if (x > 0) pushIfSeed(x - 1, y);
        if (x + 1 < w) pushIfSeed(x + 1, y);
        if (y > 0) pushIfSeed(x, y - 1);
        if (y + 1 < h) pushIfSeed(x, y + 1);
    }

    // 1-pass soft edge feather
    const out = new Uint8Array(mask);
    for (let y = 1; y < h - 1; y++) {
        for (let x = 1; x < w - 1; x++) {
            const i = y * w + x;
            const m = mask[i];
            if (m > 0 && m < 255) {
                out[i] = Math.round((m * 4 + mask[i - 1] + mask[i + 1] + mask[i - w] + mask[i + w]) / 8);
            }
        }
    }
    return { mask: out, maskW: w, maskH: h, engine: 'Local' };
}

function _applyMaskToRgba(rgba, w, h, mask, maskW, maskH) {
    const scX = (maskW - 1) / Math.max(1, w - 1);
    const scY = (maskH - 1) / Math.max(1, h - 1);
    for (let y = 0; y < h; y++) {
        const fy = y * scY;
        const y0 = Math.floor(fy);
        const y1 = Math.min(maskH - 1, y0 + 1);
        const ty = fy - y0;
        for (let x = 0; x < w; x++) {
            const fx = x * scX;
            const x0 = Math.floor(fx);
            const x1 = Math.min(maskW - 1, x0 + 1);
            const tx = fx - x0;
            const m00 = mask[y0 * maskW + x0];
            const m10 = mask[y0 * maskW + x1];
            const m01 = mask[y1 * maskW + x0];
            const m11 = mask[y1 * maskW + x1];
            const mTop = m00 + (m10 - m00) * tx;
            const mBot = m01 + (m11 - m01) * tx;
            const ma = mTop + (mBot - mTop) * ty;
            const p = (y * w + x) * 4;
            rgba[p + 3] = Math.round((rgba[p + 3] / 255) * ma);
        }
    }
}

export async function removeImageBackgroundLocal(item, { onDone = null } = {}) {
    if (isShareReadOnly() || !item || item.type !== 'image' || !item.img) {
        return { ok: false, error: 'invalid-item' };
    }
    if (typeof document === 'undefined') return { ok: false, error: 'no-dom' };
    const nw = item.img.naturalWidth || item.img.width || 0;
    const nh = item.img.naturalHeight || item.img.height || 0;
    if (nw <= 0 || nh <= 0) return { ok: false, error: 'image-not-loaded' };

    showToast(t('bgRemoveWorking'));
    const maxEdge = 1600;
    const scale = Math.min(1, maxEdge / Math.max(nw, nh));
    const tw = Math.max(1, Math.round(nw * scale));
    const th = Math.max(1, Math.round(nh * scale));

    const cv = document.createElement('canvas');
    cv.width = tw;
    cv.height = th;
    const ctx = cv.getContext('2d', { willReadFrequently: true });
    if (!ctx) return { ok: false, error: 'no-canvas' };

    let imgData;
    try {
        ctx.drawImage(item.img, 0, 0, tw, th);
        imgData = ctx.getImageData(0, 0, tw, th);
    } catch (_) {
        showToast(t('bgRemoveFailed'), 'error');
        return { ok: false, error: 'canvas-tainted' };
    }

    let seg = null;
    const gpuTask = _segChain.then(() => _runWebGpuCutout(imgData.data, tw, th), () => null);
    _segChain = gpuTask.catch(noop);
    try {
        seg = await gpuTask;
    } catch (_) {
        seg = null;
    }
    if (!seg) {
        seg = runClassicCutout(imgData.data, tw, th);
    }

    _applyMaskToRgba(imgData.data, tw, th, seg.mask, seg.maskW, seg.maskH);
    ctx.putImageData(imgData, 0, 0);

    const blob = await new Promise((resolve) => cv.toBlob(resolve, 'image/png'));
    if (!blob) {
        showToast(t('bgRemoveFailed'), 'error');
        return { ok: false, error: 'encode-failed' };
    }

    const oldId = item.imageId;
    const newId = `nobg_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const newSrc = registerImageBlob(newId, blob);
    if (!newSrc) {
        showToast(t('bgRemoveFailed'), 'error');
        return { ok: false, error: 'blob-failed' };
    }

    const nextImg = new Image();
    nextImg.decoding = 'async';
    await new Promise((resolve) => {
        nextImg.onload = () => resolve();
        nextImg.onerror = () => resolve();
        nextImg.src = newSrc;
    });

    item.imageId = newId;
    item.img = nextImg;
    state.globalImageCache[newId] = newSrc;
    item._isDirty = true;
    delete item._cachedBox;
    if (oldId) {
        evictImageLods(oldId);
        evictImageFxCache(oldId);
    }

    state._graphMutationSeq = (state._graphMutationSeq || 0) + 1;
    if (typeof window !== 'undefined' && typeof window.saveStateForUndo === 'function') {
        window.saveStateForUndo();
    }
    if (typeof window !== 'undefined' && typeof window.requestUpdate === 'function') {
        window.requestUpdate();
    }
    scheduleAutoSave();
    showToast(t('bgRemoveDone', { engine: seg.engine }));
    if (typeof onDone === 'function') onDone(item, seg.engine);
    return { ok: true, engine: seg.engine, imageId: newId };
}
