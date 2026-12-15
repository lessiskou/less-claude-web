import type { SessionStats } from '../../../shared/types';
import { formatTokens } from '../format';

export interface SessionStatsBarProps {
  stats: SessionStats;
}

interface Metric {
  label: string;
  value: string;
  title: string;
}

/** 会话级统计条：按 token 加权的平均缓存命中率来自完整 transcript 聚合。 */
export default function SessionStatsBar({ stats }: SessionStatsBarProps) {
  const metrics: Metric[] = [
    {
      label: '输入',
      value: formatTokens(stats.totalInputTokens),
      title: `总输入 ${stats.totalInputTokens} tokens`,
    },
    {
      label: '输出',
      value: formatTokens(stats.outputTokens),
      title: `输出 ${stats.outputTokens} tokens`,
    },
    {
      label: '缓存',
      value: formatTokens(stats.cacheReadTokens),
      title: `缓存读取 ${stats.cacheReadTokens} tokens · 缓存写入 ${stats.cacheCreationTokens} tokens`,
    },
    {
      label: '平均缓存命中率',
      value: `${(stats.cacheHitRate * 100).toFixed(1)}%`,
      title: '平均缓存命中率 = Σ缓存读取 / Σ总输入（按 token 加权）',
    },
    {
      label: '工具调用',
      value: String(stats.toolCalls),
      title: `工具调用 ${stats.toolCalls} 次`,
    },
  ];

  return (
    <div
      aria-label="会话统计"
      className="flex flex-none flex-wrap items-center gap-x-4 gap-y-1"
      style={{
        padding: '5px 12px',
        borderBottom: '1px solid var(--line)',
        background: 'var(--panel)',
        fontSize: 11.5,
      }}
    >
      {metrics.map((metric) => (
        <span
          key={metric.label}
          className="inline-flex items-baseline gap-1.5"
          title={metric.title}
        >
          <span style={{ color: 'var(--faint)' }}>{metric.label}</span>
          <span
            className="mono"
            title={metric.title}
            style={{ color: 'var(--text-dim)', fontWeight: 600 }}
          >
            {metric.value}
          </span>
        </span>
      ))}
    </div>
  );
}
