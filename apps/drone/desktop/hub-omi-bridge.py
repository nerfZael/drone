#!/usr/bin/env python3
"""Publishes an Omi wearable's microphone as a PipeWire source other apps can record from.

Omi devices send Opus (or PCM / mu-law) frames over a vendor GATT service rather than a
Bluetooth audio profile, so the system never lists them as a microphone. This helper
subscribes to that service through BlueZ, decodes the frames, and plays a steady real-time
16 kHz stream (silence while the device sends nothing) into a pw-cat node of class
Audio/Source.

Usage: hub-omi-bridge.py <source node name> <source description> [device address]

Each press of the Omi's button pauses the stream (silence) or resumes it; the Omi buzzes once
(300 ms) for pause and twice briefly for resume. The desktop app can send `pause` or `resume`
lines on stdin too.

Status goes to stdout as one JSON object per line. The helper exits when stdin closes, and
pw-cat dies with it, so the source cannot outlive the desktop app.
"""
import argparse
import ctypes
import ctypes.util
import fcntl
import json
import os
import signal
import struct
import subprocess
import sys
import time

import dbus
import dbus.mainloop.glib
from gi.repository import GLib

AUDIO_SERVICE = '19b10000-e8f2-537e-4f6c-d104768a1214'
AUDIO_DATA = '19b10001-e8f2-537e-4f6c-d104768a1214'
AUDIO_CODEC = '19b10002-e8f2-537e-4f6c-d104768a1214'
CHARGING = '19b10013-e8f2-537e-4f6c-d104768a1214'
BUTTON = '23ba7925-0000-1000-7450-346eac492e92'
BATTERY = '00002a19-0000-1000-8000-00805f9b34fb'
# Writing 1, 2 or 3 buzzes the Omi for 100, 300 or 500 ms.
HAPTIC = 'cab1ab96-2ea5-4f4d-bb56-874b72cfc984'
BUZZ_SHORT = 1
BUZZ_LONG = 2
MODEL = '00002a24-0000-1000-8000-00805f9b34fb'
FIRMWARE = '00002a26-0000-1000-8000-00805f9b34fb'

RATE = 16000
BYTES_PER_SECOND = RATE * 2
# Bluetooth delivers frames in bursts; keep this much queued before trimming the oldest.
MAX_QUEUED_SECONDS = 0.5
# 20 ms of audio, well under PIPE_BUF.
PIECE_BYTES = 640
BUTTON_EVENTS = {1: 'tap', 2: 'double-tap', 3: 'long-press', 4: 'press', 5: 'release'}
RETRY_SECONDS = 5


def emit(message):
    try:
        sys.stdout.write(json.dumps({**message, 'at': int(time.time() * 1000)}) + '\n')
        sys.stdout.flush()
    except (BrokenPipeError, ValueError):
        loop.quit()


def die_with_parent():
    # PR_SET_PDEATHSIG: pw-cat gets SIGTERM if this helper dies without cleaning up.
    ctypes.CDLL(None).prctl(1, signal.SIGTERM)


def start_source(name, description):
    """A pw-cat playback stream classed as a source; it reads WAV, so send an open-ended header."""
    child = subprocess.Popen(
        ['pw-cat', '--playback', '--target', '0', '--latency', '40ms', '-P',
         '{ media.class=Audio/Source node.name=%s node.description="%s" }' % (name, description.replace('"', "'")), '-'],
        stdin=subprocess.PIPE, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, preexec_fn=die_with_parent)
    header = (b'RIFF' + struct.pack('<I', 0xFFFFFFFF) + b'WAVEfmt '
              + struct.pack('<IHHIIHH', 16, 1, 1, RATE, BYTES_PER_SECOND, 2, 16)
              + b'data' + struct.pack('<I', 0xFFFFFFFF))
    child.stdin.write(header)
    child.stdin.flush()
    # pw-cat stops reading while nothing records from the source. A small non-blocking pipe
    # drops that unheard audio instead of stalling this loop, and keeps the backlog a new
    # recorder hears to about 0.1 s.
    fd = child.stdin.fileno()
    fcntl.fcntl(fd, fcntl.F_SETFL, fcntl.fcntl(fd, fcntl.F_GETFL) | os.O_NONBLOCK)
    try:
        fcntl.fcntl(fd, getattr(fcntl, 'F_SETPIPE_SZ', 1031), 4096)
    except OSError:
        pass
    return child


