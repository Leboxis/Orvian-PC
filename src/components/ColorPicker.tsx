import { useEffect, useRef, useState } from 'react';
import { IconCheck, IconColorPicker } from '@tabler/icons-react';

interface ColorPickerProps {
  value: string;
  onChange: (hex: string) => void;
}

const PRESETS = [
  '#FF007A',
  '#EF4444',
  '#F97316',
  '#F59E0B',
  '#10B981',
  '#06B6D4',
  '#389BFF',
  '#6366F1',
  '#8B5CF6',
  '#EC4899',
  '#64748B',
  '#14B8A6',
];

function clamp(n: number, min: number, max: number) {
  return Math.max(min, Math.min(max, n));
}

function hexToRgb(hex: string): [number, number, number] {
  const clean = hex.replace('#', '').trim();
  const full =
    clean.length === 3
      ? clean
          .split('')
          .map((c) => c + c)
          .join('')
      : clean.padEnd(6, '0').slice(0, 6);
  const n = parseInt(full, 16);
  if (!Number.isFinite(n)) return [255, 0, 122];
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function rgbToHex(r: number, g: number, b: number): string {
  return (
    '#' +
    [r, g, b]
      .map((v) => clamp(Math.round(v), 0, 255).toString(16).padStart(2, '0'))
      .join('')
      .toUpperCase()
  );
}

function rgbToHsv(r: number, g: number, b: number): [number, number, number] {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const d = max - min;
  let h = 0;
  if (d !== 0) {
    if (max === rn) h = ((gn - bn) / d) % 6;
    else if (max === gn) h = (bn - rn) / d + 2;
    else h = (rn - gn) / d + 4;
    h *= 60;
    if (h < 0) h += 360;
  }
  const s = max === 0 ? 0 : (d / max) * 100;
  const v = max * 100;
  return [h, s, v];
}

function hsvToRgb(h: number, s: number, v: number): [number, number, number] {
  const sn = clamp(s, 0, 100) / 100;
  const vn = clamp(v, 0, 100) / 100;
  const c = vn * sn;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = vn - c;
  let r = 0;
  let g = 0;
  let b = 0;
  if (h < 60) [r, g, b] = [c, x, 0];
  else if (h < 120) [r, g, b] = [x, c, 0];
  else if (h < 180) [r, g, b] = [0, c, x];
  else if (h < 240) [r, g, b] = [0, x, c];
  else if (h < 300) [r, g, b] = [x, 0, c];
  else [r, g, b] = [c, 0, x];
  return [Math.round((r + m) * 255), Math.round((g + m) * 255), Math.round((b + m) * 255)];
}

/**
 * beUI-style ColorPicker: interactive 2D saturation/brightness canvas,
 * spectrum hue slider, HEX/RGB readout, optional EyeDropper, and preset swatches.
 */
export function ColorPicker({ value, onChange }: ColorPickerProps) {
  const areaRef = useRef<HTMLDivElement>(null);
  const hueRef = useRef<HTMLDivElement>(null);

  const [rgbInit] = useState(() => hexToRgb(value));
  const [hsv, setHsv] = useState<[number, number, number]>(() =>
    rgbToHsv(rgbInit[0], rgbInit[1], rgbInit[2]),
  );
  const [hexInput, setHexInput] = useState(value.toUpperCase());

  useEffect(() => {
    const upper = value.toUpperCase();
    setHexInput(upper);
    const [r, g, b] = hexToRgb(upper);
    const [nh, ns, nv] = rgbToHsv(r, g, b);
    setHsv(([ch]) => [ns === 0 && nv === 0 ? ch : nh, ns, nv]);
  }, [value]);

  const emitHsv = (h: number, s: number, v: number) => {
    setHsv([h, s, v]);
    const [r, g, b] = hsvToRgb(h, s, v);
    const hex = rgbToHex(r, g, b);
    setHexInput(hex);
    onChange(hex);
  };

  const updateFromArea = (clientX: number, clientY: number) => {
    const rect = areaRef.current?.getBoundingClientRect();
    if (!rect || rect.width === 0 || rect.height === 0) return;
    const s = clamp(((clientX - rect.left) / rect.width) * 100, 0, 100);
    const v = clamp(100 - ((clientY - rect.top) / rect.height) * 100, 0, 100);
    emitHsv(hsv[0], s, v);
  };

  const updateFromHue = (clientX: number) => {
    const rect = hueRef.current?.getBoundingClientRect();
    if (!rect || rect.width === 0) return;
    const h = clamp(((clientX - rect.left) / rect.width) * 360, 0, 359.9);
    emitHsv(h, hsv[1], hsv[2]);
  };

  const dragCleanupRef = useRef<(() => void) | null>(null);
  useEffect(() => {
    return () => {
      dragCleanupRef.current?.();
    };
  }, []);

  const startDrag = (onMove: (x: number, y: number) => void) => (e: React.PointerEvent) => {
    e.preventDefault();
    dragCleanupRef.current?.();
    onMove(e.clientX, e.clientY);
    const move = (ev: PointerEvent) => onMove(ev.clientX, ev.clientY);
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
      if (dragCleanupRef.current === up) dragCleanupRef.current = null;
    };
    dragCleanupRef.current = up;
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
  };

  const handleEyeDropper = async () => {
    const EyeDropperCtor = (window as unknown as { EyeDropper?: new () => { open: () => Promise<{ sRGBHex: string }> } }).EyeDropper;
    if (!EyeDropperCtor) return;
    try {
      const res = await new EyeDropperCtor().open();
      if (res?.sRGBHex) onChange(res.sRGBHex.toUpperCase());
    } catch {
      // user cancelled eyedropper
    }
  };

  const [r, g, b] = hsvToRgb(hsv[0], hsv[1], hsv[2]);
  const hueHex = rgbToHex(...hsvToRgb(hsv[0], 100, 100));
  const hasEyeDropper = typeof window !== 'undefined' && 'EyeDropper' in window;

  return (
    <div className="w-full rounded-[14px] bg-tray border border-border-subtle p-3 space-y-3 select-none">
      <div
        ref={areaRef}
        onPointerDown={startDrag(updateFromArea)}
        style={{ backgroundColor: hueHex }}
        className="relative w-full h-36 rounded-[10px] overflow-hidden cursor-crosshair touch-none"
      >
        <div
          className="absolute inset-0"
          style={{ background: 'linear-gradient(to right, #FFFFFF, transparent)' }}
        />
        <div
          className="absolute inset-0"
          style={{ background: 'linear-gradient(to top, #000000, transparent)' }}
        />
        <div
          style={{
            left: `${hsv[1]}%`,
            top: `${100 - hsv[2]}%`,
            backgroundColor: value,
          }}
          className="absolute -translate-x-1/2 -translate-y-1/2 w-4 h-4 rounded-full border-2 border-white shadow-[0_0_0_1px_rgba(0,0,0,0.45)] pointer-events-none"
        />
      </div>

      <div className="flex items-center gap-2.5">
        <div
          className="w-7 h-7 rounded-[8px] border border-border-default shrink-0"
          style={{ backgroundColor: value }}
        />
        <div
          ref={hueRef}
          onPointerDown={startDrag((x) => updateFromHue(x))}
          style={{
            background:
              'linear-gradient(to right, #FF0000, #FFFF00, #00FF00, #00FFFF, #0000FF, #FF00FF, #FF0000)',
          }}
          className="relative flex-1 h-3 rounded-full cursor-pointer touch-none"
        >
          <div
            style={{ left: `${(hsv[0] / 360) * 100}%`, backgroundColor: hueHex }}
            className="absolute top-1/2 -translate-x-1/2 -translate-y-1/2 w-4 h-4 rounded-full border-2 border-white shadow-[0_0_0_1px_rgba(0,0,0,0.4)] pointer-events-none"
          />
        </div>
        {hasEyeDropper && (
          <button
            type="button"
            aria-label="Pipette"
            title="Pipette"
            onClick={() => void handleEyeDropper()}
            className="w-7 h-7 rounded-[8px] bg-surface border border-border-subtle flex items-center justify-center text-ink-secondary hover:text-ink cursor-pointer shrink-0"
          >
            <IconColorPicker size={14} stroke={1.75} />
          </button>
        )}
      </div>

      <div className="flex items-center gap-2">
        <div className="flex-1 flex items-center h-8 px-2.5 rounded-[8px] bg-surface border border-border-default focus-within:border-[var(--user-accent)]">
          <span className="text-[11px] font-medium text-ink-muted mr-1.5">HEX</span>
          <input
            type="text"
            aria-label="Code couleur HEX"
            value={hexInput}
            onChange={(e) => {
              const raw = e.target.value.toUpperCase();
              setHexInput(raw);
              if (/^#([0-9A-F]{6}|[0-9A-F]{3})$/.test(raw)) {
                onChange(raw);
              }
            }}
            className="w-full bg-transparent outline-none text-[12px] font-medium text-ink tabular-data"
          />
        </div>
        <div className="h-8 px-2.5 rounded-[8px] bg-surface border border-border-subtle flex items-center text-[11px] text-ink-muted tabular-data shrink-0">
          {r}, {g}, {b}
        </div>
      </div>

      <div className="grid grid-cols-6 gap-1.5 pt-0.5">
        {PRESETS.map((hex) => {
          const active = value.toUpperCase() === hex.toUpperCase();
          return (
            <button
              key={hex}
              type="button"
              aria-label={`Couleur ${hex}`}
              onClick={() => onChange(hex)}
              style={{ backgroundColor: hex }}
              className="h-6 rounded-[7px] flex items-center justify-center transition-transform active:scale-90 cursor-pointer border border-black/15"
            >
              {active && <IconCheck size={12} stroke={2.5} className="text-white drop-shadow" />}
            </button>
          );
        })}
      </div>
    </div>
  );
}
