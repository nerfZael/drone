import React from 'react';
import { StyleSheet, Switch, Text, View } from 'react-native';
import { Button, ErrorBanner, Label, textStyles } from '../components/Ui';
import { colors } from '../theme';
import { useMobileCompanion } from './MobileCompanionContext';
import { mobileOmi, mobileOmiStatusLines, useMobileOmiStatus, type MobileOmiDevice } from './mobile-omi';

export function MobileOmiSettingsCard() {
  const native = mobileOmi();
  const status = useMobileOmiStatus();
  const { headsetShortcut: shortcut, live } = useMobileCompanion();
  const [devices, setDevices] = React.useState<MobileOmiDevice[] | null>(null);
  const [scanning, setScanning] = React.useState(false);
  const [error, setError] = React.useState('');
  const [, setTick] = React.useState(0);
  React.useEffect(() => {
    const timer = setInterval(() => setTick((value) => value + 1), 1_000);
    return () => clearInterval(timer);
  }, []);

  const run = async (work: () => Promise<void>) => {
    setError('');
    try { await work(); } catch (nextError: any) { setError(nextError?.message ?? String(nextError)); }
  };

  const find = () => run(async () => {
    if (!native) return;
    setScanning(true);
    setDevices(null);
    try {
      const result = await native.requestPermissions();
      if (result?.granted === false) throw new Error('Allow Nearby devices for Drone Hub to find the Omi.');
      const found = await native.scan(8_000);
      setDevices(found);
      if (!found.length) setError('No Omi found. Make sure it is on, nearby, and not connected to another device.');
    } finally {
      setScanning(false);
    }
  });

  return (
    <View style={styles.section}>
      <Label>Omi wearable</Label>
      <Text style={[textStyles.body, styles.description]}>
        Use an Omi pendant instead of the phone microphone for Live voice, dictation and voice messages.
        The phone microphone is used when the Omi is not connected. Dictation switches over by itself; a Live
        conversation or voice message keeps the microphone it started with. An Omi connects to one device at
        a time, so turn off the Omi microphone on your computer first.
      </Text>
      {error ? <ErrorBanner message={error} /> : null}
      {!native ? (
        <Text style={styles.helper}>Update the Drone Hub app to use an Omi.</Text>
      ) : status?.address ? (
        <>
          <View style={styles.status}>
            {mobileOmiStatusLines(status).map((line) => <Text key={line} style={styles.statusLine}>{line}</Text>)}
            {status.state === 'connected' ? (
              <View style={styles.meter}>
                <View style={[styles.meterFill, { width: `${Math.round(Math.min(1, status.peak) * 100)}%` }]} />
              </View>
            ) : null}
            {status.error ? <Text style={styles.helper}>{status.error}</Text> : null}
          </View>
          <View style={styles.switchRow}>
            <View style={styles.switchCopy}>
              <Text style={styles.fieldLabel}>Use the Omi for voice</Text>
              <Text style={styles.helper}>Live voice, dictation and voice messages record from the Omi while it is connected.</Text>
            </View>
            <Switch
              value={status.useForVoice}
              onValueChange={(value) => void run(() => native.setUseForVoice(value))}
              trackColor={{ false: colors.borderStrong, true: colors.accent }}
            />
          </View>
          <View style={styles.switchRow}>
            <View style={styles.switchCopy}>
              <Text style={styles.fieldLabel}>Start the Companion with the Omi’s button</Text>
              <Text style={styles.helper}>
                Press to start, and press again to stop (or send, in Normal voice mode), even while the phone is
                locked. The Omi buzzes twice when the Companion is listening and once when it stops. Holding the
                button for 3 seconds turns the Omi off. This also turns on the headset button shortcut and keeps
                a notification open.
              </Text>
              {shortcut.enabled ? (
                <Text style={styles.helper}>{live.shortcutArmed ? 'Button ready' : 'Button is not ready. Reopen Drone Hub to try again.'}</Text>
              ) : null}
            </View>
            <Switch
              accessibilityLabel="Start the Companion with the Omi’s button"
              value={shortcut.enabled}
              disabled={shortcut.loading || shortcut.saving}
              onValueChange={(value) => void shortcut.save(value)}
              trackColor={{ false: colors.borderStrong, true: colors.accent }}
            />
          </View>
          {shortcut.error ? <ErrorBanner message={shortcut.error} /> : null}
          {status.state === 'needs-permission' ? (
            <Button onPress={() => void run(async () => { await native.requestPermissions(); await native.choose(status.address!, status.name); })} style={styles.button}>
              Allow Nearby devices
            </Button>
          ) : null}
          <Button tone="danger" onPress={() => void run(() => native.forget())} style={styles.button}>
            Forget this Omi
          </Button>
        </>
      ) : (
        <>
          <Button onPress={() => void find()} loading={scanning} style={styles.button}>
            Find Omi
          </Button>
          {devices?.map((device) => (
            <Button
              key={device.address}
              tone="quiet"
              onPress={() => void run(async () => { await native.choose(device.address, device.name); setDevices(null); })}
              style={styles.button}
            >
              {`Use ${device.name} (${device.address})`}
            </Button>
          ))}
        </>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  section: {
    paddingVertical: 18,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
    gap: 13,
  },
  description: { marginTop: -5 },
  status: { gap: 5 },
  statusLine: { color: colors.text, fontSize: 13 },
  meter: { height: 6, width: 160, borderRadius: 3, overflow: 'hidden', backgroundColor: colors.controlSurface },
  meterFill: { height: 6, backgroundColor: colors.accent },
  fieldLabel: { color: colors.text, fontSize: 12, fontWeight: '700' },
  switchRow: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  switchCopy: { flex: 1, gap: 3 },
  helper: { color: colors.secondary, fontSize: 11, lineHeight: 16 },
  button: { alignSelf: 'flex-start' },
});
