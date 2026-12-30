# Shelly scripts

Scripts that run on Shelly devices themselves, without a separate server or home automation system.

| Script | What it does | Guide |
|---|---|---|
| [`plejd_cloud.js`](plejd_cloud.js) | Controls Plejd lights, rooms and thermostats over Bluetooth, without a Plejd gateway. Also keeps the clocks of the Shelly and Plejd right. | [plejd_cloud.md](plejd_cloud.md) |
| [`ble_clock.js`](ble_clock.js) | Sets the clock of a Shelly without internet from the time beacon that other Shellys send over Bluetooth. | [ble_clock.md](ble_clock.md) |

## Which devices

| Script | Firmware | Tested on |
|---|---|---|
| `plejd_cloud.js` | must have `BLE.Client` and `AES` for scripts; tested with 2.3.0-beta1 | Gen3: Dimmer Gen3<br>Gen4: 1 Gen4, 1 Mini Gen4<br>Pro: Pro 2 |
| `ble_clock.js` | 2.0.0 or later (Gen3, Gen4 and Pro); tested with 2.3.0-beta1 | Gen4: 1 Gen4 |

`plejd_cloud.js` does not work on Shelly Pill with 2.3.0-beta1, because scripts have no `AES` there.

## Installation

1. Open the Shelly's web interface and go to **Scripts**.
2. Add a new script, paste in the contents of the file and save it.
3. Set it to run on startup and start it.

`ble_clock.js` is then ready. `plejd_cloud.js` shows the address of its setup page in the component
**Plejd status**: sign in there with your Plejd account and choose what the Shelly controls.

## Using them together without internet

The scripts were made to work together, for example in a cabin without a permanent internet
connection:

```
Plejd device with      Bluetooth     Shelly with       time beacon     other Shellys with
a clock battery     ------------->   plejd_cloud.js  ------------->    ble_clock.js
```

One Shelly takes the time from Plejd and passes it on to the others. When the internet is available,
the time goes the other way: the Shelly gets network time and sets the clocks of the Plejd devices.

## Problems and suggestions

Open an [issue](https://github.com/Teme-V/shelly-scripts/issues) and include the Shelly model, the
firmware version and the lines that the script wrote in the log. For `plejd_cloud.js` add the text in
**Plejd status** and the Plejd models. Never post your Plejd password or the key of your site.

## See also

[Shelly-pill-AC-control](https://github.com/Teme-V/Shelly-pill-AC-control): heat pump and air
conditioner control with a Shelly Pill.

## License and credits

Licensed under the [Apache License 2.0](LICENSE).

The Plejd protocol is based on the work in [pyplejd](https://github.com/thomasloven/pyplejd) and
[hass-plejd](https://github.com/thomasloven/hass-plejd) by Thomas Lovén (MIT). `plejd_cloud.js` is not
a Plejd product, and Plejd does not support it.
