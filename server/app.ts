import fastifyStatic from '@fastify/static';
import Fastify, { type FastifyInstance } from 'fastify';
import { WebSocketServer, type RawData } from 'ws';
import { WS_PATH, type ClientMessage, type ServerEvent } from '../shared/types';
import type { AppContext } from './context';
import { registerFsRoutes } from './routes/fs-routes';
import { registerSessionRoutes } from './routes/session-routes';

const BAD_REQUEST_MESSAGE = '请求格式无效。';

function pathOf(url: string | undefined): string {
  if (url === undefined || url.length === 0) {
    return '/';
  }
  const queryIndex = url.indexOf('?');
  return queryIndex === -1 ? url : url.slice(0, queryIndex);
}

function isApiPath(pathname: string): boolean {
  return pathname === '/api' || pathname.startsWith('/api/');
}

function rawDataToText(data: RawData): string | undefined {
  if (typeof data === 'string') {
    return data;
  }
  if (Array.isArray(data)) {
    return Buffer.concat(data).toString('utf8');
  }
  if (Buffer.isBuffer(data)) {
    return data.toString('utf8');
  }
  if (data instanceof ArrayBuffer) {
    return Buffer.from(data).toString('utf8');
  }
  return undefined;
}

function parseClientMessage(data: RawData, isBinary: boolean): ClientMessage | undefined {
  if (isBinary) {
    return undefined;
  }
  const text = rawDataToText(data);
  if (text === undefined) {
    return undefined;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return undefined;
  }
  return parsed as ClientMessage;
}

function registerWsUpgrade(app: FastifyInstance, context: AppContext): void {
  const wss = new WebSocketServer({ noServer: true });

  app.server.on('upgrade', (request, socket, head) => {
    if (pathOf(request.url) !== WS_PATH) {
      socket.destroy();
      return;
    }
    wss.handleUpgrade(request, socket, head, (ws) => {
      wss.emit('connection', ws, request);
    });
  });

  wss.on('connection', (ws) => {
    let clientId: string | undefined;
    let closed = false;

    // addClient awaits the bootstrap snapshot; register the socket listeners
    // first so early messages and closes are not lost.
    const clientReady = context.hub
      .addClient((event: ServerEvent) => {
        ws.send(JSON.stringify(event));
      })
      .then((id) => {
        clientId = id;
        if (closed) {
          context.hub.removeClient(id);
        }
        return id;
      });
    clientReady.catch(() => undefined);

    let chain: Promise<void> = Promise.resolve();
    ws.on('message', (data, isBinary) => {
      chain = chain
        .then(async () => {
          const id = await clientReady;
          const message = parseClientMessage(data, isBinary);
          if (message === undefined) {
            context.hub.sendTo(id, {
              type: 'error',
              code: 'bad_request',
              message: BAD_REQUEST_MESSAGE,
            });
            return;
          }
          await context.hub.handleMessage(id, message);
        })
        .catch(() => undefined);
    });

    ws.on('close', () => {
      closed = true;
      if (clientId !== undefined) {
        context.hub.removeClient(clientId);
      }
    });
    ws.on('error', () => {
      // Socket errors surface through 'close'.
    });
  });

  // preClose runs before Fastify closes the HTTP server. Upgraded WebSocket
  // sockets are not idle HTTP connections, so an open browser would otherwise
  // keep app.close() waiting forever. Terminate them so shutdown can finish.
  app.addHook('preClose', async () => {
    wss.close();
    for (const client of wss.clients) {
      client.terminate();
    }
  });
}

function registerStaticBuild(app: FastifyInstance, context: AppContext): void {
  app.register(fastifyStatic, { root: context.config.webDistDir });

  // Extensionless SPA routes accept index.html; /api never does.
  app.setNotFoundHandler((request, reply) => {
    const pathname = pathOf(request.raw.url);
    const acceptsHtml = (request.headers.accept ?? '').includes('text/html');
    if (request.raw.method === 'GET' && !isApiPath(pathname) && acceptsHtml) {
      return reply.type('text/html').sendFile('index.html');
    }
    return reply.status(404).send({ error: 'not_found' });
  });
}

export interface BuildAppOptions {
  logger?: boolean;
}

export function buildApp(context: AppContext, opts: BuildAppOptions = {}): FastifyInstance {
  const app = Fastify({ logger: opts.logger ?? context.config.dev });

  registerSessionRoutes(app, context);
  registerFsRoutes(app, context);
  registerWsUpgrade(app, context);
  if (!context.config.dev) {
    registerStaticBuild(app, context);
  }

  return app;
}
