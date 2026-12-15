import { existsSync } from 'node:fs';
import { buildApp } from './app';
import { checkProxySettings, LIST_REFRESH_MS, loadConfig } from './config';
import { createContext } from './context';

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

  if (!dev && !existsSync(config.webDistDir)) {
    console.error('未找到 web/dist，请先运行 npm run build。');
    process.exit(1);
  }

  const proxy = await checkProxySettings(config.settingsPath);
  if (!proxy.found) {
    console.warn(
      `未在 ${config.settingsPath} 检测到本地代理配置（env.ANTHROPIC_BASE_URL / ANTHROPIC_AUTH_TOKEN），将使用 Claude Code 默认认证。`,
    );
  }

  const context = await createContext({ config });
  await context.catalog.refresh();

  const app = buildApp(context);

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

  let refreshing = false;
  const refreshTimer = setInterval(() => {
    if (refreshing) {
      return;
    }
    refreshing = true;
    void context.catalog
      .refresh()
      .then(() => {
        context.hub.broadcastSessions();
      })
      .catch((error: unknown) => {
        console.error('刷新会话列表失败:', error);
      })
      .finally(() => {
        refreshing = false;
      });
  }, LIST_REFRESH_MS);
  refreshTimer.unref();

  let shuttingDown = false;
  const shutdown = async (): Promise<void> => {
    if (shuttingDown) {
      return;
    }
    shuttingDown = true;
    clearInterval(refreshTimer);
    try {
      await context.manager.shutdown();
    } catch (error) {
      console.error('关闭运行时失败:', error);
    }
    try {
      await app.close();
    } catch (error) {
      console.error('关闭服务失败:', error);
    }
    process.exit(0);
  };

  process.on('SIGINT', () => {
    void shutdown();
  });
  process.on('SIGTERM', () => {
    void shutdown();
  });

  console.log(
    `Claude Code Web 驾驶舱已启动: http://${config.host}:${config.port}${config.dev ? ' (dev)' : ''}`,
  );
}

await main();