class Decoder:
    """Turns one reassembled audio frame into PCM for the codec the device reports."""

    def __init__(self, codec):
        self.codec = codec
        self.opus = None
        if codec in (20, 21):
            name = ctypes.util.find_library('opus') or 'libopus.so.0'
            self.lib = ctypes.CDLL(name)
            self.lib.opus_decoder_create.restype = ctypes.c_void_p
            error = ctypes.c_int()
            self.opus = self.lib.opus_decoder_create(RATE, 1, ctypes.byref(error))
            if error.value != 0 or not self.opus:
                raise RuntimeError(f'Opus decoder failed to start ({error.value}).')
            self.lib.opus_decoder_destroy.argtypes = [ctypes.c_void_p]
            self.lib.opus_decoder_destroy.restype = None
            self.pcm = (ctypes.c_int16 * 5760)()
        elif codec not in (0, 1, 10, 11):
            raise RuntimeError(f'Unsupported Omi audio codec {codec}.')

    def decode(self, frame):
        if self.opus:
            samples = self.lib.opus_decode(ctypes.c_void_p(self.opus), frame, len(frame), self.pcm, 5760, 0)
            return bytes(self.pcm)[: samples * 2] if samples > 0 else b''
        if self.codec in (10, 11):
            return mulaw_to_pcm(frame)
        return frame

    def close(self):
        if self.opus:
            self.lib.opus_decoder_destroy(self.opus)
            self.opus = None

    def resample_factor(self):
        # Codecs 1 and 11 are 8 kHz; the output stream is always 16 kHz.
        return 2 if self.codec in (1, 11) else 1


def mulaw_to_pcm(frame):
    out = bytearray()
    for byte in frame:
        byte = ~byte & 0xFF
        magnitude = ((byte & 0x0F) << 3) + 0x84
        magnitude <<= (byte & 0x70) >> 4
        value = (magnitude - 0x84) if not byte & 0x80 else (0x84 - magnitude)
        out += struct.pack('<h', max(-32768, min(32767, value)))
    return bytes(out)


def upsample(pcm, factor):
    if factor == 1:
        return pcm
    samples = struct.unpack(f'<{len(pcm) // 2}h', pcm)
    return struct.pack(f'<{len(samples) * factor}h', *(s for s in samples for _ in range(factor)))


def is_omi(name, uuids):
    """Matches the audio service, or the names "Omi" and "Omi DevKit 2" but not "Omid's phone"."""
    return AUDIO_SERVICE in uuids or name.lower().split(' ')[0] == 'omi'


class PressDetector:
    """One press per physical press.

    The firmware reports "tap" only under 300 ms and follows it with "release"; a longer press
    sends only "release", and a tap's release can go missing.
    """

    def __init__(self):
        self.tapped_at = None

    def press(self, event, now):
        """The kind of press this event completes, or None."""
        if event in ('tap', 'double-tap'):
            self.tapped_at = now
            return event
        if event != 'release':
            return None
        belongs_to_tap = self.tapped_at is not None and now - self.tapped_at < 1.0
        self.tapped_at = None
        return None if belongs_to_tap else 'press'


