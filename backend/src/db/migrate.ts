import { runMigrations, logger } from "@specific-dev/framework";

runMigrations({ logger })
  .then(() => process.exit(0))
  .catch((error) => {
    logger.error(error, 'Database migration failed');
    process.exit(1);
  });
