// A drawn, fully synthetic "photo" of the rota in the owner's mockup ("Work Rota –
// w/c 7 Dec 2026"): a printed sheet lying slightly askew on a dark desk. No real
// rota content is used anywhere in this repository.
import { useId } from 'react';
import { formatShortDate, minutesToHHMM } from '../domain/dates';
import { shiftDef } from '../data/demo';

const INK = '#1D232C';
const RULE = '#9AA3AE';

export interface PhotoEntry {
  id: string;
  date: Date;
  /** What the sheet shows for the day (template code). */
  code: string | null;
}

function printedTime(row: PhotoEntry): string {
  const def = shiftDef(row.code);
  if (!def || def.start === null || def.end === null) return '–      –';
  return `${minutesToHHMM(def.start)} – ${minutesToHHMM(def.end)}`;
}

export function RotaPhoto({ title, entries: rows, focusRow, tall }: { title: string; entries: PhotoEntry[]; focusRow: number | null; tall?: boolean }) {
  const W = 520;
  const H = 400;
  const left = 70;
  const top = 108;
  const rowH = 46;
  const cols = [0, 150, 255, 410];
  const id = useId().replace(/:/g, '');
  return (
    <svg viewBox={tall ? `28 -34 ${W - 52} ${H + 64}` : `0 0 ${W} ${H}`} role="img" aria-label={`Synthetic sample photo: ${title}, ${rows.length} rows.`} className="rota-photo">
      <defs>
        <radialGradient id={`${id}-desk`} cx="50%" cy="40%" r="75%">
          <stop offset="0" stopColor="#3B3A38" />
          <stop offset="1" stopColor="#151515" />
        </radialGradient>
        <linearGradient id={`${id}-paper`} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#F4F5F7" />
          <stop offset="0.6" stopColor="#E6E8EC" />
          <stop offset="1" stopColor="#C9CDD4" />
        </linearGradient>
      </defs>
      <rect y={tall ? -80 : 0} width={W} height={tall ? H + 160 : H} fill={`url(#${id}-desk)`} />
      <g transform="rotate(-3 260 200)">
        <rect x="38" y="36" width="452" height="338" rx="4" fill="#000" opacity="0.35" transform="translate(6 8)" />
        <rect x="38" y="36" width="452" height="338" rx="4" fill={`url(#${id}-paper)`} />
        <text x="264" y="84" textAnchor="middle" fontSize="23" fontWeight="700" fill={INK} fontFamily="Inter, Arial, sans-serif">
          {title}
        </text>
        <line x1="190" x2="338" y1="94" y2="94" stroke="#6B7280" strokeWidth="1.2" strokeDasharray="2 2" />
        {focusRow !== null ? <rect x={left} y={top + focusRow * rowH} width={cols[3]! + 10} height={rowH} fill="#FFE27A" opacity="0.6" /> : null}
        {rows.map((r, i) => {
          const y = top + i * rowH;
          const def = shiftDef(r.code);
          return (
            <g key={r.id} fontFamily="Inter, Arial, sans-serif" fill={INK}>
              <text x={left + 12} y={y + 30} fontSize="19">
                {formatShortDate(r.date).replace(',', '')}
              </text>
              <text x={left + cols[1]! + 52} y={y + 30} fontSize="19" textAnchor="middle">
                {def ? (def.kind === 'off' ? 'Off' : def.short) : '?'}
              </text>
              <text x={left + cols[2]! + 76} y={y + 30} fontSize="19" textAnchor="middle">
                {printedTime(r)}
              </text>
            </g>
          );
        })}
        {Array.from({ length: rows.length + 1 }, (_, i) => (
          <line key={`h${i}`} x1={left} x2={left + cols[3]! + 10} y1={top + i * rowH} y2={top + i * rowH} stroke={RULE} strokeWidth="1.2" />
        ))}
        {[0, cols[1]!, cols[2]!, cols[3]! + 10].map((x, i) => (
          <line key={`v${i}`} x1={left + x} x2={left + x} y1={top} y2={top + rows.length * rowH} stroke={RULE} strokeWidth="1.2" />
        ))}
      </g>
    </svg>
  );
}
