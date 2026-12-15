import type { BootstrapPayload, ServerEvent } from '../shared/types';
import { buildBootstrap as buildBootstrapSnapshot } from './bootstrap';
import { detectClaudeCodeVersion } from './cli-version';
import type { Config } from './config';
import { FsService } from './fs-service';
import { HistoryService } from './history-service';
import { PermissionBroker } from './permissions';
import { RuntimeManager } from './runtime/manager';
import type { SdkAdapter } from './sdk/adapter';
import { createSdkAdapter } from './sdk/adapter';
import { SessionCatalog } from './session-catalog';
import { StateStore } from './state-store';
import { WsHub } from './ws-hub';

export type BootstrapParams = { scope: 'default' | 'all'; includeArchived: boolean };

export interface AppContext {
  config: Config;
  state: StateStore;
  sdk: SdkAdapter;
  permissions: PermissionBroker;
  manager: RuntimeManager;
  catalog: SessionCatalog;
  history: HistoryService;
  fs: FsService;
  hub: WsHub;
  buildBootstrap: (params: BootstrapParams) => Promise<BootstrapPayload>;
}

export interface CreateContextOptions {
  config: Config;
  sdk?: SdkAdapter;
  cliVersion?: () => Promise<string | null>;
  now?: () => number;
}

/**
 * Union of catalog and runtime cwds, deduped case-insensitively with catalog
 * casing winning (same ruling as the bootstrap snapshot). Recomputed per
 * request by FsService, so released/created runtimes are reflected.
 */
function mergeAllowedRoots(catalogRoots: string[], runtimeCwds: string[]): string[] {
  const roots: string[] = [];
  const seen = new Set<string>();
  const addRoot = (root: string): void => {
    if (root.length === 0) {
      return;
    }
    const key = root.toLowerCase();
    if (seen.has(key)) {
      return;
    }
    seen.add(key);
    roots.push(root);
  };

  for (const root of catalogRoots) {
    addRoot(root);
  }
  for (const cwd of runtimeCwds) {
    addRoot(cwd);
  }
  return roots;
}

export async function createContext(opts: CreateContextOptions): Promise<AppContext> {
  const state = new StateStore(opts.config.stateFilePath);
  await state.load();
  const sdk = opts.sdk ?? createSdkAdapter();

  // Manager and broker emit through the same late-bound closure: the hub
  // does not exist yet while they are being constructed.
  let forward: (event: ServerEvent) => void = () => undefined;
  const emit = (event: ServerEvent): void => {
    forward(event);
  };

  const permissions = new PermissionBroker({ emit, now: opts.now });
  const manager = new RuntimeManager({ sdk, state, permissions, emit, now: opts.now });
  const catalog = new SessionCatalog({
    sdk,
    state,
    runtimeSessions: () => manager.listRuntimeSessions(),
    now: opts.now,
  });
  const history = new HistoryService({
    sdk,
    resolveConversationId: (id) => manager.resolveConversationId(id),
  });
  const fsService = new FsService({
    // The catalog already folds runtime cwds in via its callback; the union
    // is idempotent and matches the bootstrap allowed-root set.
    allowedRoots: () => mergeAllowedRoots(catalog.allowedRoots(), manager.getActiveCwds()),
    homeDir: opts.config.homeDir,
  });

  // REST and WS share one bootstrap builder.
  const getCliVersion = opts.cliVersion ?? detectClaudeCodeVersion;
  const buildBootstrap = (params: BootstrapParams): Promise<BootstrapPayload> =>
    buildBootstrapSnapshot({ catalog, manager, permissions, getCliVersion }, params);

  const hub = new WsHub({ catalog, manager, permissions, buildBootstrap });
  forward = (event) => hub.broadcast(event);

  return {
    config: opts.config,
    state,
    sdk,
    permissions,
    manager,
    catalog,
    history,
    fs: fsService,
    hub,
    buildBootstrap,
  };
}
