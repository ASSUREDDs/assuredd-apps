import type { TestProject } from 'vitest/node';

import { createApi, ROUTE_FROM, ROUTE_TO } from './api';

export default async function setup(project: TestProject): Promise<void> {
    const { apiUrl, needsRoutes } = project.config.provide;
    if (!apiUrl) throw new Error('apiUrl is not provided by the config');
    const api = createApi(apiUrl);
    const { auth } = await api.registerCourier();
    const { status } = await api.call({
        method: 'POST',
        path: '/routes',
        authorization: `Bearer ${auth.accessToken}`,
        body: { from: ROUTE_FROM, to: ROUTE_TO },
    });
    const hasRoutes = status !== 503;
    if (needsRoutes && !hasRoutes) throw new Error('Valhalla runs, but the API cannot reach it');

    project.provide('hasRoutes', hasRoutes);
    console.log(`Contract tests against ${apiUrl}, route checks are ${hasRoutes ? 'on' : 'skipped: the API has no router'}`);
}
