// A drawn, fully synthetic rota "photo" used as source evidence in the review
// screen. Other staff rows are redacted to show the privacy behaviour required by
// the specification. No real rota content is used anywhere in this repository.
import { formatWeekdayShort } from '../domain/dates';

interface Props {
  dates: Date[];
  codes: (string | null)[];
  personLabel: string;
  focusColumn: number | null;
}

const PAPER = '#FBFBF8';
const INK = '#1D2430';
const RULE = '#C9CED6';

export function SampleRotaImage({ dates, codes, personLabel, focusColumn }: Props) {
  const nameW = 112;
  const colW = 40;
  const left = 14;
  const top = 74;
  const rowH = 27;
  const rows = 9;
  const personRow = 3;
  const width = left * 2 + nameW + colW * dates.length;
  const height = top + rowH * (rows + 1) + 58;
  return (
    <svg viewBox={`0 0 ${width} ${height}`} role="img" aria-label={`Synthetic sample rota. Your row (${personLabel}) is outlined; other staff are redacted.`}>
      <rect width={width} height={height} fill={PAPER} />
      <text x={left} y={26} fontSize="15" fontWeight="800" fill={INK} fontFamily="Inter, Arial, sans-serif">
        WARD 7 · STAFF ROTA
      </text>
      <text x={left} y={44} fontSize="10.5" fill="#5A6472" fontFamily="Inter, Arial, sans-serif">
        SYNTHETIC SAMPLE FOR THE PROTOTYPE · NOT A REAL ROTA
      </text>
      <text x={width - left} y={26} fontSize="10.5" textAnchor="end" fill="#5A6472" fontFamily="Inter, Arial, sans-serif">
        2 weeks
      </text>

      {focusColumn !== null ? (
        <rect x={left + nameW + focusColumn * colW} y={top - rowH} width={colW} height={rowH * (rows + 1)} fill="#FFE27A" opacity="0.55" />
      ) : null}

      {/* Header row */}
      {dates.map((d, i) => (
        <g key={i} fontFamily="Inter, Arial, sans-serif" textAnchor="middle">
          <text x={left + nameW + i * colW + colW / 2} y={top - 15} fontSize="8.5" fill="#5A6472">
            {formatWeekdayShort(d).toUpperCase()}
          </text>
          <text x={left + nameW + i * colW + colW / 2} y={top - 4} fontSize="10.5" fontWeight="700" fill={INK}>
            {d.getDate()}
          </text>
        </g>
      ))}

      {/* Grid */}
      {Array.from({ length: rows + 1 }, (_, r) => (
        <line key={`h${r}`} x1={left} x2={width - left} y1={top + r * rowH} y2={top + r * rowH} stroke={RULE} strokeWidth="1" />
      ))}
      {Array.from({ length: dates.length + 1 }, (_, c) => (
        <line key={`v${c}`} x1={left + nameW + c * colW} x2={left + nameW + c * colW} y1={top - rowH} y2={top + rows * rowH} stroke={RULE} strokeWidth="1" />
      ))}

      {/* Rows */}
      {Array.from({ length: rows }, (_, r) => {
        const y = top + r * rowH;
        if (r !== personRow) {
          return (
            <g key={r}>
              <rect x={left + 6} y={y + 9} width={70 + ((r * 17) % 26)} height={9} rx={2} fill="#D5DAE1" />
              {dates.map((_, c) => (
                <rect key={c} x={left + nameW + c * colW + 11} y={y + 10} width={18} height={7} rx={2} fill="#E3E7EC" />
              ))}
            </g>
          );
        }
        return (
          <g key={r} fontFamily="Inter, Arial, sans-serif">
            <text x={left + 6} y={y + 18} fontSize="11" fontWeight="800" fill={INK}>
              {personLabel}
            </text>
            {codes.map((code, c) => {
              const cx = left + nameW + c * colW + colW / 2;
              if (code === null) {
                return <ellipse key={c} cx={cx} cy={y + 14} rx={13} ry={8} fill="#8E96A3" opacity="0.55" />;
              }
              const handwritten = code.endsWith('*');
              return (
                <text
                  key={c}
                  x={cx}
                  y={y + 18}
                  fontSize={handwritten ? 12 : 11}
                  fontWeight="700"
                  textAnchor="middle"
                  fill={handwritten ? '#B3261E' : code === 'OFF' ? '#6B7380' : INK}
                  fontStyle={handwritten ? 'italic' : 'normal'}
                  fontFamily={handwritten ? '"Comic Relief", "Comic Sans MS", cursive' : undefined}
                >
                  {code}
                </text>
              );
            })}
          </g>
        );
      })}
      <rect
        x={left - 2}
        y={top + personRow * rowH - 2}
        width={width - left * 2 + 4}
        height={rowH + 4}
        rx={5}
        fill="none"
        stroke="#0FB5AB"
        strokeWidth="2.5"
      />

      <text x={left} y={height - 30} fontSize="9.5" fill="#3E4652" fontFamily="Inter, Arial, sans-serif">
        KEY: E 07:00–15:00 · L 13:30–21:30 · N 21:00–07:30 · LD 07:30–20:00 · OFF rest · AL annual leave
      </text>
      <text x={left} y={height - 14} fontSize="9" fill="#5A6472" fontFamily="Inter, Arial, sans-serif">
        Other staff redacted on this device before review.
      </text>
    </svg>
  );
}
