import type { SlashCommandInfo } from '../../shared/types';

/** 服务端命令列表尚未到达时展示的内置兜底命令。 */
export const FALLBACK_COMMANDS: SlashCommandInfo[] = [
  { name: 'help', description: '显示帮助与可用命令' },
  { name: 'clear', description: '清空当前对话' },
  { name: 'compact', description: '压缩对话上下文' },
  { name: 'context', description: '查看当前上下文占用' },
  { name: 'cost', description: '查看当前会话费用' },
  { name: 'model', description: '设置或查看模型', argumentHint: '[model]' },
  { name: 'permissions', description: '查看或管理权限' },
  { name: 'status', description: '查看会话状态' },
  { name: 'usage', description: '查看用量信息' },
];
