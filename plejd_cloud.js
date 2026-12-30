/* @meta {"vc":{"status":{"type":"text","config":{"name":"Plejd status"}}}} */
// Plejd control - drives Plejd lights and thermostats directly from a Shelly over Bluetooth, without a Plejd gateway or a
// home automation system. Needs a firmware with BLE.Client and AES (tested with 2.3.0-beta1 on 1 Gen4, 1 Mini Gen4, Dimmer
// Gen3 and Pro 2).
//
// Setup: start the script and open the address shown in "Plejd status". Sign in with the Plejd account and choose the
// lights, rooms and thermostats. The page makes a switch and sliders for each of them, for a thermostat (TRM-01) also the
// temperature and whether it is heating; a Shelly has room for about nine controls.
// To change the choice open the same page again. Before deleting the script save an empty choice: that removes them.
//
// The browser talks to Plejd itself: the password never comes to the Shelly. The Shelly keeps the site key, the
// Bluetooth addresses of the site's devices and the choice (Script.storage).
//
// Clock, two ways, chosen on the page; both are on unless you change them:
//   without internet the Shelly takes the time from Plejd and sends it on as the Shelly time beacon. BLU H&T Display uses
//   the beacon as it is, other Shellys with the script ble_clock;
//   with internet time the Shelly sets the clock of Plejd: at the start, when internet comes back and if it is a minute off.
//   This needs the right time zone in the Shelly's settings; the page warns if it is not the same as the browser's.
//
// Protocol: github.com/thomasloven/pyplejd. One node is the way in, the Plejd mesh carries the rest.

let CFG = {
  pollS: 1,       // how often the latest mesh message is read; also keeps the link up
  askS: 30,       // how often every light is asked for its real state (at least 6 s per light), and up to a fifth longer
  scanS: 10,      // how long to look for a node; 3 s is enough if one is found: the nearest one so far
  connS: 12,      // give up on a node after this
  keepS: 30,      // a command that could not be sent in this time is dropped
  clockH: 1,      // how often the Plejd clock is read
  beaconS: 30,    // time beacon interval while there is no network time
  cloud: "https://cloud.plejd.com/parse",
  app: "zHtVqXt8k4yFyk2QGmgp48D9xZr2G94xWYnF4dak"   // public application id, same as in pyplejd
};
let UUID = "31ba0001-6085-4726-be45-040c957391b5";    // Plejd service; its characteristics are 31ba0004-... and so on

let key = null;     // site key, 16 bytes
let nodes = "";     // addresses of the site's mains powered devices, 12 hex digits each
let addr = "";      // the node in use, "aa:bb:cc:dd:ee:ff,2"; empty = look for the nearest one
let bad = "";       // the node that failed last
let badT = 0;
let best = "";      // the nearest node found so far
let bestR = 0;
let H = {};         // GATT handles of the node: 4 data, 5 last message, 9 authentication, a ping
let hOf = "";       // the node they belong to
let ks = [];        // its key stream, 16 bytes
let st = 0;         // 0 not connected, 1 connecting, 2 ready, 3 looking for a node
let busy = false;   // a GATT request is out
let busyT = 0;
let out = null;     // the target whose command is being sent
let outW = 0;
let gen = 0;        // connection number: answers of an older connection are ignored
let fails = 0;
let nextTry = 0;
let linked = false; // this connection has been up
let connT = 0;
let pollT = 0;
let ask = 0;        // next question: 2 per light, level and colour
let askT = 0;       // start of the latest round of questions to every light
let partT = 0;      // start of the latest round of any kind
let part = false;   // this round is only for the lights whose answer is missing
let vary = 1;       // 1...1.2, new for every round: several Shellys must not go on asking at the same moment, hiding each other's answers
let asked = false;  // the next read brings an answer
let ask0 = 0;       // the light to ask first: the one that got a command
let askL = null;    // the light that was asked last
let askW = 0;       // what it was asked: 1 state, 2 colour
let more = false;   // something happened in the mesh: ask again soon
let oth = new Uint8Array(256);   // checksum of the state each other device reported last, by address
let last = "";      // latest mesh message, as received
let seen = "";
let pingV = 0;
let L = [];         // targets, lights or rooms: controls, wanted state, wanted changes
let M = [];         // the lights in them: known state
let cfg = null;     // the stored choice: {g: group id, t: [[address, [[light address, 1 dims + 2 has colour, 4 = thermostat]..], on, dim,
                    // colour or setpoint id, and for a thermostat temperature and heating id]..]}
let heldT = 0;      // the page is changing the controls since then; 0 = no
let clkA = [];      // who is asked for the time: mesh addresses, best clock first
let clkI = -1;      // the one being asked now, -1 = nobody
let clkQ = 0;       // when it was asked; -1 = reading the message before the question
let clkT = 0;       // next reading
let clkOk = false;  // the time has been read
let clkB = -99;     // latest look at the network time, and beacon
let sync = 3;       // 1 = Plejd's time to the Shelly without network time, 2 = network time to Plejd, 3 = both
let netOn = false;  // there is network time
let give = true;    // Plejd gets the time even if its clock seems right: not every device was asked
let gift = null;    // the time is to be sent: difference to UTC
let gaveT = 0;      // when it was sent
let oldSync = null; // the network time that was replaced with Plejd's
let tz = null;      // standard time zone in seconds
let delta = 0;      // Plejd's time minus local time in seconds, whole half hours
let vTxt = Script.getVcHandle("status");

function now() { return Shelly.getUptimeMs() / 1000; }
function txt(s) { if (vTxt.getValue() !== s) { vTxt.setValue(s); print("plejd: " + s); } }

// --- bytes ---
function h2b(h) { let r = []; for (let i = 0; i < h.length; i += 2) r.push(parseInt(h.slice(i, i + 2), 16)); return r; }
function b2h(b) { let s = ""; for (let i = 0; i < b.length; i++) s += (b[i] < 16 ? "0" : "") + b[i].toString(16); return s; }

// --- crypto: one AES-128 and one SHA-256 block per connection ---
let K2 = "428a2f9871374491b5c0fbcfe9b5dba53956c25b59f111f1923f82a4ab1c5ed5d807aa9812835b01243185be550c7dc372be5d7480deb1fe9bdc06a7c19bf174" +
  "e49b69c1efbe47860fc19dc6240ca1cc2de92c6f4a7484aa5cb0a9dc76f988da983e5152a831c66db00327c8bf597fc7c6e00bf3d5a7914706ca635114292967" +
  "27b70a852e1b21384d2c6dfc53380d13650a7354766a0abb81c2c92e92722c85a2bfe8a1a81a664bc24b8b70c76c51a3d192e819d6990624f40e3585106aa070" +
  "19a4c1161e376c082748774c34b0bcb5391c0cb34ed8aa4a5b9cca4f682e6ff3748f82ee78a5636f84c878148cc7020890befffaa4506cebbef9a3f7c67178f2";
