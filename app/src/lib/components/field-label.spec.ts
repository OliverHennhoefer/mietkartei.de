import { readdirSync, readFileSync } from 'node:fs';
import { parse, type AST } from 'svelte/compiler';
import { describe, expect, it } from 'vitest';

// FieldLabel only renders the optional chip when a label ends with exactly " (optional)".
// Labels such as "Regelfrist ab (Jahr, optional)" display plain text instead of the chip.

const OPTIONAL_SUFFIX = ' (optional)';
const LABELED_COMPONENTS = new Set(['Field', 'MultiSelect', 'PasswordField']);

function filesIn(folder: string): string[] {
	return readdirSync(folder, { withFileTypes: true }).flatMap((entry) =>
		entry.isDirectory() ? filesIn(`${folder}/${entry.name}`) : [`${folder}/${entry.name}`]
	);
}

/** Static string candidates inside a component's `label` attribute. */
function labelStrings(value: AST.Attribute['value']): string[] {
	if (value === true) return [];
	const parts = Array.isArray(value) ? value : [value];
	if (parts.length === 1 && parts[0].type === 'ExpressionTag') {
		return stringExpressions(parts[0].expression);
	}
	return [parts.map((part) => (part.type === 'Text' ? part.data : '*')).join('')];
}

function stringExpressions(node: unknown): string[] {
	if (node === null || typeof node !== 'object') return [];
	if ('type' in node) {
		if (node.type === 'Literal' && 'value' in node && typeof node.value === 'string') {
			return [node.value];
		}
		if (node.type === 'TemplateLiteral' && 'quasis' in node && Array.isArray(node.quasis)) {
			const text = node.quasis
				.map((quasi: { value?: { cooked?: string | null } }) => quasi.value?.cooked ?? '')
				.join('*');
			return [text];
		}
		if (node.type === 'ConditionalExpression' && 'consequent' in node && 'alternate' in node) {
			return [...stringExpressions(node.consequent), ...stringExpressions(node.alternate)];
		}
	}
	return [];
}

function fieldLabelsIn(node: unknown): string[] {
	if (Array.isArray(node)) return node.flatMap(fieldLabelsIn);
	if (node === null || typeof node !== 'object') return [];
	const labels: string[] = [];
	if (
		'type' in node &&
		node.type === 'Component' &&
		'name' in node &&
		typeof node.name === 'string' &&
		LABELED_COMPONENTS.has(node.name) &&
		'attributes' in node &&
		Array.isArray(node.attributes)
	) {
		for (const attr of node.attributes as AST.Attribute[]) {
			if (attr.type === 'Attribute' && attr.name === 'label') {
				labels.push(...labelStrings(attr.value));
			}
		}
	}
	return [...labels, ...Object.values(node).flatMap(fieldLabelsIn)];
}

function invalidOptionalLabels(source: string): string[] {
	return fieldLabelsIn(parse(source, { modern: true }).fragment).filter(
		(label) => /\boptional\b/i.test(label) && !label.endsWith(OPTIONAL_SUFFIX)
	);
}

const svelteFiles = filesIn('src').filter((file) => file.endsWith('.svelte'));

describe('FieldLabel optional suffix contract', () => {
	it('flags malformed optional suffixes in field labels', () => {
		const sample =
			'<Field label="Regelfrist ab (Jahr, optional)" />' +
			'<Field label="Regelfrist ab (Jahr) (optional)" />' +
			'<Field label="Betrag in {unit} (optional)" />' +
			'<Field label="Betrag in {unit}, optional" />' +
			'<MultiSelect label={`Extras ${x} (optional)`} />' +
			'<PasswordField label={isOptional ? "Passwort (optional)" : "Passwort"} />';
		expect(invalidOptionalLabels(sample)).toEqual([
			'Regelfrist ab (Jahr, optional)',
			'Betrag in *, optional'
		]);
	});

	it('uses the " (optional)" suffix in FieldLabel.svelte', () => {
		const source = readFileSync('src/lib/components/FieldLabel.svelte', 'utf8');
		expect(source).toContain(`const suffix = '${OPTIONAL_SUFFIX}';`);
	});

	it('uses the " (optional)" suffix for optional field labels across all components', () => {
		const optionalLabels: string[] = [];
		const invalid: { file: string; label: string }[] = [];
		for (const file of svelteFiles) {
			const labels = fieldLabelsIn(parse(readFileSync(file, 'utf8'), { modern: true }).fragment);
			for (const label of labels) {
				if (!/\boptional\b/i.test(label)) continue;
				optionalLabels.push(label);
				if (!label.endsWith(OPTIONAL_SUFFIX)) {
					invalid.push({ file, label });
				}
			}
		}
		// Guard against the AST scan silently stopping to match labels.
		expect(optionalLabels.length).toBeGreaterThan(50);
		expect(optionalLabels).toContain('Regelfrist ab (Jahr) (optional)');
		expect(invalid).toEqual([]);
	});
});
