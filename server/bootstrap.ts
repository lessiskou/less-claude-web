import type { BootstrapPayload } from '../shared/types';
import type { PermissionBroker } from './permissions';
import type { RuntimeManager } from './runtime/manager';
import type { SessionCatalog } from './session-catalog';

export interface BootstrapDeps {
  catalog: SessionCatalog;
  manager: RuntimeManager;
  permissions: PermissionBroker;
  getCliVersion: () => Promise<string | null>;
}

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

  // Catalog casing wins: catalog roots are added before runtime cwds.
  for (const root of catalogRoots) {
    addRoot(root);
  }
  for (const cwd of runtimeCwds) {
    addRoot(cwd);
  }
  return roots;
}

export async function buildBootstrap(
  deps: BootstrapDeps,
  params: { scope: 'default' | 'all'; includeArchived: boolean },
): Promise<BootstrapPayload> {
  let claudeCodeVersion: string | null = null;
  try {
    claudeCodeVersion = await deps.getCliVersion();
  } catch {
    claudeCodeVersion = null;
  }
  return {
    sessions: deps.catalog.getSessions(params),
    projects: deps.catalog.getProjects(params),
    allowedRoots: mergeAllowedRoots(deps.catalog.allowedRoots(), deps.manager.getActiveCwds()),
    defaultModel: null,
    defaultPermissionMode: 'default',
    claudeCodeVersion,
    pendingPermissions: deps.permissions.getPendingPermissions(),
    pendingQuestions: deps.permissions.getPendingQuestions(),
  };
}