let H2 = "6a09e667bb67ae853c6ef372a54ff53a510e527f9b05688c1f83d9ab5be0cd19";

function tab(h, n, T) { let r = new T(h.length / n); for (let i = 0; i < r.length; i++) r[i] = parseInt(h.slice(i * n, i * n + n), 16) | 0; return r; }
K2 = tab(K2, 8, Int32Array); H2 = tab(H2, 8, Int32Array);

function aes(k, p) {   // one block, AES-128-ECB
  return new Uint8Array(AES.encrypt(new Uint8Array(p).buffer, new Uint8Array(k).buffer, { mode: "ECB" }));
}

// SHA-256 of exactly 16 bytes -> 32 bytes. The firmware has AES and SHA-1 for scripts but not this one.
// Written tight on purpose: the interpreter reads the source on every round.
function sha16(m) {
  let w = new Int32Array(16), i, t, x, y;
  for (i = 0; i < 16; i++) w[i >> 2] = w[i >> 2] << 8 | m[i];
  w[4] = 0x80000000 | 0; w[15] = 128;
  let a = H2[0], b = H2[1], c = H2[2], d = H2[3], e = H2[4], f = H2[5], g = H2[6], h = H2[7];
  for (i = 0; i < 64; i++) {
    if (i > 15) {
      x = w[(i + 1) & 15]; y = w[(i + 14) & 15];
      w[i & 15] = w[i & 15] + ((x >>> 7 | x << 25) ^ (x >>> 18 | x << 14) ^ x >>> 3) + w[(i + 9) & 15] + ((y >>> 17 | y << 15) ^ (y >>> 19 | y << 13) ^ y >>> 10) | 0;
    }
    t = h + ((e >>> 6 | e << 26) ^ (e >>> 11 | e << 21) ^ (e >>> 25 | e << 7)) + (g ^ e & (f ^ g)) + K2[i] + w[i & 15] | 0;
    h = g; g = f; f = e; e = d + t | 0; d = c; c = b; b = a;
    a = t + ((b >>> 2 | b << 30) ^ (b >>> 13 | b << 19) ^ (b >>> 22 | b << 10)) + (b & c | d & (b | c)) | 0;
  }
  x = [a, b, c, d, e, f, g, h]; y = [];
  for (i = 0; i < 32; i++) y.push((x[i >> 2] + H2[i >> 2]) >>> (24 - 8 * (i & 3)) & 255);
  return y;
}
function authResp(k, ch) {   // sha256(key xor challenge), the halves xored together
  let x = [], r = [];
  for (let i = 0; i < 16; i++) x.push(k[i] ^ ch[i]);
  x = sha16(x);
  for (let i = 0; i < 16; i++) r.push(x[i] ^ x[i + 16]);
  return r;
}
function keyStream(k, a) {   // AES of the node's address, reversed and repeated
  let r = [], p = [];
  for (let i = 15; i >= 0; i -= 3) r.push(parseInt(a.slice(i, i + 2), 16));
  for (let i = 0; i < 16; i++) p.push(r[i % 6]);
  return aes(k, p);
}
function crypt(b) { let r = []; for (let i = 0; i < b.length; i++) r.push(b[i] ^ ks[i % 16]); return r; }

// --- finding a node: the nearest one of our own site that is free. A connected node does not advertise. ---
function scan() {
  st = 3; connT = now(); best = "";
  let r = BLE.Scanner.start({ duration_ms: CFG.scanS * 1000, active: false, filters: [{ services: [UUID] }] }, onScan);
  if (r === null) lost(Shelly.getComponentConfig("ble").enable === false ? "Turn on Bluetooth in the Shelly settings" : "Bluetooth search did not start");
}
function onScan(e, r) {
  if (st !== 3 || e !== BLE.Scanner.SCAN_RESULT) return;
  let a = r.addr.split(":").join(""), i = nodes.indexOf(a), p = r.rssi;
  if (i < 0 || i % 12 !== 0) return;   // somebody else's Plejd
  a = r.addr + "," + r.addr_type;      // without the type the firmware tries a public address and never connects
  if (a === bad && now() - badT < 120) p -= 100;
  if (best === "" || p > bestR) { best = a; bestR = p; }
}
function found() {
  BLE.Scanner.stop();
  if (best === "") { lost("No Plejd device in range"); return; }
  addr = best;
  connect();
}

// --- GATT ---
function ble(m, p, cb) {   // one request at a time
  p.addr = addr;
  busy = true; busyT = now();
  Shelly.call("BLE.Client." + m, p, function (r, c, msg, g) {
    if (g !== gen) return;
    busy = false;
    if (c === 0 && !r && (m === "Read" || m === "Discover")) c = -1;   // out of memory: no result but no error either
    cb(r, c);
  }, gen);
}
function lost(why) {
  if (addr !== "") Shelly.call("BLE.Client.Disconnect", { addr: addr, force: true });
  if (out) { out.want = out.want | outW; out = null; }   // the command did not get through: again after reconnecting
  gen++; fails++;
  if (st === 1) hOf = "";   // an update of the node may have moved its handles
  if (!linked || fails % 3 === 0) { bad = addr; badT = now(); addr = ""; }   // the first seconds often fail: same node again
  st = 0; busy = false; linked = false;
  if (clkI >= 0) { clkI = -1; clkT = 0; }
  nextTry = now() + (fails < 4 ? 2 : 15);
  txt(why);
}
function connect() {
  st = 1; connT = now();
  ble("Connect", { idle_timeout_ms: 60000 }, onConn);
}
function onConn(r, c) {
  if (c !== 0) { lost("No connection (" + c + ")"); return; }
  linked = true;
  if (hOf === addr) { auth(); return; }
  ble("Discover", {}, onHandles);
}
function onHandles(r, c) {   // by UUID every request would look for the handle first
  if (c !== 0) { lost("Connection lost (" + c + ")"); return; }
  H = {};
  for (let i = 0; i < r.results.length; i++) {
    let x = r.results[i];
    if (x.svc === UUID && !x.dsc) H[x.chr[7]] = x.handle;
  }
  if (!H["4"] || !H["5"] || !H["9"] || !H.a) { lost("Not a Plejd node: " + addr); return; }
  hOf = addr;
  ks = keyStream(key, addr);
  auth();
}
function auth() { ble("Write", { handle: H["9"], data: "00" }, onAuth1); }
function onAuth1(r, c) {
  if (c !== 0) { lost("Connection lost (" + c + ")"); return; }
  ble("Read", { handle: H["9"] }, onChallenge);
}
function onChallenge(r, c) {
  if (c !== 0 || r.data.length !== 32) { lost("Connection lost (" + c + ")"); return; }
  ble("Write", { handle: H["9"], data: b2h(authResp(key, h2b(r.data))) }, onAuth2);
}
function onAuth2(r, c) {
  if (c !== 0) { lost("Connection lost (" + c + ")"); return; }
  ping();
}
function ping() {
  pingV = Math.floor(Math.random() * 256);
  ble("Write", { handle: H.a, data: b2h([pingV]) }, onPing);
}
function noPing(c) { lost(st === 1 ? "Key rejected, sign in again: " + where() : "Connection lost (" + c + ")"); }
function onPing(r, c) {
  if (c !== 0) { noPing(c); return; }
  ble("Read", { handle: H.a }, onPong);
}
function onPong(r, c) {
  if (c !== 0 || parseInt(r.data, 16) !== ((pingV + 1) & 255)) { noPing(c); return; }
  st = 2; fails = 0; bad = ""; last = ""; seen = "";
  round(false);
  txt("Connected");
  next();
}

