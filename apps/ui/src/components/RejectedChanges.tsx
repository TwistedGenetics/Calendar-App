import { useState } from 'react';
import { LuCircleAlert, LuX } from 'react-icons/lu';
import type { RejectedOperation } from '@synclife/contracts';
import { useStore } from '../state/store';
import { describeError } from '../model/errors';

const KIND_TEXT: Record<RejectedOperation['kind'], string> = {
  create: 'New event',
  update: 'Change',
  delete: 'Deletion',
  restore: 'Restore',
  batch: 'Rota import',
};

/**
 * Changes made on this device that the server refused for a reason other than a
 * conflict (contract v0.2 SyncState.rejected). They are never retried; the user reads
 * why and dismisses each one. Nothing here contains rota content or tokens.
 */
export function RejectedPanel({ onClose }: { onClose: () => void }) {
  const { state, commands } = useStore();
  const [busy, setBusy] = useState<string | null>(null);
  const rejected = state.sync.rejected ?? [];
  const titleOf = (r: RejectedOperation) => {
    const titles = r.eventIds.map((id) => state.records[id]?.title).filter((t): t is string => !!t);
    return titles.length ? titles.map((t) => `“${t}”`).join(', ') : r.eventIds.length > 1 ? `${r.eventIds.length} events` : 'an event';
  };
  return (
    <>
      <div className="sheet-head">
        <LuCircleAlert aria-hidden="true" className="sheet-head-icon" />
        <h2 className="sheet-title" id="sheet-title">
          Changes that weren’t saved
        </h2>
        <button type="button" className="icon-btn plain" aria-label="Close" onClick={onClose}>
          <LuX />
        </button>
      </div>
      <div className="sheet-body">
        {rejected.length === 0 ? (
          <p>Everything on this device has been saved.</p>
        ) : (
          <ul className="rejected-list">
            {rejected.map((r) => (
              <li key={r.operationId} className="rejected-item">
                <div>
                  <strong>
                    {KIND_TEXT[r.kind]} to {titleOf(r)}
                  </strong>
                  <p>{describeError({ code: r.error.code, message: r.error.message }, r.kind === 'batch' ? 'import' : 'save', state.household)}</p>
                </div>
                <button
                  type="button"
                  className="btn btn-sm"
                  aria-busy={busy === r.operationId}
                  onClick={async () => {
                    setBusy(r.operationId);
                    await commands.dismissRejected(r.operationId);
                    setBusy(null);
                  }}
                >
                  Dismiss
                </button>
              </li>
            ))}
          </ul>
        )}
        <p className="hint">These changes were made while offline and the server refused them when this device reconnected, for example because permission changed. They will not be retried.</p>
      </div>
      <div className="sheet-foot">
        <div style={{ flex: 1 }} />
        <button type="button" className="btn btn-primary" onClick={onClose}>
          Done
        </button>
      </div>
    </>
  );
}
