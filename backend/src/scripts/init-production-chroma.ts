import { ChromaMemoryHub } from '../services/chroma-memory-hub.js';
import { loadEnvFile } from 'node:process';

const configuredEnvPath = process.env.DOTENV_CONFIG_PATH?.trim();
if (configuredEnvPath) loadEnvFile(configuredEnvPath);

export async function prepareProductionDatabase(): Promise<void> {
  const memoryHub = new ChromaMemoryHub();
  if (!memoryHub.enabled) {
    throw new Error(
      'Configure CHROMA_URL or CHROMA_SERVER_HOST and CHROMA_SERVER_HTTP_PORT'
    );
  }

  await memoryHub.initCollections();
  console.log('Production ChromaDB collections are ready. Existing memory was preserved.');
}

if (import.meta.url === `file://${process.argv[1]}`) {
  prepareProductionDatabase().catch((error) => {
    console.error('Production ChromaDB initialization failed:', error);
    process.exitCode = 1;
  });
}