// --- commands and state ---
// Message: address, 1, type (16 = command, 2 = question), command (2 bytes), data
function send(f) { ble("Write", { handle: H["4"], data: b2h(crypt(f)) }, onSent); }
function round(p) {   // ask every light, or only those whose answer is missing
  ask = 0; asked = false; askL = null; part = p; partT = now(); vary = 1 + Math.random() / 5;
  if (!p) { askT = partT; more = false; }
}
function due(m) { return m.miss < 4 && (m.miss > 0 || m.chk !== 0); }   // only one message is readable at a time: answers get lost
function next() {   // the next thing to do on a ready connection
  if (st !== 2 || busy) return;
  let t = now();
  for (let i = 0; i < L.length; i++) {
    let l = L[i];
    if (l.want === 0) continue;
    if (t - l.wantT > CFG.keepS) { l.want = 0; continue; }
    let w = l.want & 1 ? 1 : 2;   // on/off and brightness first, then colour
    l.want = l.want & ~w;
    out = l; outW = w;
    expect(l, w);
    round(false);
    pollT = t + 0.5;              // the lights first report the change themselves
    ask0 = M.indexOf(l.m[0]);
    if (l.th) send(w === 2 ? [l.a, 1, 16, 4, 0x5c, l.ct * 10 & 255, l.ct * 10 >> 8] : [l.a, 1, 16, 4, 0x5f, l.on ? 7 : 0]);   // mode 7 normal, 0 off
    else if (w === 2) send([l.a, 1, 16, 4, 32, 3, 1, 17, l.ct >> 8, l.ct & 255]);
    else if (!l.on || !l.lv) send([l.a, 1, 16, 0, 0x97, l.on ? 1 : 0]);   // on at each light's own level
    else { let d = Math.max(1, Math.round(l.dim * 2.55)); send([l.a, 1, 16, 0, 0x98, 1, d, d]); }
    return;
  }
  let n = 2 * M.length, m = null;
  if (gift !== null) { giveTime(t); return; }
  if (clkI >= 0) { askTime(t); return; }
  if (t >= clkT && !asked && (ask >= n || !Shelly.getComponentStatus("sys").unixtime)) {
    if (sync & (netOn ? 3 : 1)) { clkI = 0; clkQ = 0; clkT = 1e12; askTime(t); return; }
    clkT = t + 60;
  }
  if (t - pollT < CFG.pollS) {   // an answer is soon covered by the next message in the mesh: read without pauses until it is there
    if (asked && askL) ble("Read", { handle: H["5"] }, onLast);
    return;
  }
  pollT = t;
  if (t - askT > Math.max(CFG.askS, 3 * n) * vary || (more && ask >= n && t - askT > 5)) round(false);
  else if (ask >= n && t - partT > 20 * vary - 17 && M.some(due)) round(true);   // after 3...7 s
  while (!asked && ask < n) {
    m = M[((ask >> 1) + ask0) % M.length];
    if (!part || ask & 1 || due(m)) break;
    ask += 2;
  }
  if (!asked && ask < n) {
    askL = m; asked = true;
    if (t - m.cT > 90) m.chk = 0;
    askW = ask & 1 ? 2 : 1;
    if (ask & 1) { ask++; send([m.a, 1, 2, 1, 1, 0]); }
    else { ask += m.f & 2 ? 1 : 2; m.miss++; send([m.a, 1, 2, 0, 0x98]); }
    return;
  }
  if (asked && askL && askL.chk !== 0) last = "";   // nothing new: look at the message even if it is the same as before
  asked = false;
  ble("Read", { handle: H["5"] }, onLast);
}
function onSent(r, c) { if (c !== 0) lost("Sending failed (" + c + ")"); else { out = null; next(); } }
function onLast(r, c) {
  if (c !== 0) { lost("Connection lost (" + c + ")"); return; }
  if (r.data !== last) {
    last = r.data;
    let f = last !== seen;
    seen = last;
    message(crypt(h2b(last)), f);
  }
  if (!asked && ask >= 2 * M.length) askL = null;
  next();
}
function expect(l, w) {   // what the lights should answer: the mesh can lose a command, so they are asked if they obeyed
  let t = now();
  for (let i = 0; i < l.m.length; i++) {
    let m = l.m[i];
    if (w === 2 && !(m.f & 6)) continue;
    m.by = l; m.chk = m.chk | w; m.cT = t;
    m.hold = t + 3;               // older messages must not turn the switch back
    if (w === 2) m.ct = l.ct;
    else { m.on = l.on; if (l.on && l.lv && m.f & 1) m.dim = l.dim; }
  }
}
function message(b, fresh) {
  if (b.length < 6 || b[2] === 2) return;
  let cmd = b[3] * 256 + b[4], m = null, i;
  if (cmd === 0x1b) {
    if (clkI >= 0 && clkQ > 0 && b[2] === 3 && b[0] === clkA[clkI] && b.length > 8) gotTime(b);
    else if (b[2] === 16 && (clkI < 0 || clkQ > 0)) clkT = 0;   // somebody set the clocks: read them again
    return;
  }
  for (i = 0; i < M.length; i++) if (M[i].a === b[0]) m = M[i];
  if (m === null) {   // not ours. Often only an answer to another Shelly: then nothing has changed
    i = -1;
    if (cmd === 0x98 && b[2] === 16 && b.length > 8) {   // a device's own state; a command has 8 bytes
      i = b[5] * 85 + b[6] * 2 + b[7] & 255;
      if (oth[b[0]] === i) return;
      oth[b[0]] = i;
    }
    if (fresh && b[2] !== 3) more = true;   // a change, a scene, a room or a button: ask the lights
    return;
  }
  if (m.by !== null && m.by.want !== 0) return;
  let on = m.on, dim = m.dim, ct = m.ct, w = 1;
  if (m.f & 4) {
    if ((cmd !== 0x98 && cmd !== 0xc8) || b.length < 9) { if (fresh && b[2] === 16) more = true; return; }   // somebody changes it: ask
    // bits from the lowest of b[5]: mode 3, error 1, setpoint + 10 7, temperature + 10 6, heating 1
    w = 3; i = (b[6] & 32) !== 0;
    if (i && !m.err) print("plejd: thermostat " + m.a + " reports an error");
    m.err = i;
    on = i || (b[5] & 1) * 4 + (b[6] >> 6) !== 0;
    ct = (b[6] & 31) * 4 + (b[7] >> 6) - 10;
    m.t = (b[7] & 63) - 10; m.h = (b[8] & 128) !== 0;
  } else if (cmd === 0x98 || cmd === 0xc8 || cmd === 0x97) {
    on = b[5] !== 0;
    if (cmd !== 0x97 && m.f & 1 && b.length > 7 && b[7] > 0) dim = Math.max(1, Math.round(b[7] / 2.55));
  } else if (cmd === 0x101 && b.length > 6) { w = 2; ct = b[5] + 256 * b[6]; }
  else return;
  m.miss = 0;
  if (m === askL && w & askW) asked = false;   // that was the answer
  for (let k = 1; k < 3; k++) {
    if (!(m.chk & w & k)) continue;   // else: our command is not confirmed yet
    let l = m.by;
    if (k === 2 ? ct !== l.ct : on !== l.on || (on && l.lv && m.f & 1 && dim !== l.dim)) {
      if (m !== askL) { if (now() < m.hold) return; }   // an older message
      else if (l.tries > 0) {                           // the device's answer: it did not obey
        l.tries--; l.want = l.want | k; l.wantT = now();
        print("plejd: device " + m.a + " did not obey, sending again");
        return;
      }
    }
    m.chk = m.chk & ~k;
  }
  if (m !== askL && (on !== m.on || dim !== m.dim || ct !== m.ct)) more = true;   // changed from elsewhere: maybe others too
  m.on = on; m.dim = dim; m.ct = ct;
  for (i = 0; i < L.length; i++) if (L[i].want === 0 && L[i].m.indexOf(m) >= 0) refresh(L[i]);
}
function refresh(l) {   // a target is on if any light in it is; lights that no longer answer do not count
  let on = null, dim = 0, dOn = false, ct = 0;
  for (let i = 0; i < l.m.length; i++) {
    let m = l.m[i];
    if (m.on === null || m.miss > 3) continue;
    if (m.f & 4) { put(l.vT, m.t); put(l.vH, m.h); }
    on = on || m.on;
    if (m.dim && (dim === 0 || (m.on && !dOn))) { dim = m.dim; dOn = m.on; }
    if (ct === 0) ct = m.ct;
  }
  if (on === null) return;
  l.on = on;
  if (dim !== 0) l.dim = dim;
  if (ct !== 0) l.ct = ct;
  show(l.vOn, l.on); show(l.vDim, l.dim); show(l.vCt, l.ct);
}

