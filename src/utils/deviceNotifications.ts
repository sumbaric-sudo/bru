import type { ActionableScheduleAlert } from './schedules';

export type DeviceNotificationSupportStatus =
  | 'unsupported'
  | 'default'
  | 'granted'
  | 'denied';

export interface NotificationDedupeRecord {
  dateIso: string;
  alertKeys: string[];
}

const NOTIF_ENABLED_PREFIX = 'sawitkas_device_notif_enabled_v1::';
const NOTIF_SENT_PREFIX = 'sawitkas_device_notif_sent_v1::';

export function getDeviceNotificationPermissionStatus(): DeviceNotificationSupportStatus {
  if (typeof window === 'undefined' || typeof Notification === 'undefined') {
    return 'unsupported';
  }
  const perm = Notification.permission;
  if (perm === 'granted' || perm === 'denied' || perm === 'default') {
    return perm;
  }
  return 'unsupported';
}

export function readDeviceNotificationEnabled(uid: string): boolean {
  if (typeof window === 'undefined' || !uid) return false;
  try {
    return window.localStorage.getItem(`${NOTIF_ENABLED_PREFIX}${uid}`) === '1';
  } catch {
    return false;
  }
}

export function writeDeviceNotificationEnabled(uid: string, enabled: boolean): void {
  if (typeof window === 'undefined' || !uid) return;
  try {
    if (enabled) {
      window.localStorage.setItem(`${NOTIF_ENABLED_PREFIX}${uid}`, '1');
    } else {
      window.localStorage.removeItem(`${NOTIF_ENABLED_PREFIX}${uid}`);
    }
  } catch {
    // Ignore storage quota / private mode failures gracefully
  }
}

export function buildAlertNotificationKey(alert: ActionableScheduleAlert): string {
  return `${alert.id}::${alert.nextDueDateIso}::${alert.urgency}`;
}

export function filterUnsentDailyNotifications(
  alerts: ActionableScheduleAlert[],
  todayIso: string,
  previousRecord: NotificationDedupeRecord | null
): {
  toNotify: ActionableScheduleAlert[];
  nextRecord: NotificationDedupeRecord;
} {
  const alreadySentSet = new Set<string>(
    previousRecord && previousRecord.dateIso === todayIso ? previousRecord.alertKeys : []
  );

  const toNotify = alerts.filter((alert) => !alreadySentSet.has(buildAlertNotificationKey(alert)));
  const updatedKeys = Array.from(
    new Set([...alreadySentSet, ...alerts.map(buildAlertNotificationKey)])
  );

  return {
    toNotify,
    nextRecord: {
      dateIso: todayIso,
      alertKeys: updatedKeys,
    },
  };
}

export function readSentNotificationsRecord(uid: string): NotificationDedupeRecord | null {
  if (typeof window === 'undefined' || !uid) return null;
  try {
    const raw = window.localStorage.getItem(`${NOTIF_SENT_PREFIX}${uid}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<NotificationDedupeRecord>;
    if (typeof parsed.dateIso === 'string' && Array.isArray(parsed.alertKeys)) {
      return {
        dateIso: parsed.dateIso,
        alertKeys: parsed.alertKeys.filter((k): k is string => typeof k === 'string'),
      };
    }
    return null;
  } catch {
    return null;
  }
}

export function writeSentNotificationsRecord(
  uid: string,
  record: NotificationDedupeRecord
): void {
  if (typeof window === 'undefined' || !uid) return;
  try {
    window.localStorage.setItem(`${NOTIF_SENT_PREFIX}${uid}`, JSON.stringify(record));
  } catch {
    // Ignore storage failures
  }
}

export function formatAlertNotificationCopy(alerts: ActionableScheduleAlert[]): {
  title: string;
  body: string;
  tag: string;
} | null {
  if (alerts.length === 0) return null;
  if (alerts.length === 1) {
    const first = alerts[0];
    const kindLabel = first.kind === 'harvest' ? 'Rotasi Panen TBS' : 'Jadwal Pemupukan';
    return {
      title: `SawitKas · ${first.blockName}`,
      body: `${kindLabel}: ${first.statusLabel} (target ${first.nextDueDateIso}).`,
      tag: `sawitkas-schedule-${first.id}`,
    };
  }

  const preview = alerts
    .slice(0, 2)
    .map((a) => `${a.blockName} (${a.kind === 'harvest' ? 'Panen' : 'Pupuk'}: ${a.statusLabel})`)
    .join('; ');
  const extraCount = alerts.length > 2 ? ` +${alerts.length - 2} jadwal lain` : '';

  return {
    title: `SawitKas · ${alerts.length} Pengingat Jadwal Kebun`,
    body: `${preview}${extraCount}. Buka SawitKas untuk mencatat.`,
    tag: 'sawitkas-schedule-summary',
  };
}

export async function dispatchDeviceNotification(params: {
  title: string;
  body: string;
  tag: string;
}): Promise<boolean> {
  if (typeof window === 'undefined' || typeof Notification === 'undefined') return false;
  if (Notification.permission !== 'granted') return false;

  const options: NotificationOptions = {
    body: params.body,
    tag: params.tag,
    icon: '/pwa-192x192.png',
    badge: '/pwa-192x192.png',
  };

  try {
    if ('serviceWorker' in navigator && navigator.serviceWorker) {
      const reg = await navigator.serviceWorker.getRegistration();
      if (reg && typeof reg.showNotification === 'function') {
        await reg.showNotification(params.title, options);
        return true;
      }
    }
  } catch {
    // Fall back to Window Notification API below
  }

  try {
    new Notification(params.title, options);
    return true;
  } catch {
    return false;
  }
}
