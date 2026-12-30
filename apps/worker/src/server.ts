import './instrument';
import { serve } from 'inngest/node';
import { createInngestServer, getEnv, logger } from '@scribe/core';
import { inngest } from './inngest/client';
import { functions } from './functions';

// A setting that is missing must stop the deploy, not every job after it.
getEnv();

const handler = serve({ client: inngest, functions });
const port = Number(process.env.WORKER_PORT ?? 4100);

createInngestServer(handler).listen(port, () => {
  logger.info({ port }, 'Plurafold worker listening (Inngest functions served)');
});