// --- clock ---
// Every mains powered Plejd device tells the time, but after a power cut only those with a clock battery still know it.
// The page stores their addresses. Question: address, 1, 2, 001b. Answer: address, 1, 3, 001b, local time as seconds
// (4 bytes, little-endian), 2 more bytes. Setting every clock: 0, 1, 16, 001b, the time, 0. The Plejd app sets local time,
// but e.g. the Home Assistant integration (pyplejd 0.22) UTC + 1 h: so the zone and the difference are measured whenever
// there is network time.
function askTime(t) {   // one question, then the latest mesh message is read without pauses until the answer is there
  if (clkQ === 0) { clkQ = -1; ble("Read", { handle: H["5"] }, onLast); }   // what is there already may be an old answer
  else if (clkQ < 0) { clkQ = t; send([clkA[clkI], 1, 2, 0, 0x1b]); }
  else if (t - clkQ < 3) ble("Read", { handle: H["5"] }, onLast);
  else {
    clkQ = 0;
    if (++clkI >= clkA.length) { again(t + (Shelly.getComponentStatus("sys").unixtime ? 600 : 30)); print("plejd: nobody told the time"); }
    next();
  }
}
function again(t) { clkI = -1; if (clkT !== 0) clkT = t; }   // 0: somebody set the clocks during the question
function netTime() {   // is the clock kept by network time; Sys.SetTime does not touch last_sync_ts
  let s = Shelly.getComponentStatus("sys"), w = Shelly.getComponentStatus("wifi"), e = Shelly.getComponentStatus("eth"), y = s.last_sync_ts;
  let n = !!(y && y !== oldSync && s.unixtime && s.unixtime - y < 90000 && ((w && w.sta_ip) || (e && e.ip)));
  if (n && !netOn) { give = true; clkT = 0; }
  netOn = n;
  return n;
}
function gotTime(b) {
  let v = b[5] + b[6] * 256 + b[7] * 65536 + b[8] * 16777216 + 0.5 + (now() - clkQ) / 2, ok = v > 1790000000, late = false;   // not ok: it has lost its time
  let net = netTime(), s = Shelly.getComponentStatus("sys"), my = s.unixtime ? Date.now() / 1000 : 0, z = net ? ownZone(my) : null, was = tz + "," + delta;
  if (z !== null && sync & 2 && (give || !ok || Math.abs(v - my - z) > 60)) {
    late = now() - gaveT < 600;   // somebody else keeps setting it
    if (!late) {   // next() sends it: from here the calls would go too deep for the Shelly
      gift = z; clkI = -1;
      print("plejd: setting the Plejd clock, it was " + (ok ? "off by " + Math.round((v - my - z) * 10) / 10 + " s" : "not set"));
      return;
    }
  }
  if (!ok) return;   // the next one is asked
  if (net) tz = (z === null ? zone(my) : z) - summer(my);
  let d = v - (tz === null ? zone(v) : tz + summer(v - delta - tz)) - my, o = 1800 * Math.round(d / 1800);
  // Without network time: our running clock cannot slip a full hour, Plejd's can.
  if (my > 1790000000 && Math.abs(d - o) < 120 && Math.abs(o) <= 50400 && (net || (clkOk && Math.abs(o - delta) === 3600))) delta = o;
  if (was !== tz + "," + delta) {
    Script.storage.setItem("clock", JSON.stringify([tz, delta]));
    print("plejd: time zone " + tz + " s, Plejd clock " + delta + " s from local time");
  }
  d -= delta;
  if (!net && sync & 1) {
    oldSync = s.last_sync_ts;
    Shelly.call("Sys.SetTime", { unixtime: Math.round((my + d) * 1000) / 1000 });
    print("plejd: clock set by device " + b[0] + ", it was " + (my ? "off by " + Math.round(d * 10) / 10 + " s" : "not set"));
    if (!clkOk) clkB = -99;   // the first beacon at once
  }
  clkOk = true; again(late ? gaveT + 600 : now() + CFG.clockH * 3600);
}
function giveTime(t) {   // to every device; the clock is read again after it
  let f = [0, 1, 16, 0, 0x1b], v = Math.round(Date.now() / 1000 + gift + 0.3);
  for (let i = 0; i < 4; i++) { f.push(v % 256); v = Math.floor(v / 256); }
  f.push(0);
  gift = null; give = false; gaveT = t; clkT = t + 5;
  send(f);
}
function ownZone(t) {   // difference to UTC now; a Shelly without a time zone uses the browser's from the setup
  let l = Shelly.getComponentConfig("sys").location;
  return l && l.tz ? zone(t) : cfg.z === undefined ? null : cfg.z + summer(t);
}
function zone(t) {   // the Shelly's own difference to UTC now; for other dates it does not know the summer time
  let d = new Date(t * 1000), m = d.getHours() * 60 + d.getMinutes() - Math.floor(t / 60) % 1440;
  return 60 * (m > 840 ? m - 1440 : m < -600 ? m + 1440 : m);
}
function year(t) { return 1970 + Math.floor(t / 31556952); }
function lastSunday(y, m) {   // last Sunday of a 31-day month, 01:00 UTC; m = days from March 1 to its 31st
  let d = 365 * (y - 1970) + Math.floor((y - 1969) / 4) + 59 + (y % 4 === 0 ? 1 : 0) + m;   // 1 January 1970 was a Thursday
  return (d - (d + 4) % 7) * 86400 + 3600;
}
function summer(t) { let y = year(t); return t >= lastSunday(y, 30) && t < lastSunday(y, 244) ? 3600 : 0; }   // the EU rule
function le4(v) { let s = ""; for (let i = 0; i < 4; i++) { s += String.fromCharCode(v % 256); v = Math.floor(v / 256); } return s; }
function beacon() {   // 0d, UTC, zone, start and end of summer time, its shift
  let t = Math.floor(Date.now() / 1000), y = year(t);
  BLE.AdvBuilder.reset();
  BLE.AdvBuilder.addShellyManufacturerData("\x0d" + le4(t) + le4(tz) + le4(lastSunday(y, 30)) + le4(lastSunday(y, 244)) + le4(3600));
  BLE.advertiseOnce(BLE.AdvBuilder.build());
}

