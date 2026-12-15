import { exec } from 'node:child_process';

const VERSION_PATTERN = /\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?/;
const VERSION_TIMEOUT_MS = 5_000;

/** 取 `claude --version` 输出中的第一个版本号；不可解析时返回 null。 */
export function parseClaudeCodeVersion(output: string): string | null {
  const match = VERSION_PATTERN.exec(output);
  return match !== null ? match[0] : null;
}

function runClaudeVersion(): Promise<string> {
  return new Promise((resolve, reject) => {
    exec(
      'claude --version',
      { timeout: VERSION_TIMEOUT_MS, windowsHide: true },
      (error, stdout, stderr) => {
        if (error !== null) {
          reject(error);
          return;
        }
        const out = stdout.trim().length > 0 ? stdout : stderr;
        resolve(out);
      },
    );
  });
}

/** 进程内缓存首次探测结果（成功或失败），并发调用共享同一次探测。 */
export function createCliVersionDetector(
  run: () => Promise<string> = runClaudeVersion,
): () => Promise<string | null> {
  let cached: Promise<string | null> | null = null;
  return () => {
    if (cached === null) {
      let probe: Promise<string>;
      try {
        probe = Promise.resolve(run());
      } catch {
        probe = Promise.reject(new Error('cli version probe failed'));
      }
      cached = probe
        .then((output) => parseClaudeCodeVersion(output))
        .catch(() => null);
    }
    return cached;
  };
}

export const detectClaudeCodeVersion = createCliVersionDetector();