class Bridge:
    def __init__(self, bus, address, output):
        self.bus = bus
        self.output = output
        self.address = address.upper() if address else None
        self.device_path = None
        self.chars = {}
        self.decoder = None
        self.frame = bytearray()
        self.frame_at = 0.0
        self.queue = bytearray()
        self.started = time.monotonic()
        self.written = 0
        self.last_audio = 0.0
        self.level_sum = 0.0
        self.level_count = 0
        self.level_peak = 0
        self.connecting = False
        self.state = None
        self.info = {}
        self.paused = False
        self.presses = PressDetector()
        bus.watch_name_owner('org.bluez', self.on_bluez_owner)
        bus.add_signal_receiver(self.on_properties, dbus_interface='org.freedesktop.DBus.Properties',
                                signal_name='PropertiesChanged', path_keyword='path')

    # --- Discovery and connection ---

    def objects(self):
        manager = dbus.Interface(self.bus.get_object('org.bluez', '/'), 'org.freedesktop.DBus.ObjectManager')
        return manager.GetManagedObjects()

    def on_bluez_owner(self, owner):
        # A stopped or restarted Bluetooth service forgets our subscriptions without a signal.
        if not owner:
            self.connecting = False
            if self.chars:
                self.detach()

    def find_device(self, objects):
        found = []
        for path, interfaces in objects.items():
            device = interfaces.get('org.bluez.Device1')
            if not device:
                continue
            address = str(device.get('Address', '')).upper()
            uuids = [str(uuid).lower() for uuid in device.get('UUIDs', [])]
            name = str(device.get('Name', device.get('Alias', '')))
            if self.address and address != self.address:
                continue
            if not self.address and not is_omi(name, uuids):
                continue
            found.append((bool(device.get('Connected')), bool(device.get('Paired')), str(path), address, name))
        # Prefer a connected device, then a paired one.
        found.sort(key=lambda item: (not item[0], not item[1]))
        return found[0] if found else None

    def set_state(self, state, **extra):
        self.state = state
        emit({'type': 'status', 'state': state, **self.info, **extra})

    def tick_connection(self):
        if self.connecting or self.chars:
            return True
        try:
            objects = self.objects()
        except dbus.DBusException as error:
            self.set_state('no-bluetooth', error=error.get_dbus_message() or str(error))
            return True
        if not any('org.bluez.Adapter1' in interfaces for interfaces in objects.values()):
            self.set_state('no-bluetooth', error='No Bluetooth adapter found.')
            return True
        device = self.find_device(objects)
        if not device:
            self.set_state('not-found')
            return True
        connected, paired, path, address, name = device
        self.device_path = path
        self.info = {'address': address, 'name': name, 'paired': paired}
        resolved = bool(objects[path]['org.bluez.Device1'].get('ServicesResolved'))
        if connected and resolved:
            self.attach(objects)
            return True
        self.connecting = True
        self.set_state('connecting')
        device_iface = dbus.Interface(self.bus.get_object('org.bluez', path), 'org.bluez.Device1')

        def done():
            self.connecting = False
            GLib.timeout_add(500, self.attach_when_resolved)

        def failed(error):
            self.connecting = False
            self.set_state('disconnected', error=error.get_dbus_message() or str(error))

        device_iface.Connect(reply_handler=done, error_handler=failed, timeout=30)
        return True

    def attach_when_resolved(self):
        try:
            objects = self.objects()
        except dbus.DBusException:
            return False
        device = objects.get(dbus.ObjectPath(self.device_path), {}).get('org.bluez.Device1', {})
        if device.get('Connected') and device.get('ServicesResolved'):
            self.attach(objects)
        return False

    def attach(self, objects):
        if self.chars:
            return
        prefix = self.device_path + '/'
        chars = {}
        for path, interfaces in objects.items():
            char = interfaces.get('org.bluez.GattCharacteristic1')
            if char and str(path).startswith(prefix):
                chars[str(char['UUID']).lower()] = str(path)
        if AUDIO_DATA not in chars or AUDIO_CODEC not in chars:
            self.set_state('unsupported', error='This device has no Omi audio service.')
            return
        try:
            codec = int(self.read(chars[AUDIO_CODEC])[0])
        except (dbus.DBusException, IndexError) as error:
            # The link dropped while connecting; the next connection tick tries again.
            self.set_state('disconnected', error=str(error))
            return
        try:
            self.decoder = Decoder(codec)
        except Exception as error:  # noqa: BLE001 - reported to the user as-is
            self.set_state('unsupported', error=str(error))
            return
        self.chars = chars
        self.info.update({
            'model': self.read_text(MODEL), 'firmware': self.read_text(FIRMWARE), 'codec': codec,
            'battery': self.read_number(BATTERY), 'charging': self.read_number(CHARGING),
        })
        if self.info['charging'] is not None:
            self.info['charging'] = bool(self.info['charging'])
        for uuid in (AUDIO_DATA, BUTTON, BATTERY, CHARGING):
            if uuid in chars:
                iface = dbus.Interface(self.bus.get_object('org.bluez', chars[uuid]), 'org.bluez.GattCharacteristic1')
                iface.StartNotify(reply_handler=lambda: None, error_handler=lambda error: None)
        self.set_state('connected')

    def detach(self, error=None):
        self.chars = {}
        if self.decoder:
            self.decoder.close()
        self.decoder = None
        self.frame = bytearray()
        self.set_state('disconnected', **({'error': error} if error else {}))

    def read(self, path):
        iface = dbus.Interface(self.bus.get_object('org.bluez', path), 'org.bluez.GattCharacteristic1')
        return bytes(iface.ReadValue({}))

    def read_text(self, uuid):
        try:
            return self.read(self.chars[uuid]).decode('utf-8', 'replace').strip('\x00') if uuid in self.chars else None
        except dbus.DBusException:
            return None

    def read_number(self, uuid):
        try:
            value = self.read(self.chars[uuid]) if uuid in self.chars else b''
            return value[0] if value else None
        except dbus.DBusException:
            return None

    # --- Notifications ---

    def on_properties(self, interface, changed, _invalidated, path=None):
        if interface == 'org.bluez.Device1' and path == self.device_path and 'Connected' in changed:
            if not changed['Connected'] and (self.chars or self.state == 'connected'):
                self.detach()
            return
        if interface != 'org.bluez.GattCharacteristic1' or 'Value' not in changed or not self.chars:
            return
        value = bytes(changed['Value'])
        if path == self.chars.get(AUDIO_DATA):
            self.on_audio(value)
        elif path == self.chars.get(BUTTON) and len(value) >= 4:
            event = BUTTON_EVENTS.get(struct.unpack('<i', value[:4])[0])
            press = self.presses.press(event, time.monotonic())
            if press:
                emit({'type': 'button', 'event': press})
                self.set_paused(not self.paused)
        elif path == self.chars.get(BATTERY) and value:
            self.info['battery'] = value[0]
            self.set_state(self.state)
        elif path == self.chars.get(CHARGING) and value:
            self.info['charging'] = bool(value[0])
            self.set_state(self.state)

    def on_audio(self, packet):
        # Header: 2-byte packet counter, then the piece index within one frame (0 starts a frame).
        if len(packet) <= 3:
            return
        if packet[2] == 0:
            self.flush_frame()
        self.frame += packet[3:]
        self.frame_at = time.monotonic()

    def set_paused(self, paused):
        if paused == self.paused:
            return
        self.paused = paused
        self.queue = bytearray()
        emit({'type': 'paused', 'paused': paused})
        if paused:
            self.buzz(BUZZ_LONG)
        else:
            # Two pulses: a single 100 ms buzz is easy to miss.
            self.buzz(BUZZ_SHORT)
            GLib.timeout_add(250, self.second_pulse)

    def second_pulse(self):
        if not self.paused:
            self.buzz(BUZZ_SHORT)
        return False

    def buzz(self, value):
        if HAPTIC not in self.chars:
            return
        iface = dbus.Interface(self.bus.get_object('org.bluez', self.chars[HAPTIC]), 'org.bluez.GattCharacteristic1')
        iface.WriteValue(dbus.Array([dbus.Byte(value)], signature='y'), {},
                         reply_handler=lambda: None,
                         error_handler=lambda error: print(f'Omi buzz failed: {error}', file=sys.stderr))

    def flush_frame(self):
        # While paused, audio is dropped here, before it can reach the source or the meter.
        if not self.frame or not self.decoder or self.paused:
            self.frame = bytearray()
            return
        pcm = upsample(self.decoder.decode(bytes(self.frame)), self.decoder.resample_factor())
        self.frame = bytearray()
        if not pcm:
            return
        self.last_audio = time.monotonic()
        samples = struct.unpack(f'<{len(pcm) // 2}h', pcm)
        self.level_sum += sum(s * s for s in samples)
        self.level_count += len(samples)
        self.level_peak = max(self.level_peak, max(abs(s) for s in samples))
        self.queue += pcm
        excess = len(self.queue) - int(MAX_QUEUED_SECONDS * BYTES_PER_SECOND)
        if excess > 0:
            del self.queue[: excess + (excess & 1)]

    # --- Output ---

    def tick_output(self):
        now = time.monotonic()
        # A frame split over packets is complete once nothing follows it for a moment.
        if self.frame and now - self.frame_at > 0.04:
            self.flush_frame()
        due = int((now - self.started) * BYTES_PER_SECOND) & ~1
        missing = due - self.written
        if missing <= 0:
            return True
        chunk = bytes(self.queue[:missing])
        del self.queue[:missing]
        chunk += b'\x00' * (missing - len(chunk))
        # Pieces under PIPE_BUF are written whole or not at all, so samples never split.
        for start in range(0, len(chunk), PIECE_BYTES):
            try:
                os.write(self.output, chunk[start:start + PIECE_BYTES])
            except BlockingIOError:
                pass
            except OSError:
                emit({'type': 'error', 'error': 'The PipeWire source stopped.'})
                loop.quit()
                return False
        self.written += missing
        return True

    def tick_level(self):
        if self.state == 'connected':
            hearing = time.monotonic() - self.last_audio < 1.0
            rms = (self.level_sum / self.level_count) ** 0.5 if self.level_count else 0.0
            emit({'type': 'level', 'hearing': hearing, 'rms': round(rms / 32768, 4), 'peak': round(self.level_peak / 32768, 4)})
        self.level_sum = 0.0
        self.level_count = 0
        self.level_peak = 0
        return True


