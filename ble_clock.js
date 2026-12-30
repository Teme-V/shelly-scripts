// BLE clock - sets the clock of a Shelly from the time beacon that other Shellys send (firmware 2.0.0 or later, or the
// script plejd_cloud). For a Shelly without internet. Does nothing while the clock gets network time.
// Beacon: manufacturer data 0x0BA9: 0d, then UTC as 4 bytes little-endian (then time zone and summer time, not used here:
// the time zone comes from this Shelly's own settings).

let CFG = {
  only: "",       // trust only this sender, "aa:bb:cc:dd:ee:ff"; empty = any Shelly. The beacon is not signed.
  everyH: 6       // how often the time is checked
};
let on = false, nextT = 0, t0 = 0;
let c1 = null;    // first beacon: [its time minus our uptime, uptime]

function up() { return Shelly.getUptimeMs() / 1000; }
function netTime() {
  let s = Shelly.getComponentStatus("sys"), w = Shelly.getComponentStatus("wifi"), e = Shelly.getComponentStatus("eth");
  return !!(s.last_sync_ts && s.unixtime && s.unixtime - s.last_sync_ts < 90000 && ((w && w.sta_ip) || (e && e.ip)));
}
function set(b, who) {
  let had = Shelly.getComponentStatus("sys").unixtime, t = b + up(), d = had ? Math.round((t - Date.now() / 1000) * 10) / 10 : null;
  if (d === null || Math.abs(d) > 2) Shelly.call("Sys.SetTime", { unixtime: Math.round(t * 1000) / 1000 });
  print("ble_clock: " + who + ", clock was " + (d === null ? "not set" : "off by " + d + " s"));
}
function onScan(e, r) {
  if (!on || e !== BLE.Scanner.SCAN_RESULT || (CFG.only !== "" && r.addr !== CFG.only)) return;
  let a = r.advData, i = a.indexOf("\xff\xa9\x0b\x0d");
  if (i < 0 || a.length < i + 8) return;
  let v = 0;
  for (let k = 7; k > 3; k--) v = v * 256 + a.charCodeAt(i + k);
  if (v < 1790000000) return;                // the sender does not know the time
  let t = up(), b = v + 0.5 - t;
  if (c1 === null || Math.abs(b - c1[0]) > 6) {   // a missing clock is set at once, a running one only after a second opinion
    c1 = [b, t];
    if (!Shelly.getComponentStatus("sys").unixtime) set(b, r.addr);
    return;
  }
  if (t - c1[1] < 4) return;                 // the same beacon again
  set(Math.max(b, c1[0]), r.addr);           // the time in a beacon stands still for the 3 s it is sent: the later one is closer
  BLE.Scanner.stop(); on = false; c1 = null; nextT = t + CFG.everyH * 3600;
}
function tick() {
  let t = up();
  if (on && (netTime() || t - t0 > 300)) { BLE.Scanner.stop(); on = false; c1 = null; nextT = t + (netTime() ? 60 : 30); }
  else if (!on && t >= nextT) {
    if (netTime()) { nextT = t + 60; return; }
    t0 = t;
    on = BLE.Scanner.start({ duration_ms: -1, active: false, interval_ms: 100, window_ms: 33, filters: [{ manufacturerData: { companyIdentifier: 0x0BA9 } }] }, onScan) !== null;
  }
}
Timer.set(1000, true, tick);
