import createQr from 'qrcode-generator';

/** Light modules around the code. Scanners need them to find it, whatever colour the screen has. */
export const QUIET = 4;

/** An SVG path of the dark modules, one unit each, in a square of `size` units that includes the quiet zone. */
export function qrPath(text: string): { readonly d: string; readonly size: number } {
  const qr = createQr(0, 'M');
  qr.addData(text);
  qr.make();
  const n = qr.getModuleCount();
  let d = '';
  for (let row = 0; row < n; row++) {
    for (let col = 0; col < n; col++) {
      if (!qr.isDark(row, col)) continue;
      const from = col;
      while (col + 1 < n && qr.isDark(row, col + 1)) col++;
      const w = col - from + 1;
      d += `M${from + QUIET} ${row + QUIET}h${w}v1h-${w}z`;
    }
  }
  return { d, size: n + 2 * QUIET };
}