// --- controls on the Shelly ---
function show(h, v) { if (v !== 0) put(h, v); }   // 0 = not known yet
function put(h, v) {
  if (h === null) return;
  try { if (h.getValue() !== v) h.setValue(v); } catch (e) { }   // somebody deleted the control
}
function want(l, w) { l.want = l.want | w; l.wantT = now(); l.tries = 2; next(); }
function control(l, type, id, f) {
  let h = id ? Virtual.getHandle(type + ":" + id) : null;
  if (h !== null) l.off.push([h, h.on("change", f)]);
  return h;
}
function addTarget(t) {
  let l = {
    a: t[0], m: [], off: [],
    on: false, dim: 0, ct: 0,     // 0 = not known yet
    th: t[1].length > 0 && (t[1][0][1] & 4) !== 0,
    lv: false,                    // the brightness slider was used, not just the switch
    want: 0, wantT: 0, tries: 0   // want: bit 1 = on/off and brightness, bit 2 = colour or setpoint
  };
  for (let i = 0; i < t[1].length; i++) {
    let m = null;
    for (let j = 0; j < M.length; j++) if (M[j].a === t[1][i][0]) m = M[j];
    if (m === null) {   // chk: sent but not yet seen in the light's answer, same bits as want
      m = { a: t[1][i][0], f: t[1][i][1], on: null, dim: 0, ct: 0, miss: 0, by: null, chk: 0, cT: 0, hold: 0, t: 0, h: false, err: false };
      M.push(m);
    }
    l.m.push(m);
  }
  // a value that we already know came from the light itself
  l.vOn = control(l, "boolean", t[2], function (e) {
    if (e.value === l.on) return;
    if (!(l.want & 1)) l.lv = false;
    l.on = e.value; want(l, 1);
  });
  l.vDim = control(l, "number", t[3], function (e) {
    let d = Math.round(e.value);
    if (d === l.dim) return;
    l.dim = d; l.lv = true; l.on = true; show(l.vOn, true); want(l, 1);
  });
  l.vCt = control(l, "number", t[4], function (e) { let k = Math.round(e.value); if (k !== l.ct) { l.ct = k; want(l, 2); } });
  l.vT = t[5] ? Virtual.getHandle("number:" + t[5]) : null;    // only shown
  l.vH = t[6] ? Virtual.getHandle("boolean:" + t[6]) : null;
  if (l.vOn !== null) l.on = l.vOn.getValue();
  if (l.off.length > 0 && l.m.length > 0) L.push(l);
}
function drop() {   // let go of the controls
  for (let i = 0; i < L.length; i++) for (let j = 0; j < L[i].off.length; j++) {
    try { L[i].off[j][0].off(L[i].off[j][1]); } catch (e) { }
  }
  L = []; M = []; out = null; askL = null;
}

