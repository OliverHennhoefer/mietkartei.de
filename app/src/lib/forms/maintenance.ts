import { today } from '../dates';
import { equipmentKinds } from '../server/db/schema';
import type { EquipmentInput, VisitInput } from '../server/maintenance';
import { repeatOptions } from '../task-templates';
import { FormParser } from './fields';

type Plan = { dueDate: string | null; repeatMonths: number | null };
const optional = { required: false };

function plan<T extends Plan>(parser: FormParser<T>, required: boolean): Plan {
	const dueDate = parser.date('dueDate', { required });
	const repeat = parser.oneOf(
		'repeatMonths',
		repeatOptions.map(({ months }) => String(months)),
		optional
	);
	if (repeat && !dueDate)
		parser.fail('dueDate', 'Für eine Wiederholung brauchst du den ersten Termin.');
	return { dueDate, repeatMonths: repeat ? Number(repeat) : null };
}

export function parseEquipment(form: FormData, creating: boolean) {
	const parser = new FormParser<EquipmentInput & Plan>(form);
	const input = {
		kind: parser.oneOf('kind', equipmentKinds)!,
		name: parser.text('name', { max: 120 }),
		unitId: parser.id('unitId', optional),
		location: parser.optionalText('location'),
		serialNumber: parser.optionalText('serialNumber', 100),
		installedOn: parser.date('installedOn', optional),
		serviceProviderId: parser.id('serviceProviderId', optional),
		contractNumber: parser.optionalText('contractNumber', 100),
		contractReviewOn: parser.date('contractReviewOn', optional),
		note: parser.optionalText('note', 2000)
	};
	const schedule = creating ? plan(parser, false) : null;
	if (schedule?.dueDate && input.installedOn && schedule.dueDate < input.installedOn) {
		parser.fail('dueDate', 'Die Wartung kann nicht vor dem Einbau liegen.');
	}
	return parser.resultWithValues(() => ({ input, schedule }));
}

export function parsePlan(form: FormData) {
	const parser = new FormParser<Plan & { title: string }>(form);
	const title = parser.text('title');
	const schedule = plan(parser, true);
	return parser.resultWithValues(() => ({ title, ...schedule }));
}

export function parseVisit(form: FormData, date = today()) {
	const parser = new FormParser<VisitInput>(form);
	const serviceProviderId = parser.id('serviceProviderId', optional);
	const orderedOn = parser.date('orderedOn', optional);
	const performedOn = parser.date('performedOn', optional);
	const report = parser.optionalText('report', 2000);
	if (orderedOn && !serviceProviderId)
		parser.fail('serviceProviderId', 'Wähle den beauftragten Betrieb.');
	if (orderedOn && orderedOn > date)
		parser.fail('orderedOn', 'Das Auftragsdatum liegt in der Zukunft.');
	if (performedOn && performedOn > date)
		parser.fail('performedOn', 'Die Ausführung liegt in der Zukunft.');
	if (orderedOn && performedOn && performedOn < orderedOn)
		parser.fail('performedOn', 'Die Ausführung liegt vor dem Auftrag.');
	if (report && !performedOn)
		parser.fail('performedOn', 'Gib zum Ergebnis das Datum der Ausführung an.');
	return parser.resultWithValues(() => ({ serviceProviderId, orderedOn, performedOn, report }));
}
