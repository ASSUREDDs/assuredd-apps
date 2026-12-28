import { expect, it } from 'vitest';
import { MODULE_METADATA } from '@nestjs/common/constants';

import { AbandonedVisitJob } from '@infrastructure/visits/abandoned-visit.job';
import { TrackRetentionJob } from '@infrastructure/visits/track-retention.job';

import { VisitsModule } from './visits.module';

it('starts the jobs of the visits', () => {
    const providers = Reflect.getMetadata(MODULE_METADATA.PROVIDERS, VisitsModule);
    expect(providers).toEqual(expect.arrayContaining([AbandonedVisitJob, TrackRetentionJob]));
});
