import { createApplication } from '@specific-dev/framework';
import type { FastifyInstance } from 'fastify';
import { loadEnvFile } from 'node:process';
import { fileURLToPath } from 'node:url';
import * as appSchema from './db/schema/schema.js';
import * as authSchema from './db/schema/auth-schema.js';
import { initializeEncryption } from './config/encryption.js';
import {
	initializeRuntimeStateReload,
	RuntimeStateManager,
} from './config/runtime-state-manager.js';
import { disconnectBrokerClient, registerBrokerRoutes } from './routes/broker.js';
import {
	startEconomicCalendarSync,
	stopEconomicCalendarSync,
} from './services/economic-calendar-service.js';
import {
	startCloudArchiveSchedule,
	stopCloudArchiveSchedule,
} from './services/cloud-archive-service.js';

const configuredEnvPath = process.env.DOTENV_CONFIG_PATH?.trim();
try {
	loadEnvFile(
		configuredEnvPath || fileURLToPath(new URL('../.env', import.meta.url))
	);
} catch (error) {
	if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
	if (configuredEnvPath) {
		throw new Error(`Configured environment file was not found: ${configuredEnvPath}`);
	}
}

const schema = { ...appSchema, ...authSchema };

export const app = await createApplication(schema);

export type App = typeof app;

// Initialize encryption after loading environment secrets.
initializeEncryption();
await RuntimeStateManager.reload();
initializeRuntimeStateReload();
await startEconomicCalendarSync();
startCloudArchiveSchedule();

// Enable authentication
const trustedAuthOrigin =
	process.env.BETTER_AUTH_URL?.trim() ||
	process.env.APP_URL?.trim() ||
	'https://136-107-178-196.sslip.io';
app.withAuth({ trustedOrigins: [trustedAuthOrigin] });

// Register routes
await registerBrokerRoutes(app);

const fastify = app.fastify as FastifyInstance;
fastify.addHook('onClose', async () => {
	disconnectBrokerClient();
	stopEconomicCalendarSync();
	await stopCloudArchiveSchedule();
});

let shuttingDown = false;
async function shutdown(signal: NodeJS.Signals): Promise<void> {
	if (shuttingDown) return;
	shuttingDown = true;
	app.logger.info({ signal }, 'Shutting down application');
	try {
		await fastify.close();
	} catch (error) {
		app.logger.error(error, 'Application shutdown failed');
		process.exitCode = 1;
	}
}

process.once('SIGTERM', () => void shutdown('SIGTERM'));
process.once('SIGINT', () => void shutdown('SIGINT'));

if (process.env.AWS_LAMBDA_FUNCTION_NAME) {
	await app.run();
} else {
	const port = Number.parseInt(process.env.PORT || '3001', 10);
	if (!Number.isInteger(port) || port < 1 || port > 65_535) {
		throw new Error(`Invalid backend port: ${process.env.PORT}`);
	}
	const host = process.env.BACKEND_HOST?.trim() || '127.0.0.1';
	await fastify.ready();
	await fastify.listen({ port, host });
	app.logger.info({ host, port }, 'Application running');
}
