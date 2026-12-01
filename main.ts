// Rubik's Cube solver: Herbert Kociemba's two-phase algorithm, implemented from scratch.
// Node 22, stdlib only. Deterministic: every search is cut off by a fixed node budget,
// never by the wall clock; tables are built from scratch on every run, so the two
// executions of a set produce byte-identical outputs.
//
// Phase 1 drives the cube into G1 (corners and edges oriented, E-slice edges in the
// slice) with coordinates (twist, flip, slice) and pruning tables (slice,twist) and
// (slice,flip). Phase 2 solves within G1 with coordinates (corner permutation,
// U/D-edge permutation, slice permutation) and pruning tables (corner,slice) and
// (U/D edges). The search iterates the total depth upward, so the first solution
// found at a depth is the shortest the search finds at that depth.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const FACES = 'URFDLB';
// The six quarter turns as cubie permutations and orientation deltas. Corners are
// URF UFL ULB UBR DFR DLF DBL DRB; edges UR UF UL UB DR DF DL DB FR FL BL BR.
// (The cube notation of the competition: a face letter is a clockwise quarter turn
// of that face as seen looking at it, 2 a half turn, ' a counter-clockwise quarter.)
const BASIC = [
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // U
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2], ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // R
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0], ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] }, // F
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // D
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0], ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // L
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1], ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] }, // B
];
// Facelet positions (Kociemba order U,R,F,D,L,B, nine facelets each, row by row).
const F = (face, n) => 9 * FACES.indexOf(face) + n - 1;
const CORNER_FACELET = [
  [F('U', 9), F('R', 1), F('F', 3)], [F('U', 7), F('F', 1), F('L', 3)],
  [F('U', 1), F('L', 1), F('B', 3)], [F('U', 3), F('B', 1), F('R', 3)],
  [F('D', 3), F('F', 9), F('R', 7)], [F('D', 1), F('L', 9), F('F', 7)],
  [F('D', 7), F('B', 9), F('L', 7)], [F('D', 9), F('R', 9), F('B', 7)],
];
const EDGE_FACELET = [
  [F('U', 6), F('R', 2)], [F('U', 8), F('F', 2)], [F('U', 4), F('L', 2)], [F('U', 2), F('B', 2)],
  [F('D', 6), F('R', 8)], [F('D', 2), F('F', 8)], [F('D', 4), F('L', 8)], [F('D', 8), F('B', 8)],
  [F('F', 6), F('R', 4)], [F('F', 4), F('L', 6)], [F('B', 6), F('L', 4)], [F('B', 4), F('R', 6)],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];
const BINOM = [];
for (let n = 0; n <= 12; n++) {
  BINOM[n] = [];
  for (let k = 0; k <= 12; k++) BINOM[n][k] = k === 0 || k === n ? 1 : k > n ? 0 : BINOM[n - 1][k - 1] + BINOM[n - 1][k];
}

// ---- parsing: facelet string -> cubie arrays ----
function cubeToFacelets(cp, co, ep, eo) {
  const out = new Array(54);
  for (let i = 0; i < 6; i++) out[9 * i + 4] = FACES[i];
  for (let i = 0; i < 8; i++) for (let n = 0; n < 3; n++) out[CORNER_FACELET[i][(n + co[i]) % 3]] = CORNER_COLOR[cp[i]][n];
  for (let i = 0; i < 12; i++) for (let n = 0; n < 2; n++) out[EDGE_FACELET[i][(n + eo[i]) % 2]] = EDGE_COLOR[ep[i]][n];
  return out.join('');
}

