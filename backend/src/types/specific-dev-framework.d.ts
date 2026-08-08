declare module '@specific-dev/framework' {
  import type {
    FastifyInstance,
    FastifyReply,
    FastifyRequest,
  } from 'fastify';

  interface FrameworkApplication {
    fastify: {
      get<RouteGeneric = unknown>(...args: any[]): unknown;
      post<RouteGeneric = unknown>(...args: any[]): unknown;
    };
    db: any;
    logger: FastifyInstance['log'];
    withAuth(options?: { trustedOrigins?: string[] }): void;
    requireAuth(): (
      request: FastifyRequest,
      reply: FastifyReply
    ) => Promise<any>;
    run(): Promise<void>;
  }

  export const logger: FastifyInstance['log'];

  export function createApplication(
    schema: Record<string, unknown>
  ): Promise<FrameworkApplication>;

  export function runMigrations(options: {
    logger: typeof logger;
  }): Promise<void>;
}