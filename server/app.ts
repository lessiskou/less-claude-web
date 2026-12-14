import Fastify, { type FastifyInstance } from 'fastify';
import type { Config } from './config';

export function buildApp(config: Config): FastifyInstance {
  // The config is not used by the health route; later tasks add routes that
  // consume it (Task 9 replaces this signature with buildApp(context)).
  void config;

  const app = Fastify();

  app.get('/api/health', async () => ({ ok: true }));

  return app;
}
