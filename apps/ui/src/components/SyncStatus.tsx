import { useEffect, useState } from 'react';
import { LuCircleAlert, LuCloudOff, LuCloudUpload, LuGitCompareArrows, LuLogIn, LuRefreshCw } from 'react-icons/lu';
import { useStore } from '../state/store';

/** "Syncing…" only appears when syncing lasts this long, so quick syncs never flicker. */
const SYNCING_DELAY_MS = 600;

const AUTH_TEXT = {
  invalid_token: 'Signed out: sign in again',
  membership_revoked: 'No longer in this household',
  household_not_paired: 'Waiting for your partner',
} as const;

/**
 * Sync status from RepositoryAdapterV2.getSyncState(): offline, syncing, changes
 * waiting, unresolved conflicts, changes the server refused and authentication
 * problems (SPECIFICATION: display pending/offline/conflict status). Nothing is drawn
 * while everything is synced, so the approved layout is unchanged; the polite live
 * region still announces "All changes synced".
 */
export function SyncStatus({ placement }: { placement: 'sidebar' | 'mobile' }) {
  const { state, dispatch, commands } = useStore();
  const { status, conflicts } = state.sync;
  // An import undo waiting for a connection counts as a change waiting to sync (ISS-031).
  const pending = state.sync.pendingOperations + state.imports.filter((b) => b.undoPending && !b.undone).length;
  const rejected = state.sync.rejected ?? [];
  const authProblem = state.sync.authProblem;
  const [slowSync, setSlowSync] = useState(false);
  useEffect(() => {
    if (status !== 'syncing') {
      setSlowSync(false);
      return;
    }
    const t = setTimeout(() => setSlowSync(true), SYNCING_DELAY_MS);
    return () => clearTimeout(t);
  }, [status]);
  const showSyncing = status === 'syncing' && slowSync;
  const idle = status !== 'offline' && !showSyncing && pending === 0 && conflicts.length === 0 && rejected.length === 0 && !authProblem;
  return (
    <div className={`sync-status at-${placement} ${idle ? 'idle' : ''}`} role="status" aria-live="polite" aria-label="Sync status">
      {idle ? (
        <span className="sr-only">All changes synced.</span>
      ) : (
        <>
          {authProblem ? (
            <button
              type="button"
              className="badge danger"
              onClick={() => (authProblem === 'invalid_token' ? dispatch({ type: 'showAuth', screen: 'sign-in' }) : void commands.refreshAccount())}
            >
              <LuLogIn aria-hidden="true" />
              {AUTH_TEXT[authProblem]}
            </button>
          ) : null}
          {status === 'offline' ? (
            // Household server mode: an unreachable server is not "Offline" (ISS-032).
            <span className="badge warn" title={state.connectionProblem === 'unreachable' ? `Can’t reach ${state.connection.label}. Changes wait on this device until it can be reached.` : undefined}>
              <LuCloudOff aria-hidden="true" />
              {state.connectionProblem === 'unreachable' ? 'Can’t reach server' : 'Offline'}
            </span>
          ) : showSyncing ? (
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
          {rejected.length > 0 ? (
            <button type="button" className="badge danger" onClick={() => dispatch({ type: 'openDialog', dialog: { kind: 'rejected' } })}>
              <LuCircleAlert aria-hidden="true" />
              {rejected.length} change{rejected.length === 1 ? '' : 's'} not saved: review
            </button>
          ) : null}
        </>
      )}
    </div>
  );
}