function parseCube(s) {
  if (typeof s !== 'string' || !/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
  const cp = [0, 0, 0, 0, 0, 0, 0, 0], co = [0, 0, 0, 0, 0, 0, 0, 0];
  const ep = new Array(12).fill(0), eo = new Array(12).fill(0);
  const seenC = new Set();
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[CORNER_FACELET[i][ori]] !== 'U' && s[CORNER_FACELET[i][ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const c0 = s[CORNER_FACELET[i][ori]], c1 = s[CORNER_FACELET[i][(ori + 1) % 3]], c2 = s[CORNER_FACELET[i][(ori + 2) % 3]];
    const j = CORNER_COLOR.findIndex((cc) => cc[0] === c0 && cc[1] === c1 && cc[2] === c2);
    if (j < 0 || seenC.has(j)) return null;
    seenC.add(j);
    cp[i] = j;
    co[i] = ori;
  }
  const seenE = new Set();
  for (let i = 0; i < 12; i++) {
    const a = s[EDGE_FACELET[i][0]], b = s[EDGE_FACELET[i][1]];
    let j = EDGE_COLOR.findIndex((ec) => ec[0] === a && ec[1] === b);
    let o = 0;
    if (j < 0) {
      j = EDGE_COLOR.findIndex((ec) => ec[0] === b && ec[1] === a);
      o = 1;
    }
    if (j < 0 || seenE.has(j)) return null;
    seenE.add(j);
    ep[i] = j;
    eo[i] = o;
  }
  if (cubeToFacelets(cp, co, ep, eo) !== s) return null;
  return { cp, co, ep, eo };
}

// ---- coordinates ----
function twistOf(co) { let t = 0; for (let i = 0; i < 7; i++) t = t * 3 + co[i]; return t; }
function twistToCo(t, co) {
  let s = 0;
  for (let i = 6; i >= 0; i--) { co[i] = t % 3; s += co[i]; t = (t / 3) | 0; }
  co[7] = (3 - (s % 3)) % 3;
}
function flipOf(eo) { let f = 0; for (let i = 0; i < 11; i++) f = f * 2 + eo[i]; return f; }
function flipToEo(f, eo) {
  let s = 0;
  for (let i = 10; i >= 0; i--) { eo[i] = f & 1; s += eo[i]; f >>= 1; }
  eo[11] = s & 1;
}
// Slice coordinate: which 4 of the 12 edge positions hold E-slice edges (FR,FL,BL,BR).
// Solved (positions 8,9,10,11) is 494; the slice is "home" exactly at 494.
function sliceOf(ep) {
  let idx = 0, j = 0;
  for (let i = 0; i < 12; i++) if (ep[i] >= 8) { idx += BINOM[i][j + 1]; j++; }
  return idx;
}
function sliceToEp(s, ep) {
  let idx = s;
  const pos = [0, 0, 0, 0];
  for (let j = 3; j >= 0; j--) {
    let p = j;
    while (BINOM[p + 1][j + 1] <= idx) p++;
    pos[j] = p;
    idx -= BINOM[p][j + 1];
  }
  let si = 0, ui = 0;
  for (let i = 0; i < 12; i++) {
    if (si < 4 && pos[si] === i) { ep[i] = 8 + si; si++; } else { ep[i] = ui; ui++; }
  }
}
function permIndex(a, n) {
  let idx = 0;
  for (let i = 0; i < n; i++) {
    let c = 0;
    for (let j = i + 1; j < n; j++) if (a[j] < a[i]) c++;
    idx += c * FACT[n - 1 - i];
  }
  return idx;
}
function permFromIndex(idx, n, out) {
  const av = new Array(n);
  for (let i = 0; i < n; i++) av[i] = i;
  for (let i = 0; i < n; i++) {
    const f = FACT[n - 1 - i];
    const q = (idx / f) | 0;
    idx -= q * f;
    out[i] = av[q];
    for (let j = q; j < n - 1 - i; j++) av[j] = av[j + 1];
  }
}
function epUDOf(ep) {
  const a = [];
  for (let i = 0; i < 12; i++) if (ep[i] < 8) a.push(ep[i]);
  return permIndex(a, 8);
}
function slicePermOf(ep) {
  const a = [];
  for (let i = 0; i < 12; i++) if (ep[i] >= 8) a.push(ep[i] - 8);
  return permIndex(a, 4);
}
// Build an ep array from a U/D-edge permutation index (slice edges home, in order).
function epFromUD(idx, ep) {
  const a = new Array(8);
  permFromIndex(idx, 8, a);
  for (let i = 0; i < 8; i++) ep[i] = a[i];
  for (let i = 8; i < 12; i++) ep[i] = i;
}

// ---- moves on cubie arrays (quarter turn of face f, in place) ----
function turnCo(co, f) {
  const m = BASIC[f];
  const o = [0, 0, 0, 0, 0, 0, 0, 0];
  for (let i = 0; i < 8; i++) o[i] = (co[m.cp[i]] + m.co[i]) % 3;
  for (let i = 0; i < 8; i++) co[i] = o[i];
}
function turnEo(eo, f) {
  const m = BASIC[f];
  const o = new Array(12);
  for (let i = 0; i < 12; i++) o[i] = (eo[m.ep[i]] + m.eo[i]) % 2;
  for (let i = 0; i < 12; i++) eo[i] = o[i];
}
function turnCp(cp, f) {
  const m = BASIC[f];
  const o = [0, 0, 0, 0, 0, 0, 0, 0];
  for (let i = 0; i < 8; i++) o[i] = cp[m.cp[i]];
  for (let i = 0; i < 8; i++) cp[i] = o[i];
}
function turnEp(ep, f) {
  const m = BASIC[f];
  const o = new Array(12);
  for (let i = 0; i < 12; i++) o[i] = ep[m.ep[i]];
  for (let i = 0; i < 12; i++) ep[i] = o[i];
}
// Apply move m (face*3 + power; power 0 quarter, 1 half, 2 counter-quarter) to all four arrays.
function applyMove(cp, co, ep, eo, m) {
  const f = (m / 3) | 0;
  const p = m % 3;
  for (let k = 0; k <= p; k++) {
    turnCp(cp, f);
    turnCo(co, f);
    turnEp(ep, f);
    turnEo(eo, f);
  }
}

// ---- tables (built once at startup) ----
let TW, FL, SL; // phase-1 move tables: twist, flip, slice (18 moves each)
let CP, EP, SP; // phase-2 move tables: corner perm, U/D-edge perm, slice perm (10 moves)
let ST, SF; // phase-1 pruning: (slice,twist) and (slice,flip)
let CS, E2; // phase-2 pruning: (corner,slice) and (U/D edges)
// Phase-2 moves: U U2 U' D D2 D' R2 L2 F2 B2.
const P2 = [0, 1, 2, 9, 10, 11, 4, 13, 7, 16];
const P2F = [0, 0, 0, 3, 3, 3, 1, 4, 2, 5];
const MF = [0, 0, 0, 1, 1, 1, 2, 2, 2, 3, 3, 3, 4, 4, 4, 5, 5, 5];

function buildMoveTables() {
  TW = new Int16Array(2187 * 18);
  FL = new Int16Array(2048 * 18);
  SL = new Int16Array(495 * 18);
  CP = new Uint16Array(40320 * 10);
  EP = new Uint16Array(40320 * 10);
  SP = new Int16Array(24 * 10);
  const co = [0, 0, 0, 0, 0, 0, 0, 0];
  const eo = new Array(12).fill(0);
  const cp = [0, 1, 2, 3, 4, 5, 6, 7];
  const ep = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
  for (let t = 0; t < 2187; t++) {
    twistToCo(t, co);
    for (let m = 0; m < 18; m++) {
      const c2 = co.slice();
      const f = (m / 3) | 0, p = m % 3;
      for (let k = 0; k <= p; k++) turnCo(c2, f);
      TW[t * 18 + m] = twistOf(c2);
    }
  }
  for (let f0 = 0; f0 < 2048; f0++) {
    flipToEo(f0, eo);
    for (let m = 0; m < 18; m++) {
      const e2 = eo.slice();
      const f = (m / 3) | 0, p = m % 3;
      for (let k = 0; k <= p; k++) turnEo(e2, f);
      FL[f0 * 18 + m] = flipOf(e2);
    }
  }
  for (let s = 0; s < 495; s++) {
    sliceToEp(s, ep);
    for (let m = 0; m < 18; m++) {
      const e2 = ep.slice();
      const f = (m / 3) | 0, p = m % 3;
      for (let k = 0; k <= p; k++) turnEp(e2, f);
      SL[s * 18 + m] = sliceOf(e2);
    }
  }
  for (let p0 = 0; p0 < 40320; p0++) {
    permFromIndex(p0, 8, cp);
    for (let k = 0; k < 10; k++) {
      const c2 = cp.slice();
      const f = (P2[k] / 3) | 0, pw = P2[k] % 3;
      for (let q = 0; q <= pw; q++) turnCp(c2, f);
      CP[p0 * 10 + k] = permIndex(c2, 8);
    }
  }
  for (let e0 = 0; e0 < 40320; e0++) {
    epFromUD(e0, ep);
    for (let k = 0; k < 10; k++) {
      const e2 = ep.slice();
      const f = (P2[k] / 3) | 0, pw = P2[k] % 3;
      for (let q = 0; q <= pw; q++) turnEp(e2, f);
      EP[e0 * 10 + k] = epUDOf(e2);
    }
  }
  for (let s = 0; s < 24; s++) {
    const a = new Array(4);
    permFromIndex(s, 4, a);
    for (let i = 0; i < 8; i++) ep[i] = i;
    for (let i = 0; i < 4; i++) ep[8 + i] = 8 + a[i];
    for (let k = 0; k < 10; k++) {
      const e2 = ep.slice();
      const f = (P2[k] / 3) | 0, pw = P2[k] % 3;
      for (let q = 0; q <= pw; q++) turnEp(e2, f);
      SP[s * 10 + k] = slicePermOf(e2);
    }
  }
}

function buildPruning() {
  ST = new Int8Array(495 * 2187).fill(-1);
  SF = new Int8Array(495 * 2048).fill(-1);
  CS = new Int8Array(40320 * 24).fill(-1);
  E2 = new Int8Array(40320).fill(-1);
  let q, head, tail, cur, sl, tw, fl, cp, sp, d;
  // (slice, twist)
  q = new Int32Array(495 * 2187);
  head = 0; tail = 0;
  ST[494 * 2187] = 0;
  q[tail++] = 494 * 2187;
  while (head < tail) {
    cur = q[head++];
    sl = (cur / 2187) | 0;
    tw = cur % 2187;
    d = ST[cur] + 1;
    const sb = sl * 18, tb = tw * 18;
    for (let m = 0; m < 18; m++) {
      const n = SL[sb + m] * 2187 + TW[tb + m];
      if (ST[n] < 0) { ST[n] = d; q[tail++] = n; }
    }
  }
  // (slice, flip)
  q = new Int32Array(495 * 2048);
  head = 0; tail = 0;
  SF[494 * 2048] = 0;
  q[tail++] = 494 * 2048;
  while (head < tail) {
    cur = q[head++];
    sl = (cur / 2048) | 0;
    fl = cur % 2048;
    d = SF[cur] + 1;
    const sb = sl * 18, fb = fl * 18;
    for (let m = 0; m < 18; m++) {
      const n = SL[sb + m] * 2048 + FL[fb + m];
      if (SF[n] < 0) { SF[n] = d; q[tail++] = n; }
    }
  }
  // (corner, slice) with phase-2 moves
  q = new Int32Array(40320 * 24);
  head = 0; tail = 0;
  CS[0] = 0;
  q[tail++] = 0;
  while (head < tail) {
    cur = q[head++];
    cp = (cur / 24) | 0;
    sp = cur % 24;
    d = CS[cur] + 1;
    const cb = cp * 10, sb = sp * 10;
    for (let k = 0; k < 10; k++) {
      const n = CP[cb + k] * 24 + SP[sb + k];
      if (CS[n] < 0) { CS[n] = d; q[tail++] = n; }
    }
  }
  // (U/D edges) with phase-2 moves
  q = new Int32Array(40320);
  head = 0; tail = 0;
  E2[0] = 0;
  q[tail++] = 0;
  while (head < tail) {
    cur = q[head++];
    d = E2[cur] + 1;
    const eb = cur * 10;
    for (let k = 0; k < 10; k++) {
      const n = EP[eb + k];
      if (E2[n] < 0) { E2[n] = d; q[tail++] = n; }
    }
  }
}

// ---- search ----
// Two-phase search in the classic shape: the outer loop runs the phase-1 depth
// d1 upward; phase 1 is a depth-first search to exactly depth d1, and only at
// depth d1, in G1, is phase 2 attempted, with its depth iterated upward from
// its lower bound. The best total length found so far bounds everything, so
// after a first solution the search keeps looking for a shorter one until the
// node budget runs out. A phase-1 prefix whose last move is itself a phase-2
// move is skipped: that G1 state is reached with one fewer phase-1 move, and
// its phase-2 search there covers the same solutions.
const path1 = new Int8Array(24);
let nodesLeft = 0;
let aborted = false;
let bestLen = 25;
let bestMoves = null;
let solD2 = 0;
let startCp, startCo, startEp, startEo;
const IN_P2 = new Uint8Array(18);
for (const m of P2) IN_P2[m] = 1;

function dfs2(cp, ep, sp, depth, maxD, last, base) {
  if (aborted) return false;
  if (--nodesLeft <= 0) { aborted = true; return false; }
  if (cp === 0 && ep === 0 && sp === 0) { solD2 = depth; return true; }
  if (depth === maxD) return false;
  const rem = maxD - depth;
  let h = CS[cp * 24 + sp];
  const h2 = E2[ep];
  if (h2 > h) h = h2;
  if (h < 0) h = 0;
  if (h > rem) return false;
  const cb = cp * 10, eb = ep * 10, sb = sp * 10;
  for (let k = 0; k < 10; k++) {
    const f = P2F[k];
    if (f === last) continue;
    if (last >= 0 && ((f + 3) % 6) === last && f < last) continue;
    path1[base + depth] = P2[k];
    if (dfs2(CP[cb + k], EP[eb + k], SP[sb + k], depth + 1, maxD, f, base)) return true;
    if (aborted) return false;
  }
  return false;
}

function startPhase2(d1) {
  const cp = startCp.slice(), co = startCo.slice(), ep = startEp.slice(), eo = startEo.slice();
  for (let i = 0; i < d1; i++) applyMove(cp, co, ep, eo, path1[i]);
  const c0 = permIndex(cp, 8);
  const e0 = epUDOf(ep);
  const s0 = slicePermOf(ep);
  let d2min = CS[c0 * 24 + s0];
  const h2 = E2[e0];
  if (h2 > d2min) d2min = h2;
  if (d2min < 0) d2min = 0;
  const last = d1 === 0 ? -1 : MF[path1[d1 - 1]];
  for (let d2 = d2min; d1 + d2 < bestLen; d2++) {
    if (dfs2(c0, e0, s0, 0, d2, last, d1)) {
      bestLen = d1 + solD2;
      bestMoves = Array.from(path1.subarray(0, d1 + solD2));
      return;
    }
    if (aborted) return;
  }
}

function dfs1(tw, fl, sl, depth, d1, last) {
  if (aborted) return;
  if (--nodesLeft <= 0) { aborted = true; return; }
  if (depth === d1) {
    if (tw === 0 && fl === 0 && sl === 494 && (d1 === 0 || !IN_P2[path1[d1 - 1]])) startPhase2(d1);
    return;
  }
  const rem = d1 - depth;
  let h = ST[sl * 2187 + tw];
  const h2 = SF[sl * 2048 + fl];
  if (h2 > h) h = h2;
  if (h < 0) h = 0;
  if (h > rem) return;
  const tb = tw * 18, fb = fl * 18, sb = sl * 18;
  for (let m = 0; m < 18; m++) {
    const f = MF[m];
    if (f === last) continue;
    if (last >= 0 && ((f + 3) % 6) === last && f < last) continue;
    path1[depth] = m;
    dfs1(TW[tb + m], FL[fb + m], SL[sb + m], depth + 1, d1, f);
    if (aborted) return;
  }
}

const PER_CUBE_NODES = 10000000;
const FALLBACK_NODES = 2000000;

function solveCube(cube) {
  startCp = cube.cp;
  startCo = cube.co;
  startEp = cube.ep;
  startEo = cube.eo;
  const tw0 = twistOf(cube.co), fl0 = flipOf(cube.eo), sl0 = sliceOf(cube.ep);
  // First look for a solution of at most 22 moves (the house baseline's
  // length); a longer first solution is not worth the nodes it costs to find.
  // bestLen then bounds the improvement search for a shorter one.
  bestLen = 23;
  bestMoves = null;
  nodesLeft = PER_CUBE_NODES;
  aborted = false;
  for (let d1 = 0; d1 <= 12 && d1 < bestLen; d1++) {
    dfs1(tw0, fl0, sl0, 0, d1, -1);
    if (aborted) break;
  }
  if (bestMoves) return bestMoves;
  // Fallback: nothing found within budget; retry with a fresh budget.
  bestLen = 25;
  bestMoves = null;
  nodesLeft = FALLBACK_NODES;
  aborted = false;
  for (let d1 = 0; d1 <= 12 && d1 < bestLen; d1++) {
    dfs1(tw0, fl0, sl0, 0, d1, -1);
    if (aborted) break;
  }
  return bestMoves;
}

const moveName = (m) => FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];

function verifySolved(cube, moves) {
  const cp = cube.cp.slice(), co = cube.co.slice(), ep = cube.ep.slice(), eo = cube.eo.slice();
  for (const m of moves) applyMove(cp, co, ep, eo, m);
  for (let i = 0; i < 8; i++) if (cp[i] !== i || co[i] !== 0) return false;
  for (let i = 0; i < 12; i++) if (ep[i] !== i || eo[i] !== 0) return false;
  return true;
}

function main() {
  buildMoveTables();
  buildPruning();
  const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
  const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
  for (const id of readdirSync(I).sort()) {
    let text = '';
    try {
      const cube = parseCube(readFileSync(join(I, id, 'cube.txt'), 'utf8').trim());
      if (cube) {
        const moves = solveCube(cube);
        if (moves && verifySolved(cube, moves)) text = moves.map(moveName).join(' ');
      }
    } catch (e) {
      text = '';
    }
    mkdirSync(join(O, id), { recursive: true });
    writeFileSync(join(O, id, 'solution.txt'), text + '\n');
  }
}
main();
