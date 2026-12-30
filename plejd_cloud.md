# plejd_cloud.js: Plejd lights and thermostats from a Shelly

Controls Plejd lights, rooms and TRM-01 thermostats directly from a Shelly over Bluetooth. It needs
no Plejd gateway, Home Assistant or other server. The script can also keep the clocks of the Shelly
and the Plejd devices right, with or without internet.

You choose what to control on a setup page that the script serves from the Shelly. The internet is
needed only for that: afterwards everything works over Bluetooth.

## Requirements

* **A Shelly whose firmware has both `BLE.Client` and `AES` for scripts.** Tested with firmware
  **2.3.0-beta1** on these devices:

  | Generation | Shelly | Result |
  |---|---|---|
  | Gen3 | Dimmer Gen3 | works |
  | Gen4 | 1 Gen4, 1 Mini Gen4 | works |
  | Pro | Pro 2 | works |
  | Gen3 | Pill | does not work: scripts had no `AES` in this version |

* A Gen4 device must not be in Zigbee mode, because Bluetooth scanning is not available in it.
* A mains powered Plejd device within Bluetooth range. One is enough: the Plejd mesh carries the
  commands to the others.
* A Plejd account with access to the site, and a browser with internet for the setup.

## Setup

1. In the Shelly's web interface check that the time zone is right.
2. Add a new script, paste in the contents of [`plejd_cloud.js`](plejd_cloud.js) and save it. Set it
   to run on startup and start it.
3. Open the address shown in the new component **Plejd status**. It has the form
   `http://<Shelly's address>/script/<script id>/plejd`.
4. Sign in with your Plejd account and choose the lights, rooms and thermostats.
5. Save. The page creates the controls and tells you when the Shelly is connected to Plejd.

To change the choice, open the same page and sign in again. Controls that stay in the choice keep
their ids, so scenes and actions that use them keep working.

## Controls

| Target | Controls |
|---|---|
| Light | on/off, brightness, colour temperature (if the light has them) |
| Relay | on/off |
| Room | the same as for a light; one command to every light in the room |
| Thermostat (TRM-01) | on/off, setpoint, measured temperature, heating now |

Everything except on/off can be left out on the setup page. A Shelly has room for ten virtual
components and the status text takes one, so there is room for **at most nine controls**: for
example three lights with brightness and colour, or nine plain switches. The page counts them for
you. If there is space left, the controls are also collected into a group called "Plejd".

The controls are ordinary Shelly virtual components, so they can be used in scenes and actions and
through RPC. For example, this address switches a light on when its on/off control has the id 201:

```
http://127.0.0.1/rpc/Boolean.Set?id=201&value=true
```

Use `127.0.0.1` in an action of the same Shelly, and the Shelly's own address from elsewhere. The
script does not touch the Shelly's own relays or light outputs.

Changes made with Plejd's own buttons or app show up in the controls within seconds, at the latest
in about half a minute.

## Clock

The setup page has two options. Both are on by default.

* **Without internet: take the time from Plejd.** When the Shelly has no network time, it reads the
  time from a Plejd device and sets its own clock. It also sends the time on as the Shelly time
  beacon every 30 seconds. Other Shellys can use it with [`ble_clock.js`](ble_clock.md).
* **With internet: set the Plejd clock.** When the Shelly has network time, it sets the clocks of the
  Plejd devices at startup, when the internet comes back and if they are more than a minute off.

After a power cut only Plejd devices with a clock battery still know the time. According to Plejd
these include EXT-01 and CCL-01. The setup page finds them by model.

**The time zone of the Shelly must be right**, because Plejd uses local time. The setup page warns if
the Shelly and the browser are in different time zones. Without network time the change to summer
time follows the EU rule.

If Home Assistant controls the same site, see
[pyplejd issue 40](https://github.com/thomasloven/pyplejd/issues/40): version 0.22.5 sets the Plejd
clocks to UTC+1 in every time zone. The second option above corrects them.

## Status messages

| Plejd status | Meaning |
|---|---|
| `Set up: http://…` | Nothing has been chosen yet. Open the address. |
| `Connecting` | Looking for a Plejd device. This normally takes 10–30 seconds. |
| `Connected` | Ready. |
| `No Plejd device in range` | No free Plejd device of the chosen site was found. Move the Shelly closer, or see "Several Shellys". |
| `No connection`, `Connection lost`, `No answer from Plejd` | The script tries again by itself. |
| `Key rejected, sign in again: http://…` | Plejd did not accept the stored key. Sign in on the setup page and save. |
| `Bluetooth search did not start` | Check that a Gen4 device is not in Zigbee mode. |
| `This firmware has no AES` | The firmware is not suitable, see "Requirements". |

A command given while the connection is down is sent when it comes back, if that happens within 30
seconds. After that it is dropped.

## Several Shellys

Several Shellys can control the same Plejd site; four at the same time have been tested. Each of them
keeps one Bluetooth connection to a mains powered Plejd device, and that device is then not free for
others. Count one device for every Shelly and one for Home Assistant. If all of them are taken, the
Plejd app may not be able to connect either.

Sign in separately on the page of each Shelly.

## Limits

* Blinds, Plejd scenes and thermostats without temperature control (percentage control) are not
  supported. The page lists them with the reason, but they cannot be chosen. A room that contains an
  unsupported output cannot be chosen as a whole.
* The thermostat setpoint moves in steps of 1 °C. A setpoint of 21.5 °C made elsewhere is shown as 22.
* The script uses most of the memory that a Shelly has for scripts (at most about 22 kB of 25 kB), so
  do not run other large scripts on the same device.

## Password and key

* The Plejd password goes from the browser straight to Plejd over HTTPS. It never comes to the Shelly.
* The page itself comes from the Shelly over plain HTTP, so sign in on a network that you trust.
* The Shelly stores the key of the Plejd site, the addresses of its devices and your choice. Anyone
  who has the key can control the site within Bluetooth range.
* Without a password on the Shelly, anyone on the same network can change the choice and get at the
  stored data. The setup page has not been tested on a Shelly that has a password.

## Updating and removing

* **Updating:** replace the code of the script and start it again. The sign-in, choice and controls
  are kept.
* **Removing:** first save an empty choice on the setup page, which removes the controls. Then delete
  the script.

## Tested Plejd devices

| Device | Tested |
|---|---|
| DWN-01, DWN-02 | on/off, brightness, colour temperature, clock |
| CCL-01 | on/off, clock |
| TRM-01 | on/off, setpoint, temperature, heating now |
| EXT-01 | clock |

Relays and other dimmers have been tested only in a simulator. If you try one, please open an issue
and tell how it went.

## Credits

The Plejd protocol is based on the work in [pyplejd](https://github.com/thomasloven/pyplejd) and
[hass-plejd](https://github.com/thomasloven/hass-plejd) by Thomas Lovén (MIT). This is not a Plejd
product, and Plejd does not support it.
