/**
 * app-state.ts
 *
 * Shared status types used across the worker, panel store, and
 * message protocol. The panel's own state lives in the Zustand store
 * (usePanelStore.ts); this file no longer defines a parallel reducer model.
 */

export type RecordingStatus =
  | 'idle'        // Extension loaded, not yet recording
  | 'recording'   // Actively intercepting Canvas calls
  | 'paused'      // Temporarily paused; history retained
  | 'error';      // Injection or connection failure

export type ConnectionStatus =
  | 'connecting'   // Port opened, DEVTOOLS_INIT sent, awaiting ACK
  | 'connected'    // Background ACK received; live
  | 'disconnected' // Port closed (tab navigated, extension reloaded, etc.)
  | 'error';       // Unrecoverable protocol error
