import { LuCloudOff, LuCloudUpload, LuGitCompareArrows, LuRefreshCw } from 'react-icons/lu';
import { useStore } from '../state/store';

/**
 * Sync status from RepositoryAdapter.getSyncState(): offline, syncing, changes
 * waiting, and unresolved conflicts (SPECIFICATION: display pending/offline/
 * conflict status). Nothing is drawn while everything is synced, so the approved
 * layout is unchanged; the polite live region still announces "All changes synced".
 */
export function SyncStatus({ placement }: { placement: 'sidebar' | 'mobile' }) {
  const { state, dispatch } = useStore();
  const { status, pendingOperations: pending, conflicts } = state.sync;
  const idle = status === 'online' && pending === 0 && conflicts.length === 0;
  return (
    <div className={`sync-status at-${placement} ${idle ? "idle" : ""}`} role="status" aria-live="polite" aria-label="Sync status">
      {idle ? (
        <span className="sr-only">All changes synced.</span>
      ) : (
        <>
          {status === 'offline' ? (
            <span className="badge warn">
              <LuCloudOff aria-hidden="true" />
              Offline
            </span>
          ) : status === 'syncing' ? (
            <span className="badge accent">
              <LuRefreshCw aria-hidden="true" />
              Syncing…
            </span>
          ) : null}
          {pending > 0 ? (
            <span className="badge">
              <LuCloudUpload aria-hidden="true" />
              {pending} change{pending === 1 ? '' : 's'} waiting to sync
            </span>
          ) : null}
          {conflicts.length > 0 ? (
            <button
              type="button"
              className="badge danger"
              onClick={() => dispatch({ type: 'openDialog', dialog: { kind: 'conflict', conflict: conflicts[0]! } })}
            >
              <LuGitCompareArrows aria-hidden="true" />
              {conflicts.length} conflict{conflicts.length === 1 ? '' : 's'}: review
            </button>
          ) : null}
        </>
      )}
    </div>
  );
}
