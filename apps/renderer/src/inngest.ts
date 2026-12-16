import { EventSchemas, Inngest } from 'inngest';
import {
  PIPELINE_EVENTS,
  AssetRenderRequestedDataSchema,
  AssetRenderedDataSchema,
} from '@scribe/core';

export const rendererInngest = new Inngest({
  id: 'scribe-renderer',
  schemas: new EventSchemas().fromZod({
    [PIPELINE_EVENTS.assetRenderRequested]: { data: AssetRenderRequestedDataSchema },
    [PIPELINE_EVENTS.assetRendered]: { data: AssetRenderedDataSchema },
  }),
});