// --- setup page ---
// The page signs in to the Plejd cloud from the browser: a Shelly takes 16 kB at most, the site data is bigger.
// It makes the controls with the Shelly's own RPC and hands over only the key, the addresses and the choice.
function page() {
  return '<!DOCTYPE html><html lang=en><meta charset=utf-8><meta name=viewport content="width=device-width"><title>Plejd</title><style>' +
    ':root{color-scheme:light;background:#4495D1;accent-color:#123;color:#fff}body{font:16px system-ui;max-width:26em;margin:2em auto;padding:0 1em}h3{margin:1.4em 0 .3em}' +
    'form input,button{display:block;width:100%;box-sizing:border-box;margin:.6em 0;padding:.6em;font:inherit}' +
    'label{display:block;padding:.35em 0}.w{background:#fff;color:#a00;padding:.6em}.w a{color:#a00}.s{display:flex;gap:1.2em;margin-left:1.7em}.s[hidden]{display:none}</style>' +
    '<h2>Plejd</h2><p id=m role=status></p><form id=f><input id=u type=email placeholder=E-mail aria-label=E-mail autocomplete=username required>' +
    '<input id=p type=password placeholder=Password aria-label=Password autocomplete=current-password required><button>Sign in</button></form>' +
    '<div id=c></div><script src="?js0"></script><script src="?js1"></script><script src="?js2"></script><script src="?js3"></script><script src="?js4"></script>';
}
// The page's code in parts: building one takes about three times its size of the scripts' common 25 kB.
let JS = [function () {   // helpers and sign-in
  return 'let $=i=>document.getElementById(i),say=t=>{$("m").textContent=t},cur,free,key,nodes,clk;' +
    'let el=(p,t,o)=>{let e=document.createElement(t);Object.assign(e,o);p.append(e);return e};' +
    'let A="' + CFG.cloud + '",T="X-Parse-Session-Token",Q={"X-Parse-Application-Id":"' + CFG.app + '","Content-Type":"application/json"};' +
    'let get=async(u,o)=>{let r=await fetch(u,o),d=await r.json().catch(()=>({}));if(!r.ok)throw Error(d.error||d.message||"error "+r.status);return d};' +
    'let cloud=(u,b)=>get(A+u,{method:"POST",headers:Q,body:b});' +
    'let rpc=(m,p)=>get("/rpc/"+m,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(p)});' +
    'let post=(q,b)=>get("?"+q,{method:"POST",body:b||""});' +
    'let run=f=>async(...a)=>{try{await f(...a)}catch(e){say("Failed: "+e.message)}};' +
    'let start=run(async()=>{cur=await get("?s");say((cur.t.length?"This Shelly controls "+cur.t.length+" devices or rooms. Sign in to change them.":"Sign in with your Plejd account to choose what to control.")+" The password goes only to Plejd.")});' +
    '$("f").onsubmit=e=>{e.preventDefault();signIn()};' +
    'let signIn=run(async()=>{say("Signing in...");$("c").textContent="";delete Q[T];' +
    'Q[T]=(await cloud("/login",JSON.stringify({username:$("u").value,password:$("p").value}))).sessionToken;' +
    'let s=(await cloud("/functions/getSiteList")).result;if(s.length==1)return site(s[0]);' +
    'say(s.length?"Choose the site":"This account has no Plejd sites");for(let x of s)el($("c"),"button",{textContent:x.site.title,onclick:()=>site(x)})});';
}, function () {   // loading the site and counting the room for controls
  return 'let site=run(async x=>{say("Loading...");let d=(await cloud("/functions/getSiteById?siteId="+encodeURIComponent(x.site.siteId))).result[0];' +
    'cloud("/logout","{}").catch(()=>0);let all=[],r;do{r=await rpc("Shelly.GetComponents",{dynamic_only:true,offset:all.length});all.push(...r.components)}while(r.components.length&&all.length<r.total);' +
    'let own=cur.t.flatMap(t=>["boolean:"+t[2],"number:"+t[3],"number:"+t[4],"number:"+t[5],"boolean:"+t[6]]).concat("group:"+cur.g);' +
    'free=10-all.filter(k=>/^(boolean|number|text|enum|group|button):/.test(k.key)&&!own.includes(k.key)).length;' +
    'cur.v=(all.find(k=>k.attrs&&k.attrs.owner=="script:' + Script.id + '"&&k.attrs.role=="status")||{}).key;' +
    // devices with a clock battery, best first; one without outputs and inputs is an extender or a gateway
    'let q=["EXT","GWY","BAT","CCL","OUT","TRM"],k=i=>q.indexOf((((d.plejdDevices.find(p=>p.deviceId==i)||{}).firmware||{}).notes||"").slice(0,3)),z=(o,i)=>!(d[o]||{})[i];' +
    'clk=Object.entries(d.deviceAddress||{}).map(([i,a])=>[k(i)<0&&z("outputAddress",i)&&z("inputAddress",i)?0:k(i),a]).filter(x=>x[0]>=0).sort((x,y)=>x[0]-y[0]).map(x=>x[1]).slice(0,6);' +
    '$("f").remove();list(d)});';
}, function () {   // the site's rooms, lights and other devices
  return '' +
    // the same rules as in pyplejd: outputs by address, kind by outputType and traits (1 power, 2 dim, 4 colour, 16 cover, 32 climate, 128 climate in per cent)
    'let read=d=>{let L=[],R=[],N=[],hw=i=>(((d.plejdDevices.find(p=>p.deviceId==i)||{}).firmware||{}).notes||"").split(" ")[0],by=o=>(a,b)=>a.name.localeCompare(b.name);' +
    'key=d.plejdMesh.cryptoKey.replace(/-/g,"").toLowerCase();nodes=d.devices.filter(x=>x.traits&49||/^EXT-01/.test(hw(x.deviceId))).map(x=>x.deviceId.toLowerCase());' +
    'let room=x=>(d.rooms.find(r=>r.roomId==x.roomId)||{}).title||"";for(let o of d.outputSettings){let x=d.devices.find(x=>x.objectId==o.deviceParseId),a=(d.outputAddress[o.deviceId]||{})[o.output];if(!x||!a)continue;' +
    'let t=x.traits||0,y=x.outputType,k=o.colorTemperature,s=o.climateSettings||{},g=s.temperatureLimits||{},h=t&160||o.climateSettings?1:0,f=(d.plejdDevices.find(p=>p.deviceId==o.deviceId)||{}).isFellowshipFollower,' +
    'no=f?"follows another light":y=="COVERABLE"||t&16?"blinds are not supported":h?s.regulationMode=="PWM"||(t&160)==128?"thermostats without temperature control are not supported":"":y=="LIGHT"||y=="RELAY"||t&1?"":"nothing connected",' +
    'dim=!h&&y!="RELAY"&&!!(t&2),ct=h?[g.minUserInputTemperature||5,g.maxUserInputTemperature||35]:t&4&&k&&k.minTemperature<k.maxTemperature?[k.minTemperature,k.maxTemperature]:0;' +
    'L.push({a,f,no,dim,ct,h,o:x.objectId,r:x.roomId,id:x.deviceId.toLowerCase(),name:x.title||hw(o.deviceId)||"Unnamed",info:[hw(o.deviceId),room(x)].filter(Boolean).join(", "),m:[[a,h?4:dim|(ct?2:0)]]})}' +
    'for(let x of d.devices)if(!L.some(l=>l.o==x.objectId))N.push({name:x.title||hw(x.deviceId)||"Unnamed",info:room(x),no:"no output to control"});' +
    'for(let r of d.rooms){let a=(d.roomAddress||{})[r.roomId],l=L.filter(x=>x.r==r.roomId&&!x.h),m=l.filter(x=>!x.no),c=m.filter(x=>x.ct);if(!a||!m.length)continue;' +
    'let lo=Math.max(...c.map(x=>x.ct[0])),hi=Math.min(...c.map(x=>x.ct[1]));' +
    'R.push({a,name:r.title,info:m.map(x=>x.name).join(", "),no:l.some(x=>x.no&&!x.f)?"has devices that are not supported":"",dim:m.some(x=>x.dim),ct:c.length&&lo<hi?[lo,hi]:0,id:m[0].id,m:m.flatMap(x=>x.m)})}' +
    'L.sort(by());return[R.sort(by()),L.filter(x=>!x.h),L.filter(x=>x.h),N.sort(by())]};';
}, function () {   // choosing
  return 'let P=[],B,n,X,Z;' +
    // with a wrong time zone the Shelly would set the Plejd clock wrong; one without a zone uses the browser's. Checked again when the user comes back
    'let tzone=async()=>{try{let s=((await rpc("Sys.GetConfig",{})).location||{}).tz,b=Intl.DateTimeFormat().resolvedOptions().timeZone,w=z=>[0,6].map(m=>new Date(2027,m,1).toLocaleString("sv",{timeZone:z})).join(),x=!!s;' +
    'try{x=x&&w(s)!=w(b)}catch(e){}Z.hidden=!x;Z.textContent=x?"The time zone of this Shelly is "+s+", but this browser is in "+b+". If the Shelly is wrong, the Plejd clock will be wrong too: correct it before saving. ":"";' +
    'if(x)el(Z,"a",{href:"/",target:"_blank",textContent:"Open the Shelly settings"})}catch(e){}};' +
    'let list=d=>{let c=$("c"),[R,L,H,N]=read(d);c.textContent="";say("Choose what this Shelly controls.");' +
    'for(let[h,g]of[["Rooms",R],["Lights and relays",L],["Thermostats",H],["Other devices",N]])if(g.length){el(c,"h3",{textContent:h});g.forEach(x=>row(c,x))}' +
    'el(c,"h3",{textContent:"Clock"});X=["Without internet: take the time from Plejd","With internet: set the Plejd clock"].map((t,i)=>{let l=el(c,"label",{}),e=el(l,"input",{type:"checkbox",checked:!!(cur.y&i+1)});l.append(" "+t);return e});' +
    'Z=el(c,"p",{className:"w",role:"alert",hidden:true});tzone();onfocus=tzone;n=el(c,"p",{});B=el(c,"button",{textContent:"Save",onclick:save});count()};' +
    'let row=(c,x)=>{let o=cur.t.find(t=>t[0]==x.a),l=el(c,"label",{});x.b=el(l,"input",{type:"checkbox",disabled:!!x.no,checked:!!o&&!x.no,onchange:count});l.append(" "+x.name+" ");' +
    'el(l,"small",{textContent:[x.info,x.no].filter(Boolean).join(" - ")});if(x.no)return;x.s=el(c,"div",{className:"s"});P.push(x);' +
    'x.c=[["dim","Brightness",3],["ct",x.h?"Setpoint":"Colour",4],["h","Temperature",5],["h","Heating now",6]].map(([k,t,i])=>{if(!x[k])return;let q=el(x.s,"label",{}),e=el(q,"input",{type:"checkbox",checked:o?!!o[i]:true,onchange:count});q.append(" "+t);return e})};' +
    'let uses=x=>[1,...x.c.map(e=>e&&e.checked?1:0)].slice(0,x.h?5:3),used=()=>P.filter(x=>x.b.checked).flatMap(uses).reduce((a,b)=>a+b,0);' +
    'let count=()=>{for(let x of P)x.s.hidden=!x.b.checked||!x.c.some(Boolean);let u=used();n.textContent="Controls: "+u+" of "+free+(u>free?". Too many: leave something out.":". Each switch and slider takes one.");B.disabled=u>free};';
}, function () {   // saving
  return 'let K=["boolean","number","number","number","boolean"],del=k=>rpc("Virtual.Delete",{key:k}).catch(()=>0);' +
    'let save=run(async()=>{let made=[],t=[],u=used(),sel=P.filter(x=>x.b.checked);B.disabled=true;say("Saving...");try{await post("hold");' +
    // controls that stay keep their ids, so scenes and actions that use them go on working
    'for(let x of sel){let o=cur.t.find(o=>o[0]==x.a)||[];x.i=uses(x).map((w,i)=>w?o[i+2]||-1:0)}' +
    'let keep=sel.flatMap(x=>x.i.map((id,i)=>K[i]+":"+id));for(let o of cur.t)for(let i=0;i<5;i++){let k=K[i]+":"+o[i+2];if(o[i+2]&&!keep.includes(k))await del(k)}' +
    'let g=cur.g;if(g&&(!u||u>=free)){await del("group:"+g);g=0}' +
    'let make=async(k,c)=>{let i=(await rpc("Virtual.Add",{type:k,config:c})).id;made.push(k+":"+i);return i};' +
    'for(let x of sel){let nm=x.name.slice(0,40),sl=(t,a,b,v,un,st)=>({name:nm+" "+t,min:a,max:b,default_value:Math.min(b,Math.max(a,v)),meta:{ui:{view:"slider",unit:un,step:st}}}),' +
    'C=[{name:nm,meta:{ui:{view:"toggle"}}},sl("brightness",1,100,100,"%",1),x.ct&&sl(x.h?"setpoint":"colour",x.ct[0],x.ct[1],x.h?21:2700,x.h?"\\u00b0C":"K",x.h?1:50),' +
    '{name:nm+" temperature",min:-10,max:53,meta:{ui:{view:"label",unit:"\\u00b0C"}}},{name:nm+" heating",meta:{ui:{view:"label",titles:["Idle","Heating"]}}}];' +
    'for(let i=0;i<5;i++)if(x.i[i]){if(x.i[i]>0){let ok=await rpc(K[i][0].toUpperCase()+K[i].slice(1)+".SetConfig",{id:x.i[i],config:C[i]}).catch(()=>0);if(ok)continue;await del(K[i]+":"+x.i[i])}x.i[i]=await make(K[i],C[i])}' +
    't.push([x.a,x.m,...x.i])}' +
    'if(u&&u<free){if(!g)g=await make("group",{name:"Plejd"});let v=[cur.v].filter(Boolean);for(let x of t)for(let i=0;i<5;i++)if(x[i+2])v.push(K[i]+":"+x[i+2]);await rpc("Group.Set",{id:g,value:v})}' +
    'let near=sel.map(x=>x.id);nodes=[...new Set(near.concat(nodes))].slice(0,80);' +
    'await post("save",JSON.stringify({key,nodes:nodes.join(""),cfg:{g,t,c:clk,y:X.reduce((a,e,i)=>e.checked?a+i+1:a,0),z:-60*Math.max(...[0,6].map(m=>new Date(2027,m,1).getTimezoneOffset()))}}))}catch(e){for(let k of made)await del(k);await post("undo").catch(()=>0);B.disabled=false;throw e}' +
    '$("c").textContent="";if(!u)return say("Saved. This Shelly controls nothing now.");' +
    'for(let i=0;i<60;i++){let s=(await get("?s")).s;if(s=="Connected")return say("Done. This Shelly now controls what you chose.");say("Saved. "+s);await new Promise(r=>setTimeout(r,1000))}});start();';
}];
function keep(k, v) {   // storage drops too long values without an error
  Script.storage.setItem(k, v);
  if (Script.storage.getItem(k) !== v) throw new Error("Too much to store");
}
function save(b) {
  let d = JSON.parse(b || "{}") || {}, c = JSON.stringify(d.cfg);
  if (!d.key || !d.nodes || !d.cfg || d.key.length !== 32 || d.nodes.length % 12 !== 0 || !d.cfg.t) throw new Error("Bad setup data");
  if (c.length > 1000 || d.nodes.length > 1000) throw new Error("Too much chosen");
  if (d.key !== Script.storage.getItem("key")) Script.storage.removeItem("clock");   // another site
  keep("key", d.key); keep("nodes", d.nodes); keep("cfg", c);
}
function web(q, s) {
  let a = q.query || "", b = "", type = "application/json";
  s.code = 200;
  try {   // an error here would stop the whole script
    if (q.method === "POST") {
      b = "{}";
      if (a === "hold") { heldT = now(); drop(); }
      else if (a === "save" || a === "undo") { if (a === "save") save(q.body); load(); }
    }
    else if (a === "") { type = "text/html"; b = page(); }
    else if (a.length === 3 && a.indexOf("js") === 0 && a[2] >= "0" && a[2] <= "4") { type = "text/javascript"; b = JS[parseInt(a[2])](); }
    else b = JSON.stringify({ s: vTxt.getValue(), g: cfg ? cfg.g : 0, t: cfg ? cfg.t : [], y: sync });
  } catch (e) { s.code = 400; b = JSON.stringify({ error: e.message }); }
  s.headers = [["Content-Type", type + "; charset=utf-8"], ["Cache-Control", "no-store"]];
  s.body = b;
  s.send();
}

