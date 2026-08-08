import { fileURLToPath } from 'node:url';
import { loadScriptEnvironment } from '../config/load-script-environment.js';
import { ChromaMemoryHub } from '../services/chroma-memory-hub.js';
import dashboard from '../services/dashboard.js';
import {
  deletePreviewIntent,
  readPreviewIntents,
} from '../services/redis-context-service.js';

export class ChromaMentorWorker {
  private readonly memory = new ChromaMemoryHub();
  private running = false;
  private lastId = '0-0';

  async runOnce(): Promise<number> {
    if (!this.memory.enabled) {
      throw new Error('CHROMA_URL must be configured for the mentor worker');
    }
    const messages = await readPreviewIntents(this.lastId);
    for (const message of messages) {
      await this.memory.commitExecutionMetrics(
        `preview-intent-${message.id}`,
        message.intent.pair,
        message.intent.spreadPips,
        message.intent.adverseSlippagePips
      );
      await deletePreviewIntent(message.id);
      this.lastId = message.id;
    }
    return messages.length;
  }

  async run(): Promise<void> {
    if (this.running) return;
    this.running = true;
    await this.memory.initCollections();
    dashboard.logExecution('[Launch] ChromaDB mentor stream activated.', 'SUCCESS');
    while (this.running) {
      try {
        await this.runOnce();
      } catch (error) {
        dashboard.logExecution(
          `[Mentor Error] ${error instanceof Error ? error.message : String(error)}`,
          'ERROR'
        );
        await new Promise((resolve) => setTimeout(resolve, 250));
      }
    }
  }

  stop(): void {
    this.running = false;
  }
}

async function startWorker(): Promise<void> {
  loadScriptEnvironment();
  const worker = new ChromaMentorWorker();
  process.once('SIGTERM', () => worker.stop());
  process.once('SIGINT', () => worker.stop());
  await worker.run();
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  startWorker().catch((error) => {
    dashboard.logExecution(
      `[Mentor Fatal] ${error instanceof Error ? error.message : String(error)}`,
      'ERROR'
    );
    process.exitCode = 1;
  });
}
