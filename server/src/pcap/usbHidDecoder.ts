import { safeExecFile } from '../exec/safeExec.js';

export interface RawUsbHidRow {
  frameNumber: number;
  timeRelative: string;
  src: string;
  endpoint: string;
  payloadHex: string;
}

export interface UsbHidSourceSummary {
  src: string;
  count: number;
  lengths: number[];
}

export interface UsbHidKeyEvent {
  frameNumber: number;
  timeRelative: string;
  keycode: number;
  modifier: number;
  key: string;
}

export interface UsbHidMousePoint {
  frameNumber: number;
  timeRelative: string;
  buttons: number;
  leftClick: boolean;
  rightClick: boolean;
  middleClick: boolean;
  dx: number;
  dy: number;
  x: number;
  y: number;
}

export interface UsbHidDecodeResult {
  installed: boolean;
  totalReports: number;
  sources: UsbHidSourceSummary[];
  keyboard: {
    reportCount: number;
    text: string;
    rawText: string;
    events: UsbHidKeyEvent[];
    truncatedEvents: boolean;
  };
  mouse: {
    reportCount: number;
    leftClickCount: number;
    points: UsbHidMousePoint[];
    bounds: {
      minX: number;
      maxX: number;
      minY: number;
      maxY: number;
    };
    truncatedPoints: boolean;
  };
  errorOutput?: string;
}

const KEY_MAP: Record<number, [string, string]> = {
  0x04: ['a', 'A'],
  0x05: ['b', 'B'],
  0x06: ['c', 'C'],
  0x07: ['d', 'D'],
  0x08: ['e', 'E'],
  0x09: ['f', 'F'],
  0x0a: ['g', 'G'],
  0x0b: ['h', 'H'],
  0x0c: ['i', 'I'],
  0x0d: ['j', 'J'],
  0x0e: ['k', 'K'],
  0x0f: ['l', 'L'],
  0x10: ['m', 'M'],
  0x11: ['n', 'N'],
  0x12: ['o', 'O'],
  0x13: ['p', 'P'],
  0x14: ['q', 'Q'],
  0x15: ['r', 'R'],
  0x16: ['s', 'S'],
  0x17: ['t', 'T'],
  0x18: ['u', 'U'],
  0x19: ['v', 'V'],
  0x1a: ['w', 'W'],
  0x1b: ['x', 'X'],
  0x1c: ['y', 'Y'],
  0x1d: ['z', 'Z'],
  0x1e: ['1', '!'],
  0x1f: ['2', '@'],
  0x20: ['3', '#'],
  0x21: ['4', '$'],
  0x22: ['5', '%'],
  0x23: ['6', '^'],
  0x24: ['7', '&'],
  0x25: ['8', '*'],
  0x26: ['9', '('],
  0x27: ['0', ')'],
  0x2c: [' ', ' '],
  0x2d: ['-', '_'],
  0x2e: ['=', '+'],
  0x2f: ['[', '{'],
  0x30: [']', '}'],
  0x31: ['\\', '|'],
  0x32: ['#', '~'],
  0x33: [';', ':'],
  0x34: ["'", '"'],
  0x35: ['`', '~'],
  0x36: [',', '<'],
  0x37: ['.', '>'],
  0x38: ['/', '?'],
  0x54: ['/', '/'],
  0x55: ['*', '*'],
  0x56: ['-', '-'],
  0x57: ['+', '+'],
  0x59: ['1', '1'],
  0x5a: ['2', '2'],
  0x5b: ['3', '3'],
  0x5c: ['4', '4'],
  0x5d: ['5', '5'],
  0x5e: ['6', '6'],
  0x5f: ['7', '7'],
  0x60: ['8', '8'],
  0x61: ['9', '9'],
  0x62: ['0', '0'],
  0x63: ['.', '.'],
};

const SPECIAL_KEY_LABELS: Record<number, string> = {
  0x28: '[ENTER]',
  0x29: '[ESC]',
  0x2a: '[BS]',
  0x2b: '[TAB]',
  0x39: '[CAPSLOCK]',
  0x4c: '[DEL]',
  0x4f: '[RIGHT]',
  0x50: '[LEFT]',
  0x51: '[DOWN]',
  0x52: '[UP]',
  0x58: '[ENTER]',
};

function signedInt8(byteVal: number): number {
  return byteVal > 127 ? byteVal - 256 : byteVal;
}

