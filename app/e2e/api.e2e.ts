import { expect, request, test, type Page } from '@playwright/test';
import { today } from '../src/lib/dates';
import { pdfText } from './pdf-text';
import { seedForeignLease, seedLease } from './seed';

// The owner creates an API key on its settings page; a client without the browser's cookies then
// reads through the REST API and the MCP server with it, and the key is revoked again. A key that
// may write adds a task and a Terminvergabe through the MCP server.

const suffix = crypto.randomUUID().slice(0, 6);
const keyName = `Claude ${suffix}`;

test('creates an API key, reads with it through REST and MCP, and revokes it', async ({
	page,
	baseURL
}) => {
	const own = await seedLease(page.request, { property: { name: `API-Haus ${suffix}` } });
	const foreign = await seedForeignLease(page.request);

	await page.goto('/einstellungen/ki-assistenten');
	await expect(page.getByRole('heading', { level: 1, name: 'KI-Assistenten' })).toBeVisible();
	await page.getByRole('link', { name: 'Neuer Schlüssel' }).click();
	await page.getByLabel('Name').fill(keyName);
	await page.getByRole('button', { name: 'Schlüssel anlegen' }).click();
	const shown = page.locator('.created .key code');
	await expect(shown).toHaveText(/^mk_[\w-]{43}$/);
	const key = (await shown.textContent())!;
	await expect(
		page.getByText(`claude mcp add --transport http mietkartei ${baseURL}/mcp`)
	).toBeVisible();
	const row = page
		.getByRole('table', { name: 'API-Schlüssel' })
		.getByRole('row', { name: keyName });
	await expect(row).toContainText('Nur lesen');
	await expect(row).toContainText(key.slice(0, 9));

	// A client of its own: no session cookie, only the key (and the client address the server
	// reads, see playwright.config.ts).
	const client = await request.newContext({
		baseURL,
		extraHTTPHeaders: { authorization: `Bearer ${key}`, 'cf-connecting-ip': '192.0.2.7' }
	});
	const leases = await client.get('/api/v1/leases');
	expect(leases.status()).toBe(200);
	const ids = ((await leases.json()).data as { id: string }[]).map((lease) => lease.id);
	expect(ids).toContain(own.leaseId);
	expect(ids).not.toContain(foreign.leaseId);
	expect((await client.get(`/api/v1/leases/${foreign.leaseId}`)).status()).toBe(404);
	expect((await client.post('/api/v1/appointments', { data: { title: 'Wartung' } })).status()).toBe(
		403
	);

	const rpc = (body: Record<string, unknown>) =>
		client.post('/mcp', {
			data: { jsonrpc: '2.0', ...body },
			headers: { accept: 'application/json, text/event-stream' }
		});
	const init = await rpc({
		id: 1,
		method: 'initialize',
		params: { protocolVersion: '2025-06-18' }
	});
	expect(await init.json()).toMatchObject({ result: { serverInfo: { name: 'mietkartei' } } });
	expect((await rpc({ method: 'notifications/initialized' })).status()).toBe(202);
	const called = await rpc({
		id: 2,
		method: 'tools/call',
		params: { name: 'get_lease', arguments: { id: own.leaseId } }
	});
	const result = (await called.json()).result;
	expect(result.isError).toBeUndefined();
	expect(JSON.parse(result.content[0].text)).toMatchObject({ id: own.leaseId, baseRent: 60000 });

	// The browser's session alone does not open the API.
	expect((await page.request.get('/api/v1/leases')).status()).toBe(401);

	page.once('dialog', (dialog) => dialog.accept());
	await row.getByRole('button', { name: 'Widerrufen' }).click();
	await expect(page.getByText('Der Zugriff wurde widerrufen.')).toBeVisible();
	expect((await client.get('/api/v1/leases')).status()).toBe(401);
	await client.dispose();
});

async function writeClient(page: Page, baseURL: string | undefined, name: string) {
	await page.goto('/einstellungen/ki-assistenten?neu');
	await page.getByLabel('Name').fill(`${name} ${suffix}`);
	await page.getByLabel('Rechte').selectOption({ label: 'Lesen und schreiben' });
	await page.getByRole('button', { name: 'Schlüssel anlegen' }).click();
	const key = (await page.locator('.created .key code').textContent())!;

	return request.newContext({
		baseURL,
		extraHTTPHeaders: { authorization: `Bearer ${key}`, 'cf-connecting-ip': '192.0.2.7' }
	});
}

test('lets an assistant with a write key add a task that the page then shows', async ({
	page,
	baseURL
}) => {
	const title = `Rauchmelder prüfen ${suffix}`;
	const client = await writeClient(page, baseURL, 'Schreiben');
	const called = await client.post('/mcp', {
		data: {
			jsonrpc: '2.0',
			id: 1,
			method: 'tools/call',
			params: { name: 'create_task', arguments: { title, dueDate: '2030-01-15' } }
		}
	});
	expect((await called.json()).result.isError).toBeUndefined();
	await client.dispose();

	await page.goto('/aufgaben');
	await expect(page.getByRole('list', { name: 'Offene Aufgaben' })).toContainText(title);
});