// --- start ---
function load() {   // take the stored setup into use
  let S = Script.storage, k = S.getItem("key"), old = key === null ? "" : b2h(key);
  drop();
  heldT = 0;
  nodes = S.getItem("nodes") || "";
  cfg = JSON.parse(S.getItem("cfg") || "null");
  if (k === null || cfg === null) return;
  for (let i = 0; i < cfg.t.length; i++) addTarget(cfg.t[i]);
  key = h2b(k);
  let c = JSON.parse(S.getItem("clock") || "null");
  tz = c ? c[0] : cfg.z === undefined ? null : cfg.z;
  delta = c ? c[1] : 0;
  sync = cfg.y === undefined ? 3 : cfg.y;
  clkA = cfg.c ? cfg.c.slice(0, 6) : [];
  for (let i = 0; i < M.length && clkA.length < 8; i++) if (clkA.indexOf(M[i].a) < 0) clkA.push(M[i].a);
  clkI = -1; clkT = 0; give = true; gift = null; gaveT = -600;
  if (st === 2 && old === k && L.length > 0) { round(false); return; }   // the connection can stay
  if (st !== 0) lost("Connecting");
  addr = ""; hOf = ""; fails = 0; nextTry = now() + 1;
  if (L.length > 0) txt("Connecting");
}
function where() {
  let w = Shelly.getComponentStatus("wifi"), e = Shelly.getComponentStatus("eth");
  return "http://" + ((w && w.sta_ip) || (e && e.ip) || "192.168.33.1") + "/script/" + Script.id + "/plejd";
}
function tick() {
  let t = now();
  if (t - clkB >= CFG.beaconS) { clkB = t; if (!netTime() && sync & 1 && clkOk && tz !== null) try { beacon(); } catch (e) { } }
  if (heldT !== 0) { if (t - heldT > 60) load(); }   // the page was closed halfway
  else if (L.length === 0) txt("Set up: " + where());
  else if (st === 2 && busy && t - busyT > 20) lost("No answer from Plejd");
  else if (st === 2) next();
  else if (st === 0 && t >= nextTry) { if (addr === "") scan(); else connect(); }
  else if (st === 3 && t - connT > (best === "" ? CFG.scanS : 3)) found();
  else if (st === 1 && t - connT > CFG.connS) lost("No answer from Plejd");
}
HTTPServer.registerEndpoint("plejd", web);
if (typeof AES === "undefined") txt("This firmware has no AES");
else { load(); Timer.set(500, true, tick); }
