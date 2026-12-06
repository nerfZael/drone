import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test } from 'bun:test';
import { OmiDeviceDetails } from '../src/droneHub/app/MicrophoneSettingsTab';
import type { OmiMicrophoneStatus } from '../src/droneHub/app/omi-microphone';

const connected: OmiMicrophoneStatus = {
  supported: true, enabled: true, useAsDefault: true, running: true, source: 'drone-omi', deviceState: 'connected',
  device: { address: 'F6:79:F5:E3:27:32', name: 'Omi', model: 'Omi CV 1', firmware: '3.0.21', codec: 21, battery: 28, charging: true },
  level: { hearing: true, rms: 0.1, peak: 0.42 }, lastButton: { event: 'double-tap', at: Date.now() - 3000 }, paused: false,
  defaultSource: 'drone-omi', isDefault: true, error: '',
};

test('a connected Omi shows its battery, the sound it hears, its last button press and that it is the default', () => {
  const html = renderToStaticMarkup(<OmiDeviceDetails status={connected} />);
  expect(html).toContain('Connected');
  expect(html).toContain('Omi CV 1 · firmware 3.0.21 · F6:79:F5:E3:27:32');
  expect(html).toContain('28%, charging');
  expect(html).toContain('Hearing sound');
  expect(html).toContain('width:42%');
  expect(html).toMatch(/Double tap, [34] s ago/);
  expect(html).toMatch(/Default microphone<\/dt><dd>Omi<\/dd>/);
});

test('an Omi out of reach hides live readings and names the microphone in use instead', () => {
  const html = renderToStaticMarkup(<OmiDeviceDetails status={{ ...connected, deviceState: 'disconnected', level: null, isDefault: false, defaultSource: 'usb-mic' }} />);
  expect(html).toContain('Out of reach');
  expect(html).not.toContain('Battery');
  expect(html).not.toContain('Hearing sound');
  expect(html).toMatch(/Default microphone<\/dt><dd>usb-mic<\/dd>/);
});

test('a paused Omi says so instead of showing the meter, and offers Resume', () => {
  const html = renderToStaticMarkup(<OmiDeviceDetails status={{ ...connected, paused: true, lastButton: { event: 'tap', at: Date.now() } }} onTogglePause={() => {}} />);
  expect(html).toContain('Paused');
  expect(html).not.toContain('Hearing sound');
  expect(html).toContain('>Resume<');
  expect(html).toMatch(/Tap, [01] s ago/);
  expect(html).toContain('buzzes once when it pauses');
});
