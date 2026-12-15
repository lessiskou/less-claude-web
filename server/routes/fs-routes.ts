import { createReadStream } from 'node:fs';
import type { FastifyInstance, FastifyReply } from 'fastify';
import type { AppContext } from '../context';
import { FsError } from '../fs-service';

interface FsTreeQuery {
  root?: unknown;
  path?: unknown;
  showHidden?: unknown;
}

interface FsFileQuery {
  root?: unknown;
  path?: unknown;
  raw?: unknown;
}

interface FsDirsQuery {
  path?: unknown;
}

const INVALID_QUERY_MESSAGE = '请求参数无效。';
const FS_ERROR_MESSAGE = 'fs_error';

function sendFsError(reply: FastifyReply, error: unknown): FastifyReply {
  if (error instanceof FsError) {
    return reply.status(error.statusCode).send({ error: error.message });
  }
  return reply.status(500).send({ error: FS_ERROR_MESSAGE });
}

function parseRequiredString(value: unknown): string | null {
  if (typeof value !== 'string' || value.length === 0 || value.includes('\0')) {
    return null;
  }
  return value;
}

/** Returns the string, `undefined` when absent, or `null` when invalid. */
function parseOptionalString(value: unknown): string | undefined | null {
  if (value === undefined) {
    return undefined;
  }
  if (typeof value !== 'string' || value.includes('\0')) {
    return null;
  }
  return value;
}

/** Returns the flag, `false` when absent, or `null` when invalid. */
function parseFlag(value: unknown): boolean | null {
  if (value === undefined || value === '0') {
    return false;
  }
  if (value === '1') {
    return true;
  }
  return null;
}

export function registerFsRoutes(app: FastifyInstance, context: AppContext): void {
  app.get<{ Querystring: FsTreeQuery }>('/api/fs/tree', async (request, reply) => {
    const root = parseRequiredString(request.query.root);
    const requestedPath = parseOptionalString(request.query.path);
    const showHidden = parseFlag(request.query.showHidden);
    if (root === null || requestedPath === null || showHidden === null) {
      return reply.status(400).send({ error: INVALID_QUERY_MESSAGE });
    }

    try {
      return reply.send(await context.fs.listTree({ root, path: requestedPath, showHidden }));
    } catch (error) {
      return sendFsError(reply, error);
    }
  });

  app.get<{ Querystring: FsFileQuery }>('/api/fs/file', async (request, reply) => {
    const root = parseRequiredString(request.query.root);
    const requestedPath = parseRequiredString(request.query.path);
    const raw = parseFlag(request.query.raw);
    if (root === null || requestedPath === null || raw === null) {
      return reply.status(400).send({ error: INVALID_QUERY_MESSAGE });
    }

    try {
      if (!raw) {
        return reply.send(await context.fs.readFile({ root, path: requestedPath }));
      }

      const rawFile = await context.fs.getRawFile({ root, path: requestedPath });
      const stream = createReadStream(rawFile.absolutePath);
      stream.once('error', () => {
        // Headers are already committed; abort the response instead of
        // leaving a truncated body with a valid Content-Length.
        reply.raw.destroy();
      });
      return reply
        .header('Content-Type', rawFile.mime)
        .header('Content-Length', String(rawFile.size))
        .header('Cache-Control', 'no-store')
        .header('X-Content-Type-Options', 'nosniff')
        .send(stream);
    } catch (error) {
      return sendFsError(reply, error);
    }
  });

  app.get<{ Querystring: FsDirsQuery }>('/api/fs/dirs', async (request, reply) => {
    const requestedPath = parseOptionalString(request.query.path);
    if (requestedPath === null) {
      return reply.status(400).send({ error: INVALID_QUERY_MESSAGE });
    }

    try {
      const input = requestedPath === undefined ? {} : { path: requestedPath };
      return reply.send(await context.fs.listDirs(input));
    } catch (error) {
      return sendFsError(reply, error);
    }
  });
}
