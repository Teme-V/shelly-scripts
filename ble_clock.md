# ble_clock.js: the time over Bluetooth for a Shelly without internet

Without internet a Shelly usually loses its clock in a power cut, and after that its schedules do not
run at the right time. This script sets the clock from the time beacon that other Shellys send over
Bluetooth. While the Shelly has network time, the script does nothing.

## Where the time comes from

* **Shellys with firmware 2.0.0 or later.** According to Shelly's documentation they send the beacon
  if a BLU device has been added to them or they are a Bluetooth gateway for the Shelly cloud.
* **A Shelly that runs [`plejd_cloud.js`](plejd_cloud.md).** When it has no network time, it takes the
  time from a Plejd device and sends the same beacon every 30 seconds.

```
Plejd device with      Bluetooth     Shelly with       time beacon     other Shellys with
a clock battery     ------------->   plejd_cloud.js  ------------->    ble_clock.js
```

The Shelly that runs `plejd_cloud.js` sets its own clock and does not need this script. According to
Shelly's documentation, BLU H&T Display ZB uses the beacon without any script.

## Requirements

* A mains powered Gen3, Gen4 or Pro Shelly with firmware 2.0.0 or later. Tested on Shelly 1 Gen4 with
  2.3.0-beta1.
* A Gen4 device must not be in Zigbee mode, because Bluetooth scanning is not available in it.
* The right time zone in the Shelly's own settings. The beacon also has a time zone, but the script
  does not use it.

## Setup

1. Add a new script, paste in the contents of [`ble_clock.js`](ble_clock.js) and save it.
2. Set it to run on startup and start it.

There is nothing else to set up. When the clock has been checked, the script writes a line in the log:

```
ble_clock: aa:bb:cc:dd:ee:ff, clock was not set
ble_clock: aa:bb:cc:dd:ee:ff, clock was off by 3.4 s
```

## How it works

* If the Shelly has no time at all, the first beacon sets the clock.
* A clock that is running is corrected only when two beacons agree and the clock is more than 2
  seconds off. One wrong beacon does not move it.
* After that the time is checked every 6 hours. If no beacon is heard in 5 minutes, the script pauses
  for 30 seconds and listens again.

Measured on a Shelly 1 Gen4 without Wi-Fi:

| Start | Clock set in | Error |
|---|---|---|
| No time, other Shellys nearby | 1.5 s | 0.6 s |
| 10 minutes slow, other Shellys nearby | 5 s | 0.2 s |
| No time, the time from a Plejd device through one other Shelly* | 26 s | 0.9 s |

\* Measured with an earlier version of the Plejd script.

## Settings

They are at the beginning of the script, in `CFG`.

| Setting | Default | Meaning |
|---|---|---|
| `only` | `""` | Trust only this sender, for example `"aa:bb:cc:dd:ee:ff"`. Empty means any Shelly. Copy the address from the log line above, in lower case. |
| `everyH` | `6` | How often the time is checked, in hours. |

## Security

The beacon is not signed. Anyone within Bluetooth range can send a wrong time. `only` makes that
harder but does not prevent it, because an address can be forged too. Do not use the script where a
wrong time would be dangerous.

## Beacon format

Manufacturer data with the identifier `0x0BA9`, numbers little-endian. Shelly's documentation gives
the identifier `0xFCD2`, but the devices send `0x0BA9`.

| Offset | Length | Meaning |
|---|---|---|
| 0 | 1 | `0x0d`, type of the block |
| 1 | 4 | UTC as a Unix timestamp |
| 5 | 4 | standard time zone, seconds from UTC |
| 9 | 4 | start of summer time this year |
| 13 | 4 | end of summer time this year |
| 17 | 4 | summer time shift in seconds |