def main():
    global loop
    parser = argparse.ArgumentParser()
    parser.add_argument('source_name')
    parser.add_argument('description')
    parser.add_argument('address', nargs='?')
    args = parser.parse_args()
    dbus.mainloop.glib.DBusGMainLoop(set_as_default=True)
    loop = GLib.MainLoop()
    try:
        bus = dbus.SystemBus()
    except dbus.DBusException as error:
        emit({'type': 'status', 'state': 'no-bluetooth', 'error': error.get_dbus_message() or str(error)})
        return 1
    try:
        source = start_source(args.source_name, args.description)
    except OSError as error:
        emit({'type': 'error', 'error': f'Could not start pw-cat: {error}. Install PipeWire tools (pipewire-bin).'})
        return 1
    bridge = Bridge(bus, args.address, source.stdin.fileno())
    GLib.io_add_watch(sys.stdin.fileno(), GLib.IO_IN | GLib.IO_HUP | GLib.IO_ERR,
                      lambda fd, _condition: read_commands(fd, bridge))
    GLib.timeout_add(20, bridge.tick_output)
    GLib.timeout_add(250, bridge.tick_level)
    GLib.timeout_add_seconds(RETRY_SECONDS, bridge.tick_connection)
    emit({'type': 'ready', 'source': args.source_name})
    bridge.tick_connection()
    try:
        loop.run()
    finally:
        # pw-cat keeps the source alive after its input ends, so stop it outright.
        source.terminate()
        try:
            source.wait(timeout=2)
        except subprocess.TimeoutExpired:
            source.kill()
    return 0


pending_input = b''


def read_commands(fd, bridge):
    global pending_input
    data = os.read(fd, 4096)
    if not data:
        loop.quit()
        return False
    pending_input += data
    *lines, pending_input = pending_input.split(b'\n')
    for line in lines:
        command = line.strip().decode('utf-8', 'replace')
        if command in ('pause', 'resume'):
            bridge.set_paused(command == 'pause')
    return True


if __name__ == '__main__':
    sys.exit(main())
