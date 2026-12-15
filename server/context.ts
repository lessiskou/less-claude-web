import type { BootstrapPayload, ServerEvent } from '../shared/types';
import { buildBootstrap as buildBootstrapSnapshot } from './bootstrap';
import type { Config } from './config';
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
  hub: WsHub;
  buildBootstrap: (params: BootstrapParams) => Promise<BootstrapPayload>;
}

export interface CreateContextOptions {
  config: Config;
  sdk?: SdkAdapter;
  now?: () => number;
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
  const history = new HistoryService({ sdk });

  // REST and WS share one bootstrap builder.
  const buildBootstrap = (params: BootstrapParams): Promise<BootstrapPayload> =>
    buildBootstrapSnapshot({ catalog, manager, permissions }, params);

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
    hub,
    buildBootstrap,
  };
}
