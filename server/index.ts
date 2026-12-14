import { buildApp } from './app';
import { checkProxySettings, loadConfig } from './config';

function isAddrInUse(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === 'EADDRINUSE'
  );
}

async function main(): Promise<void> {
  const dev = process.argv.includes('--dev');
  const config = loadConfig(process.env, { dev });

  const proxy = await checkProxySettings(config.settingsPath);
  if (!proxy.found) {
    console.warn(
      `未在 ${config.settingsPath} 检测到本地代理配置（env.ANTHROPIC_BASE_URL / ANTHROPIC_AUTH_TOKEN），将使用 Claude Code 默认认证。`,
    );
  }

  const app = buildApp(config);

  try {
    await app.listen({ host: config.host, port: config.port });
  } catch (error) {
    if (isAddrInUse(error)) {
      console.error(`端口 ${config.port} 已被占用，请关闭占用进程或设置 PORT 后重试。`);
      process.exit(1);
    }
    console.error('服务启动失败:', error);
    process.exit(1);
  }

  console.log(
    `Claude Code Web 驾驶舱已启动: http://${config.host}:${config.port}${config.dev ? ' (dev)' : ''}`,
  );
}

await main();
