import { describe, expect, it } from 'vitest';
import { modulesPath, qrPath } from './qr';

describe('modulesPath', () => {
	it('draws one rectangle per run of dark modules in a row', () => {
		const modules = [
			[true, true, false, true],
			[false, false, false, false],
			[false, true, true, true]
		];
		expect(modulesPath(modules)).toBe('M0 0h2v1h-2zM3 0h1v1h-1zM1 2h3v1h-3z');
	});
});

describe('qrPath', () => {
	it('gives the size in modules and a path of runs', () => {
		const { size, path } = qrPath('https://example.org');
		expect(size).toBeGreaterThan(20);
		expect(path).toMatch(/^(M\d+ \d+h\d+v1h-\d+z)+$/);
	});
});
