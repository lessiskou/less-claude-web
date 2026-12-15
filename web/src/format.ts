/** 时间 / 体积 / 费用 / 时长的本地化格式化工具（中文输出）。 */

/** 相对时间：刚刚 / X 分钟前 / X 小时前 / X 天前。 */
export function relativeTime(timestampMs: number, now: number = Date.now()): string {
  const diff = now - timestampMs;
  if (!Number.isFinite(diff) || diff < 60_000) {
    return '刚刚';
  }
  if (diff < 3_600_000) {
    return `${Math.floor(diff / 60_000)} 分钟前`;
  }
  if (diff < 86_400_000) {
    return `${Math.floor(diff / 3_600_000)} 小时前`;
  }
  return `${Math.floor(diff / 86_400_000)} 天前`;
}

const BYTE_UNITS = ['KB', 'MB', 'GB', 'TB'] as const;

/** 字节体积：B 为整数，KB 起保留一位小数。 */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) {
    return '0 B';
  }
  if (bytes < 1024) {
    return `${Math.round(bytes)} B`;
  }
  let value = bytes / 1024;
  let unitIndex = 0;
  while (value >= 1024 && unitIndex < BYTE_UNITS.length - 1) {
    value /= 1024;
    unitIndex += 1;
  }
  return `${value.toFixed(1)} ${BYTE_UNITS[unitIndex]}`;
}

/** 费用（美元）：固定四位小数。 */
export function formatCost(usd: number): string {
  if (!Number.isFinite(usd) || usd <= 0) {
    return '$0.0000';
  }
  return `$${usd.toFixed(4)}`;
}

/** 时长：秒保留一位小数。 */
export function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) {
    return '0.0s';
  }
  return `${(ms / 1000).toFixed(1)}s`;
}

function compactOneDecimal(value: number): string {
  return value.toFixed(1).replace(/\.0$/, '');
}

/** Token 数量紧凑格式：1k 以下整数，之后保留一位小数（去掉 .0），单位 k / M。 */
export function formatTokens(value: number): string {
  if (!Number.isFinite(value) || value <= 0) {
    return '0';
  }
  if (value < 1_000) {
    return String(Math.round(value));
  }
  if (value < 1_000_000) {
    return `${compactOneDecimal(value / 1_000)}k`;
  }
  return `${compactOneDecimal(value / 1_000_000)}M`;
}
