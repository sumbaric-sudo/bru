import type { ApprovalStatus, CoopMemberSummary, EncryptedPayload } from '../types/plantation';
import type { StoredEncryptedTxRecord, StoredKeyEntry } from './offlineDb';

export interface ApprovedVaultBundle {
  member: CoopMemberSummary;
  keyVault?: StoredKeyEntry | null;
  blocks?: Array<{
    blockId: string;
    memberId: string;
    cooperativeId: string;
    encryptedPayload: EncryptedPayload;
    updatedAtIso: string;
  }>;
  transactions?: StoredEncryptedTxRecord[];
}

export type CoopWsEvent =
  | { type: 'auth:ok'; role: 'admin' | 'farmer'; uid?: string }
  | { type: 'auth:error'; error?: string }
  | { type: 'member:pending'; member: CoopMemberSummary }
  | ({ type: 'member:approved' } & ApprovedVaultBundle)
  | { type: 'member:rejected'; member?: CoopMemberSummary; reason?: string }
  | { type: 'vault:updated'; memberId?: string; approvalStatus?: ApprovalStatus }
  | { type: 'pong' };

interface ConnectCoopRealtimeParams {
  role: 'admin' | 'farmer';
  uid?: string;
  token?: string | null;
  onEvent: (event: CoopWsEvent) => void;
  onConnectionChange?: (connected: boolean) => void;
}

export function connectCoopRealtime(params: ConnectCoopRealtimeParams): () => void {
  const { role, uid, token, onEvent, onConnectionChange } = params;
  let disposed = false;
  let socket: WebSocket | null = null;
  let reconnectTimer: number | null = null;
  let pingTimer: number | null = null;
  let attempt = 0;

  const clearTimers = () => {
    if (reconnectTimer !== null) {
      window.clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
    if (pingTimer !== null) {
      window.clearInterval(pingTimer);
      pingTimer = null;
    }
  };

  const openSocket = () => {
    if (disposed || typeof window === 'undefined' || typeof WebSocket === 'undefined') {
      return;
    }

    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const wsUrl = `${proto}//${window.location.host}/ws/coop`;
    try {
      socket = new WebSocket(wsUrl);
    } catch {
      onConnectionChange?.(false);
      scheduleReconnect();
      return;
    }

    socket.onopen = () => {
      if (disposed || !socket) return;
      attempt = 0;
      onConnectionChange?.(true);

      if (role === 'admin') {
        socket.send(
          JSON.stringify({
            type: 'auth:admin',
            ...(token ? { token } : {}),
          })
        );
      } else if (role === 'farmer' && uid && token) {
        socket.send(
          JSON.stringify({
            type: 'auth:farmer',
            uid,
            token,
          })
        );
      }

      pingTimer = window.setInterval(() => {
        if (socket && socket.readyState === WebSocket.OPEN) {
          socket.send(JSON.stringify({ type: 'ping' }));
        }
      }, 20000);
    };

    socket.onmessage = (evt) => {
      if (disposed) return;
      try {
        const parsed = JSON.parse(String(evt.data)) as CoopWsEvent;
        if (parsed && typeof parsed.type === 'string') {
          onEvent(parsed);
        }
      } catch {
        // Ignore malformed server events gracefully
      }
    };

    socket.onerror = () => {
      onConnectionChange?.(false);
    };

    socket.onclose = () => {
      clearTimers();
      onConnectionChange?.(false);
      socket = null;
      if (!disposed) {
        scheduleReconnect();
      }
    };
  };

  const scheduleReconnect = () => {
    if (disposed || reconnectTimer !== null) return;
    const delayMs = Math.min(10000, 1000 * Math.pow(2, attempt));
    attempt = Math.min(attempt + 1, 4);
    reconnectTimer = window.setTimeout(() => {
      reconnectTimer = null;
      openSocket();
    }, delayMs);
  };

  openSocket();

  return () => {
    disposed = true;
    clearTimers();
    if (socket) {
      try {
        socket.close();
      } catch {
        // Ignore close error
      }
      socket = null;
    }
    onConnectionChange?.(false);
  };
}
