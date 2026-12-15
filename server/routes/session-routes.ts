import type { FastifyInstance, FastifyReply } from 'fastify';
import type { AppContext } from '../context';

type BootstrapScope = 'default' | 'all';

interface BootstrapQuery {
  scope?: unknown;
  includeArchived?: unknown;
}

interface SessionMessagesQuery {
  limit?: unknown;
  offset?: unknown;
}

interface SessionParams {
  id: string;
}

const MIN_LIMIT = 1;
const MIN_OFFSET = 0;

function sendError(reply: FastifyReply, statusCode: number, error: string): FastifyReply {
  return reply.status(statusCode).send({ error });
}

function parseScope(value: unknown): BootstrapScope | null {
  if (value === undefined) {
    return 'default';
  }
  if (value === 'default' || value === 'all') {
    return value;
  }
  return null;
}

/** Returns the flag, `false` for an absent flag, or `null` for an invalid value. */
function parseArchiveFlag(value: unknown): boolean | null {
  if (value === undefined || value === '0') {
    return false;
  }
  if (value === '1') {
    return true;
  }
  return null;
}

/** Returns the parsed value, `undefined` when absent, or `null` when invalid. */
function parseIntegerField(value: unknown, minimum: number): number | undefined | null {
  if (value === undefined) {
    return undefined;
  }
  if (typeof value !== 'string' || !/^[0-9]+$/.test(value)) {
    return null;
  }
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < minimum) {
    return null;
  }
  return parsed;
}

export function registerSessionRoutes(app: FastifyInstance, context: AppContext): void {
  app.get('/api/health', async () => ({ ok: true }));

  app.get<{ Querystring: BootstrapQuery }>('/api/bootstrap', async (request, reply) => {
    const scope = parseScope(request.query.scope);
    const includeArchived = parseArchiveFlag(request.query.includeArchived);
    if (scope === null || includeArchived === null) {
      return sendError(reply, 400, 'bad_request');
    }
    return reply.send(await context.buildBootstrap({ scope, includeArchived }));
  });

  app.get<{ Params: SessionParams; Querystring: SessionMessagesQuery }>(
    '/api/sessions/:id/messages',
    async (request, reply) => {
      if (context.catalog.findSession(request.params.id) === undefined) {
        return sendError(reply, 404, 'unknown_session');
      }

      const limit = parseIntegerField(request.query.limit, MIN_LIMIT);
      const offset = parseIntegerField(request.query.offset, MIN_OFFSET);
      if (limit === null || offset === null) {
        return sendError(reply, 400, 'bad_request');
      }

      const pageOptions: { limit?: number; offset?: number } = {};
      if (limit !== undefined) {
        pageOptions.limit = limit;
      }
      if (offset !== undefined) {
        pageOptions.offset = offset;
      }
      return reply.send(await context.history.getPage(request.params.id, pageOptions));
    },
  );

  app.get<{ Params: SessionParams }>('/api/sessions/:id/stats', async (request, reply) => {
    if (context.catalog.findSession(request.params.id) === undefined) {
      return sendError(reply, 404, 'unknown_session');
    }
    return reply.send(await context.history.getStats(request.params.id));
  });
}
