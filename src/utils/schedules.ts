import type {
  DecryptedTransaction,
  HarvestBlock,
  HarvestBlockPayload,
  ScheduleMode,
} from '../types/plantation';

export type ScheduleActivityKind = 'harvest' | 'fertilizer';
export type ReminderUrgency = 'overdue' | 'due_soon' | 'on_track' | 'no_history';

export interface RecommendedScheduleSpec {
  harvestDays: number;
  harvestReason: string;
  fertilizerDays: number;
  fertilizerReason: string;
}

export interface ActivityReminderStatus {
  kind: ScheduleActivityKind;
  mode: ScheduleMode;
  intervalDays: number;
  recommendedDays: number;
  recommendedReason: string;
  lastDateIso: string | null;
  nextDueDateIso: string | null;
  daysRemaining: number | null;
  urgency: ReminderUrgency;
  statusLabel: string;
}

export interface BlockScheduleSummary {
  blockId: string;
  blockName: string;
  hectares: number;
  plantingYear: number;
  soilType: HarvestBlockPayload['soilType'];
  harvest: ActivityReminderStatus;
  fertilizer: ActivityReminderStatus;
}

export interface BlockScheduleUpdateInput {
  harvestScheduleMode: ScheduleMode;
  harvestIntervalDays?: number;
  fertilizerScheduleMode: ScheduleMode;
  fertilizerIntervalDays?: number;
}

