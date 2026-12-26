"""Uses the real app on an Android 12 emulator the way a person would, and fails if anything goes wrong."""
import os, re, subprocess, sys, time
import xml.etree.ElementTree as ET
os.makedirs('check', exist_ok=True)
def adb(*a, raw=False):
    r = subprocess.run(['adb', *a], capture_output=True, timeout=90); return r.stdout if raw else (r.stdout + r.stderr).decode(errors='replace')
def field(x, y, z): adb('emu', 'sensor', 'set', 'magnetic-field', f'{x}:{y}:{z}')
def shot(n): open(f'check/{n}.png', 'wb').write(adb('exec-out', 'screencap', '-p', raw=True))
bad, NAV = [], ('^Sessions$',)
W, H = 1080, 2280
def press(x, y): adb('shell', 'input', 'tap', str(int(W * x)), str(int(H * y))); time.sleep(1)
def nodes():
    for _ in range(6):
        adb('shell', 'rm', '-f', '/sdcard/ui.xml'); adb('shell', 'uiautomator', 'dump', '/sdcard/ui.xml'); x = adb('exec-out', 'cat', '/sdcard/ui.xml')
        if '<hierarchy' in x: return [n for n in ET.fromstring(x[x.index('<?xml') if '<?xml' in x else 0:]).iter('node')]
        time.sleep(1)
    return []
def label(n): return (n.get('text') or '') + (n.get('content-desc') or '')
def tap(words, at=None):
    """Taps the first visible match. `at` is where it normally sits, for when the screen can't be read."""
    for _ in range(3):
        for n in nodes():
            if not re.search(words, label(n)): continue
            a, b, c, d = map(int, re.findall(r'\d+', n.get('bounds'))); x, y = (a + c) // 2, (b + d) // 2
            if d - b > 5 and .05 * H < y < (.98 if words in NAV else .84) * H: adb('shell', 'input', 'tap', str(x), str(y)); time.sleep(1.5); return True
        time.sleep(1)
    if at: press(*at); time.sleep(.5); return True
    bad.append(f'Could not find "{words}" on screen'); return False
def text(): return ' '.join(label(n) for n in nodes())

print(adb('install', 'Variometer.apk')); adb('shell', 'pm', 'grant', 'app.variometer', 'android.permission.RECORD_AUDIO')
field(8.2, -4.6, -20.1); adb('logcat', '-c'); print(adb('shell', 'am', 'start', '-W', '-n', 'app.variometer/.MainActivity')); time.sleep(20); size = re.findall(r'(\d+)x(\d+)', adb('shell', 'wm', 'size'))[-1]; W, H = map(int, size)
shot('1-live')
press(.84, .90); time.sleep(4); field(12.2, -4.6, -18.1); time.sleep(3); field(8.2, -4.6, -20.1); time.sleep(3); press(.25, .83); shot('2-recording')
adb('shell', 'input', 'swipe', '500', '1300', '500', '500'); time.sleep(1); shot('3-flags')
press(.84, .90); time.sleep(3); tap('^Sessions$', (.35, .90)); time.sleep(2); shot('4-sessions')
t = text(); print('Sessions screen:', t[:400])
if 'field change' not in t: bad.append('The simulated field change was not flagged')
tap(r'day \d', (.3, .31)); time.sleep(3); shot('5-review')
adb('shell', 'input', 'swipe', str(int(W * .2)), str(int(H * .62)), str(int(W * .5)), str(int(H * .62)), '700'); time.sleep(1); shot('5b-selected')
def dark_button():
    """Centre of a full-width dark button, read from the screen's own pixels."""
    raw = adb('exec-out', 'screencap', raw=True); w, h = int.from_bytes(raw[:4], 'little'), int.from_bytes(raw[4:8], 'little'); o = len(raw) - w * h * 4
    ink = lambda x, y: all(abs(raw[o + (y * w + x) * 4 + i] - c) < 12 for i, c in enumerate((24, 35, 38)))
    rows = [y for y in range(int(h * .1), int(h * .84), 4) if all(ink(int(w * x), y) for x in (.07, .2, .8, .93))]
    return sum(rows) / len(rows) / h if len(rows) > 8 else None
for _ in range(6):
    y = dark_button()
    if y: press(.12, y); break
    adb('shell', 'input', 'swipe', '30', '1300', '30', '900', '500'); time.sleep(1)
else: bad.append('The Amplify button never appeared')
time.sleep(4); shot('5c-amplified')
# It plays in a loop now, and the screen can only be read while nothing moves. Leaving and coming back also proves it was saved.
adb('shell', 'input', 'keyevent', '4'); time.sleep(2); tap(r'day \d', (.3, .31)); time.sleep(3); shot('5d-reopened')
tap('^Export results$', (.85, .135)); shot('6-export'); tap('^Save everything', (.5, .558)); time.sleep(8); shot('7-saved')
f = adb('shell', 'ls', '-l', '/sdcard/Download/Variometer'); print(f)
if '.zip' not in f: bad.append('No ZIP was saved')
adb('shell', 'cp', '/sdcard/Download/Variometer/*.zip', '/sdcard/z.zip'); inside = adb('shell', 'unzip', '-l', '/sdcard/z.zip'); print(inside)
if 'amplified-' not in inside: bad.append('The ZIP has no amplified part')
adb('shell', 'input', 'keyevent', '4'); time.sleep(1); adb('shell', 'input', 'keyevent', '4'); time.sleep(1); shot('8-back')
adb('shell', 'input', 'keyevent', '3'); time.sleep(2); adb('shell', 'am', 'start', '-n', 'app.variometer/.MainActivity'); time.sleep(8); shot('9-reopened')
if 'Readings stopped' in text(): bad.append('The sensor did not restart after reopening')
log = adb('logcat', '-d'); open('check/log.txt', 'w').write('\n'.join(l for l in log.splitlines() if re.search('chromium|variometer|AndroidRuntime|AudioRecord', l))[-300000:])
bad += sorted(set(re.findall(r'chromium: \[[^\]]*CONSOLE[^\]]*\] "(Uncaught[^"]*)', log)))
if re.search(r'FATAL EXCEPTION[\s\S]{0,300}variometer', log): bad.append('The app crashed')
if not adb('shell', 'pidof', 'app.variometer').strip(): bad.append('The app is no longer running')
open('check/result.txt', 'w').write('\n'.join(bad) or 'Everything passed'); print('\n'.join(bad) or 'Everything passed'); sys.exit(bool(bad))
