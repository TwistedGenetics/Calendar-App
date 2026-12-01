import type { ReactNode } from 'react';
import { LuChevronLeft } from 'react-icons/lu';

/** Mobile sub-screen top bar (mockup: back arrow, centred title). */
export function MobileTopBar({ title, onBack, backLabel = 'Back', right }: { title: string; onBack?: () => void; backLabel?: string; right?: ReactNode }) {
  return (
    <header className="m-topbar">
      {onBack ? (
        <button type="button" className="m-icon" aria-label={backLabel} onClick={onBack}>
          <LuChevronLeft aria-hidden="true" />
        </button>
      ) : (
        <span />
      )}
      <h1 className="m-topbar-title">{title}</h1>
      {right ?? <span />}
    </header>
  );
}