export function getLocalTodayIso(referenceDate = new Date()): string {
  const y = referenceDate.getFullYear();
  const m = String(referenceDate.getMonth() + 1).padStart(2, '0');
  const d = String(referenceDate.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function addDaysToIso(dateIso: string, days: number): string {
  const [y, m, d] = dateIso.split('-').map(Number);
  const utc = new Date(Date.UTC(y, m - 1, d + days));
  const yy = utc.getUTCFullYear();
  const mm = String(utc.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(utc.getUTCDate()).padStart(2, '0');
  return `${yy}-${mm}-${dd}`;
}

export function diffDaysBetweenIso(fromIso: string, toIso: string): number {
  const [fy, fm, fd] = fromIso.split('-').map(Number);
  const [ty, tm, td] = toIso.split('-').map(Number);
  const fromUtc = Date.UTC(fy, fm - 1, fd);
  const toUtc = Date.UTC(ty, tm - 1, td);
  return Math.round((toUtc - fromUtc) / 86_400_000);
}

/**
 * Computes agronomically grounded rotation recommendations for smallholder oil palm:
 * - Harvest rotation (10-14 days): younger palms mature faster (10d), prime palms 12d, older/hilly blocks 14d.
 * - Fertilizer cycle (per semester): Gambut peat soil splits every 120 days (4 mos), Mineral/Bukit every 180 days (6 mos).
 */
export function getRecommendedBlockSchedule(
  blockPayload: Pick<HarvestBlockPayload, 'plantingYear' | 'soilType'>,
  referenceYear = 2026
): RecommendedScheduleSpec {
  const palmAge = Math.max(0, referenceYear - (blockPayload.plantingYear || referenceYear));

  let harvestDays = 12;
  let harvestReason = 'Sawit dewasa puncak produksi (rotasi standar 12 hari)';
  if (palmAge <= 7) {
    harvestDays = 10;
    harvestReason = 'Sawit muda (rotasi lebih rapat 10 hari agar buah tidak terlewat)';
  } else if (palmAge > 18 || blockPayload.soilType === 'Bukit') {
    harvestDays = 14;
    harvestReason =
      blockPayload.soilType === 'Bukit'
        ? 'Lahan bukit (rotasi efisien 14 hari)'
        : 'Sawit tua > 18 tahun (rotasi 14 hari)';
  }

  let fertilizerDays = 180;
  let fertilizerReason = `Semesteran (6 bulan · lahan ${blockPayload.soilType.toLowerCase()})`;
  if (blockPayload.soilType === 'Gambut') {
    fertilizerDays = 120;
    fertilizerReason = '4 bulan sekali (pemupukan bertahap khusus lahan gambut)';
  }

  return {
    harvestDays,
    harvestReason,
    fertilizerDays,
    fertilizerReason,
  };
}

export function validateBlockScheduleInput(input: BlockScheduleUpdateInput): string | null {
  if (input.harvestScheduleMode === 'custom') {
    const days = Number(input.harvestIntervalDays);
    if (!Number.isInteger(days) || days < 3 || days > 60) {
      return 'Jeda rotasi panen manual harus bilangan bulat antara 3 hingga 60 hari.';
    }
  }
  if (input.fertilizerScheduleMode === 'custom') {
    const days = Number(input.fertilizerIntervalDays);
    if (!Number.isInteger(days) || days < 14 || days > 365) {
      return 'Jeda jadwal pemupukan manual harus bilangan bulat antara 14 hingga 365 hari.';
    }
  }
  return null;
}

function findLatestBlockDate(
  transactions: DecryptedTransaction[],
  block: HarvestBlock,
  kind: ScheduleActivityKind
): string | null {
  let latest: string | null = null;
  for (const tx of transactions) {
    if (tx.memberId !== block.memberId) continue;
    const txBlockId = tx.payload.blockId?.trim() || '';
    const hasExplicitBlockId = Boolean(txBlockId && txBlockId !== 'blk-default');
    const sameBlock = hasExplicitBlockId
      ? txBlockId === block.blockId
      : tx.payload.blockName.trim().toLowerCase() === block.payload.name.trim().toLowerCase();
    if (!sameBlock) continue;

    const matchesKind =
      kind === 'harvest'
        ? tx.txType === 'income'
        : tx.txType === 'expense' && tx.payload.category === 'Pupuk & Nutrisi';
    if (!matchesKind) continue;

    const dateIso = tx.payload.dateIso;
    if (!dateIso || !/^\d{4}-\d{2}-\d{2}$/.test(dateIso)) continue;
    if (!latest || dateIso > latest) {
      latest = dateIso;
    }
  }
  return latest;
}

function buildActivityStatus(params: {
  kind: ScheduleActivityKind;
  mode: ScheduleMode;
  intervalDays: number;
  recommendedDays: number;
  recommendedReason: string;
  lastDateIso: string | null;
  todayIso: string;
}): ActivityReminderStatus {
  const {
    kind,
    mode,
    intervalDays,
    recommendedDays,
    recommendedReason,
    lastDateIso,
    todayIso,
  } = params;

  if (!lastDateIso) {
    return {
      kind,
      mode,
      intervalDays,
      recommendedDays,
      recommendedReason,
      lastDateIso: null,
      nextDueDateIso: null,
      daysRemaining: null,
      urgency: 'no_history',
      statusLabel:
        kind === 'harvest'
          ? 'Belum ada catatan panen TBS di blok ini'
          : 'Belum ada catatan pemupukan di blok ini',
    };
  }

  const nextDueDateIso = addDaysToIso(lastDateIso, intervalDays);
  const daysRemaining = diffDaysBetweenIso(todayIso, nextDueDateIso);
  const soonWindow = kind === 'harvest' ? 3 : 14;

  let urgency: ReminderUrgency = 'on_track';
  let statusLabel = `Masih ${daysRemaining} hari lagi`;

  if (daysRemaining < 0) {
    urgency = 'overdue';
    statusLabel =
      kind === 'harvest'
        ? `Waktunya panen (lewat ${Math.abs(daysRemaining)} hari)`
        : `Waktunya pemupukan (lewat ${Math.abs(daysRemaining)} hari)`;
  } else if (daysRemaining === 0) {
    urgency = 'overdue';
    statusLabel =
      kind === 'harvest'
        ? 'Jadwal panen jatuh hari ini'
        : 'Jadwal pemupukan jatuh hari ini';
  } else if (daysRemaining <= soonWindow) {
    urgency = 'due_soon';
    statusLabel =
      kind === 'harvest'
        ? `Siap panen ${daysRemaining} hari lagi`
        : `Pemupukan ${daysRemaining} hari lagi`;
  }

  return {
    kind,
    mode,
    intervalDays,
    recommendedDays,
    recommendedReason,
    lastDateIso,
    nextDueDateIso,
    daysRemaining,
    urgency,
    statusLabel,
  };
}

export function computeBlockSchedules(
  blocks: HarvestBlock[],
  transactions: DecryptedTransaction[],
  todayIso = getLocalTodayIso()
): BlockScheduleSummary[] {
  const refYear = Number(todayIso.slice(0, 4)) || 2026;

  return blocks.map((block) => {
    const rec = getRecommendedBlockSchedule(block.payload, refYear);

    const harvestMode: ScheduleMode =
      block.payload.harvestScheduleMode === 'custom' ? 'custom' : 'recommended';
    const customHarvest = Number(block.payload.harvestIntervalDays);
    const harvestDays =
      harvestMode === 'custom' && Number.isInteger(customHarvest) && customHarvest >= 3 && customHarvest <= 60
        ? customHarvest
        : rec.harvestDays;

    const fertilizerMode: ScheduleMode =
      block.payload.fertilizerScheduleMode === 'custom' ? 'custom' : 'recommended';
    const customFertilizer = Number(block.payload.fertilizerIntervalDays);
    const fertilizerDays =
      fertilizerMode === 'custom' &&
      Number.isInteger(customFertilizer) &&
      customFertilizer >= 14 &&
      customFertilizer <= 365
        ? customFertilizer
        : rec.fertilizerDays;

    const lastHarvestDateIso = findLatestBlockDate(transactions, block, 'harvest');
    const lastFertilizerDateIso = findLatestBlockDate(transactions, block, 'fertilizer');

    return {
      blockId: block.blockId,
      blockName: block.payload.name,
      hectares: block.payload.hectares,
      plantingYear: block.payload.plantingYear,
      soilType: block.payload.soilType,
      harvest: buildActivityStatus({
        kind: 'harvest',
        mode: harvestMode,
        intervalDays: harvestDays,
        recommendedDays: rec.harvestDays,
        recommendedReason: rec.harvestReason,
        lastDateIso: lastHarvestDateIso,
        todayIso,
      }),
      fertilizer: buildActivityStatus({
        kind: 'fertilizer',
        mode: fertilizerMode,
        intervalDays: fertilizerDays,
        recommendedDays: rec.fertilizerDays,
        recommendedReason: rec.fertilizerReason,
        lastDateIso: lastFertilizerDateIso,
        todayIso,
      }),
    };
  });
}

export interface ActionableScheduleAlert {
  id: string;
  blockId: string;
  blockName: string;
  kind: ScheduleActivityKind;
  urgency: 'overdue' | 'due_soon';
  statusLabel: string;
  nextDueDateIso: string;
  lastDateIso: string;
  intervalDays: number;
  mode: ScheduleMode;
  daysRemaining: number;
}

export function extractActionableScheduleAlerts(
  summaries: BlockScheduleSummary[]
): ActionableScheduleAlert[] {
  const alerts: ActionableScheduleAlert[] = [];
  for (const s of summaries) {
    for (const status of [s.harvest, s.fertilizer]) {
      if (
        (status.urgency === 'overdue' || status.urgency === 'due_soon') &&
        status.nextDueDateIso &&
        status.lastDateIso &&
        status.daysRemaining !== null
      ) {
        alerts.push({
          id: `${s.blockId}::${status.kind}`,
          blockId: s.blockId,
          blockName: s.blockName,
          kind: status.kind,
          urgency: status.urgency,
          statusLabel: status.statusLabel,
          nextDueDateIso: status.nextDueDateIso,
          lastDateIso: status.lastDateIso,
          intervalDays: status.intervalDays,
          mode: status.mode,
          daysRemaining: status.daysRemaining,
        });
      }
    }
  }
  return alerts.sort((a, b) => a.daysRemaining - b.daysRemaining);
}

function escapeIcsText(value: string): string {
  return value
    .replace(/\\/g, '\\\\')
    .replace(/\r?\n/g, '\\n')
    .replace(/,/g, '\\,')
    .replace(/;/g, '\\;');
}

function toIcsCompactDate(dateIso: string): string {
  return dateIso.replace(/-/g, '');
}

function formatIcsUtcStamp(date = new Date()): string {
  const y = date.getUTCFullYear();
  const m = String(date.getUTCMonth() + 1).padStart(2, '0');
  const d = String(date.getUTCDate()).padStart(2, '0');
  const hh = String(date.getUTCHours()).padStart(2, '0');
  const mm = String(date.getUTCMinutes()).padStart(2, '0');
  const ss = String(date.getUTCSeconds()).padStart(2, '0');
  return `${y}${m}${d}T${hh}${mm}${ss}Z`;
}

export interface CalendarScheduleEventInput {
  blockId: string;
  blockName: string;
  kind: ScheduleActivityKind;
  dueDateIso: string;
  lastDateIso: string | null;
  intervalDays: number;
  mode: ScheduleMode;
}

function buildIcsEventBlock(event: CalendarScheduleEventInput, dtStamp: string): string {
  const startCompact = toIcsCompactDate(event.dueDateIso);
  const endCompact = toIcsCompactDate(addDaysToIso(event.dueDateIso, 1));
  const activityTitle =
    event.kind === 'harvest'
      ? `Panen TBS Sawit: ${event.blockName}`
      : `Pemupukan Sawit: ${event.blockName}`;
  const modeLabel =
    event.mode === 'custom'
      ? `Mandiri ${event.intervalDays} hari`
      : `Rekomendasi ${event.intervalDays} hari`;
  const descriptionParts = [
    `Pengingat ${event.kind === 'harvest' ? 'rotasi panen TBS' : 'pemupukan kebun'} dari SawitKas.`,
    `Blok: ${event.blockName}`,
    `Pola Jadwal: ${modeLabel}`,
    ...(event.lastDateIso ? [`Catatan Terakhir: ${event.lastDateIso}`] : []),
  ];
  const uidSafeBlock = event.blockId.replace(/[^a-zA-Z0-9_-]/g, '');
  const uid = `sawitkas-${uidSafeBlock}-${event.kind}-${startCompact}@sawitkas.local`;

  return [
    'BEGIN:VEVENT',
    `UID:${uid}`,
    `DTSTAMP:${dtStamp}`,
    `DTSTART;VALUE=DATE:${startCompact}`,
    `DTEND;VALUE=DATE:${endCompact}`,
    `SUMMARY:${escapeIcsText(activityTitle)}`,
    `DESCRIPTION:${escapeIcsText(descriptionParts.join('\n'))}`,
    'BEGIN:VALARM',
    'ACTION:DISPLAY',
    `DESCRIPTION:${escapeIcsText(activityTitle)}`,
    'TRIGGER:PT7H',
    'END:VALARM',
    'BEGIN:VALARM',
    'ACTION:DISPLAY',
    `DESCRIPTION:${escapeIcsText(`Besok jadwal ${activityTitle}`)}`,
    'TRIGGER:-P1D',
    'END:VALARM',
    'END:VEVENT',
  ].join('\r\n');
}

export function buildScheduleCalendarIcs(
  events: CalendarScheduleEventInput[],
  referenceDate = new Date()
): string {
  const validEvents = events.filter((ev) => /^\d{4}-\d{2}-\d{2}$/.test(ev.dueDateIso));
  const dtStamp = formatIcsUtcStamp(referenceDate);
  const eventBlocks = validEvents.map((ev) => buildIcsEventBlock(ev, dtStamp));

  return [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//SawitKas//Pengingat Kebun Sawit//ID',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    ...eventBlocks,
    'END:VCALENDAR',
    '',
  ].join('\r\n');
}

export function collectCalendarEventsFromSummaries(
  summaries: BlockScheduleSummary[]
): CalendarScheduleEventInput[] {
  const events: CalendarScheduleEventInput[] = [];
  for (const block of summaries) {
    for (const item of [block.harvest, block.fertilizer]) {
      if (!item.nextDueDateIso) continue;
      events.push({
        blockId: block.blockId,
        blockName: block.blockName,
        kind: item.kind,
        dueDateIso: item.nextDueDateIso,
        lastDateIso: item.lastDateIso,
        intervalDays: item.intervalDays,
        mode: item.mode,
      });
    }
  }
  return events;
}

export function downloadScheduleCalendarIcs(
  events: CalendarScheduleEventInput[],
  filename: string
): boolean {
  if (typeof window === 'undefined' || events.length === 0) return false;
  const icsContent = buildScheduleCalendarIcs(events);
  const blob = new Blob([icsContent], { type: 'text/calendar;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  return true;
}