test('creates a Terminvergabe via MCP and shares the same schedule and link across REST and the page', async ({
	page,
	baseURL
}) => {
	const client = await writeClient(page, baseURL, 'Termine');
	const call = async (name: string, args: Record<string, unknown>) => {
		const response = await client.post('/mcp', {
			data: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }
		});
		const { result } = await response.json();
		expect(result.isError).toBeUndefined();
		return result.structuredContent;
	};
	const title = `Zählerablesung ${suffix}`;
	const { id } = await call('create_appointment', { title });
	const date = `${Number(today().slice(0, 4)) + 1}-03-01`;
	const block = { date, from: '10:00', to: '11:00', minutes: 20, capacity: 1 };
	expect(await call('add_appointment_slots', { id, ...block })).toMatchObject({ slotsAdded: 3 });
	const path = `/api/v1/appointments/${id}`;
	const repeated = await client.post(`${path}/slots`, { data: block });
	expect((await repeated.json()).data).toMatchObject({ slotsAdded: 0 });
	const summary = { id, title, slotCount: 3, freeCount: 3 };
	expect((await call('list_appointments', {})).items).toContainEqual(
		expect.objectContaining(summary)
	);
	const list = await client.get('/api/v1/appointments');
	expect((await list.json()).data).toContainEqual(expect.objectContaining(summary));
	const detail = await call('get_appointment', { id, includeBookingUrl: true });
	expect(detail.bookingUrl).toMatch(/\/t\/[a-z2-9]{4}(-[a-z2-9]{4}){2}$/);
	const viaRest = await client.get(`${path}?includeBookingUrl=true`);
	expect((await viaRest.json()).data).toEqual(detail);
	await client.dispose();

	await page.goto(`/fristen/termine/${id}`);
	await expect(page.getByRole('heading', { name: title })).toBeVisible();
	await expect(page.getByLabel('Link zur Terminbuchung')).toHaveValue(detail.bookingUrl);
});

test('downloads the same approved letter through REST as in the app', async ({ page, baseURL }) => {
	const year = Number(today().slice(0, 4)) - 1;
	const periodStart = `${year}-01-01`;
	const { propertyId, leaseId } = await seedLease(page.request, {
		lease: { startDate: periodStart, letterLanguage: 'en' }
	});
	const period = { propertyId, periodStart, periodEnd: `${year}-12-31` };
	const client = await writeClient(page, baseURL, 'Abrechnung');
	try {
		const categories = await (await client.get('/api/v1/cost-categories')).json();
		const categoryId = categories.data.find(
			(row: { betrkvItem: number }) => row.betrkvItem === 1
		).id;
		const item = await client.post('/api/v1/cost-items', {
			data: { ...period, categoryId, description: `Grundsteuer ${suffix}`, amount: 45000 }
		});
		expect(item.status()).toBe(200);
		const draft = await client.post('/api/v1/statements', { data: period });
		expect(draft.status()).toBe(200);
		const id = (await draft.json()).data.id;
		const path = `/api/v1/statements/${id}`;
		const url = `${path}/leases/${leaseId}/pdf`;
		expect((await client.get(url)).status()).toBe(404);
		const { recipientVersion } = (await (await client.get(path)).json()).data;
		const approval = await client.post(`${path}/approve`, { data: { recipientVersion } });
		expect(approval.status()).toBe(200);
		const result = await client.get(url);
		expect(result.status()).toBe(200);
		const web = await page.request.get(`/betriebskosten/abrechnungen/${id}/pdf/${leaseId}`);
		expect(result.headers()['content-disposition']).toBe(web.headers()['content-disposition']);
		const text = await pdfText(await result.body());
		expect(text).toContain(`Grundsteuer ${suffix}`);
		expect(text).toContain('English Translation');
		expect(text).toBe(await pdfText(await web.body()));
	} finally {
		await client.dispose();
	}
});

test('takes a document upload of a script, without a browser, into the inbox', async ({
	page,
	baseURL
}) => {
	const name = `Rechnung Paperless ${suffix}`;
	await page.goto('/einstellungen/ki-assistenten?neu');
	await page.getByLabel('Name').fill(`Paperless ${suffix}`);
	await page.getByLabel('Rechte').selectOption({ label: 'Lesen und schreiben' });
	await page.getByRole('button', { name: 'Schlüssel anlegen' }).click();
	const key = (await page.locator('.created .key code').textContent())!;

	// As curl -F sends it: multipart, with the key and without an Origin.
	const client = await request.newContext({
		baseURL,
		extraHTTPHeaders: { authorization: `Bearer ${key}`, 'cf-connecting-ip': '192.0.2.8' }
	});
	const uploaded = await client.post('/api/v1/documents', {
		multipart: {
			file: { name: 'beleg.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4 x') },
			name,
			requestId: crypto.randomUUID()
		}
	});
	expect(uploaded.status()).toBe(200);
	expect((await uploaded.json()).data).toMatchObject({ name: `${name}.pdf`, propertyId: null });
	await client.dispose();

	await page.goto('/dokumente?unassigned=1');
	const table = page.getByRole('table', { name: 'Dokumente' });
	await expect(table).toContainText(`${name}.pdf`);

	// Its dialog offers the links; deleted again, so the account's export keeps its one document.
	await table.getByRole('link', { name: `${name}.pdf`, exact: true }).click();
	const dialog = page.getByRole('dialog', { name: `${name}.pdf` });
	await expect(dialog.getByLabel('Ausgabe')).toBeVisible();
	page.once('dialog', (confirm) => confirm.accept());
	await dialog.getByRole('button', { name: 'Löschen' }).click();
	await expect(table.getByRole('link', { name: `${name}.pdf`, exact: true })).toHaveCount(0);
});
