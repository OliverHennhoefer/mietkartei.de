import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { test as setup } from '@playwright/test';
import { ownerFile } from './journeys.config';
import { seedUser } from './seed';

setup('seed owner once for all browser projects', async ({ request }) => {
	const { id } = await seedUser(request, {
		email: `${crypto.randomUUID()}@example.org`,
		password: crypto.randomUUID(),
		role: 'owner'
	});
	mkdirSync(dirname(ownerFile), { recursive: true });
	writeFileSync(ownerFile, JSON.stringify({ id }));
});