function normalizeHexPayload(raw: string): string {
  const firstEntry = raw.split(',')[0] ?? '';
  const clean = firstEntry.replace(/[^0-9a-fA-F]/g, '').toLowerCase();
  return clean.length >= 2 && clean.length % 2 === 0 ? clean : '';
}

function hexToBytes(hex: string): Uint8Array {
  const len = Math.floor(hex.length / 2);
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i += 1) {
    bytes[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return bytes;
}

export function decodeUsbHidReports(
  rows: RawUsbHidRow[],
  options: {
    sourceFilter?: string;
    mouseByteOffset?: 0 | 1;
  } = {},
): UsbHidDecodeResult {
  const sourceStats = new Map<string, { count: number; lengths: Set<number> }>();
  for (const row of rows) {
    const byteLen = Math.floor(row.payloadHex.length / 2);
    if (byteLen === 0) continue;
    const key = row.src || 'unknown';
    const existing = sourceStats.get(key);
    if (existing) {
      existing.count += 1;
      existing.lengths.add(byteLen);
    } else {
      sourceStats.set(key, { count: 1, lengths: new Set([byteLen]) });
    }
  }

  const sources: UsbHidSourceSummary[] = Array.from(sourceStats.entries())
    .map(([src, stats]) => ({
      src,
      count: stats.count,
      lengths: Array.from(stats.lengths).sort((a, b) => a - b),
    }))
    .sort((a, b) => b.count - a.count);

  const sourceFilter = options.sourceFilter?.trim() || '';
  const filteredRows = sourceFilter
    ? rows.filter((r) => (r.src || 'unknown') === sourceFilter)
    : rows;

  const mouseOffset = options.mouseByteOffset === 1 ? 1 : 0;

  // Keyboard state
  let keyboardReportCount = 0;
  let capsLock = false;
  let prevKeys = new Set<number>();
  const textChars: string[] = [];
  const rawTokens: string[] = [];
  const events: UsbHidKeyEvent[] = [];
  let truncatedEvents = false;
  const MAX_EVENTS = 2000;

  // Mouse state
  let mouseReportCount = 0;
  let leftClickCount = 0;
  let curX = 0;
  let curY = 0;
  let minX = 0;
  let maxX = 0;
  let minY = 0;
  let maxY = 0;
  const points: UsbHidMousePoint[] = [];
  let truncatedPoints = false;
  const MAX_POINTS = 50_000;

  for (const row of filteredRows) {
    const bytes = hexToBytes(row.payloadHex);
    if (bytes.length === 8) {
      keyboardReportCount += 1;
      const modifier = bytes[0] ?? 0;
      const shift = (modifier & 0x22) !== 0;
      const activeKeys = new Set<number>();

      for (let slot = 2; slot < 8; slot += 1) {
        const keycode = bytes[slot] ?? 0;
        if (keycode === 0 || keycode === 1) continue;
        activeKeys.add(keycode);

        if (prevKeys.has(keycode)) continue;

        let label = '';
        if (keycode === 0x39) {
          capsLock = !capsLock;
          label = '[CAPSLOCK]';
          rawTokens.push(label);
        } else if (keycode === 0x2a) {
          textChars.pop();
          label = '[BS]';
          rawTokens.push(label);
        } else if (keycode === 0x28 || keycode === 0x58) {
          textChars.push('\n');
          label = '[ENTER]';
          rawTokens.push('[ENTER]\n');
        } else if (keycode === 0x2b) {
          textChars.push('\t');
          label = '[TAB]';
          rawTokens.push(label);
        } else {
          const mapped = KEY_MAP[keycode];
          if (mapped) {
            const isLetter = keycode >= 0x04 && keycode <= 0x1d;
            const useUpper = isLetter ? shift !== capsLock : shift;
            const ch = useUpper ? mapped[1] : mapped[0];
            textChars.push(ch);
            rawTokens.push(ch);
            label = ch;
          } else if (SPECIAL_KEY_LABELS[keycode]) {
            label = SPECIAL_KEY_LABELS[keycode]!;
            rawTokens.push(label);
          } else {
            label = `[0x${keycode.toString(16).padStart(2, '0')}]`;
            rawTokens.push(label);
          }
        }

        if (events.length < MAX_EVENTS) {
          events.push({
            frameNumber: row.frameNumber,
            timeRelative: row.timeRelative,
            keycode,
            modifier,
            key: label,
          });
        } else {
          truncatedEvents = true;
        }
      }

      prevKeys = activeKeys;
      continue;
    }

    const isMouseReport =
      mouseOffset === 0
        ? bytes.length === 3 || bytes.length === 4
        : bytes.length === 4 || bytes.length === 5;

    if (isMouseReport) {
      mouseReportCount += 1;
      const buttons = bytes[mouseOffset] ?? 0;
      const dx = signedInt8(bytes[mouseOffset + 1] ?? 0);
      const dy = signedInt8(bytes[mouseOffset + 2] ?? 0);
      const leftClick = (buttons & 0x01) !== 0;
      const rightClick = (buttons & 0x02) !== 0;
      const middleClick = (buttons & 0x04) !== 0;
      if (leftClick) leftClickCount += 1;

      curX += dx;
      curY += dy;
      if (curX < minX) minX = curX;
      if (curX > maxX) maxX = curX;
      if (curY < minY) minY = curY;
      if (curY > maxY) maxY = curY;

      if (points.length < MAX_POINTS) {
        points.push({
          frameNumber: row.frameNumber,
          timeRelative: row.timeRelative,
          buttons,
          leftClick,
          rightClick,
          middleClick,
          dx,
          dy,
          x: curX,
          y: curY,
        });
      } else {
        truncatedPoints = true;
      }
    }
  }

  return {
    installed: true,
    totalReports: filteredRows.length,
    sources,
    keyboard: {
      reportCount: keyboardReportCount,
      text: textChars.join(''),
      rawText: rawTokens.join(''),
      events,
      truncatedEvents,
    },
    mouse: {
      reportCount: mouseReportCount,
      leftClickCount,
      points,
      bounds: { minX, maxX, minY, maxY },
      truncatedPoints,
    },
  };
}

export async function extractUsbHidFromPcap(
  filePath: string,
  options: {
    sourceFilter?: string;
    mouseByteOffset?: 0 | 1;
  } = {},
): Promise<UsbHidDecodeResult> {
  const res = await safeExecFile(
    'tshark',
    [
      '-n',
      '-r',
      filePath,
      '-Y',
      'usbhid.data || usb.capdata',
      '-T',
      'fields',
      '-E',
      'separator=/t',
      '-e',
      'frame.number',
      '-e',
      'frame.time_relative',
      '-e',
      'usb.src',
      '-e',
      'usb.endpoint_address',
      '-e',
      'usbhid.data',
      '-e',
      'usb.capdata',
    ],
    {
      timeoutMs: 15_000,
      maxBufferBytes: 8 * 1024 * 1024,
      maxStoredChars: 8 * 1024 * 1024,
    },
  );

  if (res.status === 'not_installed') {
    return {
      installed: false,
      totalReports: 0,
      sources: [],
      keyboard: {
        reportCount: 0,
        text: '',
        rawText: '',
        events: [],
        truncatedEvents: false,
      },
      mouse: {
        reportCount: 0,
        leftClickCount: 0,
        points: [],
        bounds: { minX: 0, maxX: 0, minY: 0, maxY: 0 },
        truncatedPoints: false,
      },
      errorOutput: 'tshark is not installed on this host',
    };
  }

  if (res.status !== 'ok') {
    return {
      installed: true,
      totalReports: 0,
      sources: [],
      keyboard: {
        reportCount: 0,
        text: '',
        rawText: '',
        events: [],
        truncatedEvents: false,
      },
      mouse: {
        reportCount: 0,
        leftClickCount: 0,
        points: [],
        bounds: { minX: 0, maxX: 0, minY: 0, maxY: 0 },
        truncatedPoints: false,
      },
      errorOutput: res.stderr.trim() || `tshark exited with ${res.exitCode ?? res.status}`,
    };
  }

  const rows: RawUsbHidRow[] = [];
  for (const line of res.stdout.split(/\r?\n/)) {
    if (!line) continue;
    const cols = line.split('\t');
    const frameNumber = Number.parseInt(cols[0] ?? '', 10);
    if (!Number.isFinite(frameNumber)) continue;
    const timeRelative = (cols[1] ?? '').trim();
    const rawSrc = (cols[2] ?? '').trim();
    const endpoint = (cols[3] ?? '').trim();
    const hidHex = normalizeHexPayload(cols[4] ?? '');
    const capHex = normalizeHexPayload(cols[5] ?? '');
    const payloadHex = hidHex || capHex;
    if (!payloadHex) continue;

    rows.push({
      frameNumber,
      timeRelative,
      src: rawSrc || (endpoint ? `ep:${endpoint}` : 'unknown'),
      endpoint,
      payloadHex,
    });
  }

  return decodeUsbHidReports(rows, options);
}
