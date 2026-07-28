import { createApplication } from '@specific-dev/framework';
import { loadEnvFile } from 'node:process';
import { fileURLToPath } from 'node:url';
import * as appSchema from './db/schema/schema.js';
import * as authSchema from './db/schema/auth-schema.js';
import { initializeEncryption } from './config/encryption.js';
import { registerOandaRoutes } from './routes/oanda.js';
import { registerTradingRoutes } from './routes/trading.js';

try {
	loadEnvFile(fileURLToPath(new URL('../.env', import.meta.url)));
} catch (error) {
	if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
}

const schema = { ...appSchema, ...authSchema };

export const app = await createApplication(schema);

export type App = typeof app;

// Initialize encryption after loading environment secrets.
initializeEncryption();

// Enable authentication
app.withAuth();

// Register routes
await registerOandaRoutes(app);
await registerTradingRoutes(app);

await app.run();
app.logger.info('Application running');
