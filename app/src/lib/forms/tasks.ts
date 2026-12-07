import { taskCategoryLabels } from '../labels';
import type { TaskCategory } from '../server/db/schema';
import type { TaskInput } from '../server/tasks';
import { repeatOptions } from '../task-templates';
import { FormParser, type FieldErrors, type ParseResultWithValues } from './fields';

// Parses the task form. The link is one select over properties and leases, so its value carries
// the kind: `property:<id>` or `lease:<id>`. Whether the id belongs to the account is checked by
// the server module, not here.

/** The fields of the form: the task's columns plus the combined link select. */
export type TaskForm = TaskInput & { link: string };

export type TaskFormErrors = FieldErrors<TaskForm>;

/** The success branch keeps the raw values too, so an action can re-render after a later refusal. */
export type TaskParseResult = ParseResultWithValues<TaskInput, TaskForm>;

export const linkValue = (kind: 'property' | 'lease', id: string) => `${kind}:${id}`;

// From the label table rather than the schema: the task form component imports this module.
const taskCategories = Object.keys(taskCategoryLabels) as TaskCategory[];
const repeatValues = repeatOptions.map((option) => String(option.months));

export function parseTask(form: FormData): TaskParseResult {
	const parser = new FormParser<TaskForm>(form);

	const title = parser.text('title');
	const category = parser.oneOf('category', taskCategories, { required: false }) ?? 'other';
	const dueDate = parser.date('dueDate', { required: false });
	const repeat = parser.oneOf('repeatMonths', repeatValues, { required: false });
	const repeatMonths = repeat ? Number(repeat) : null;
	if (repeatMonths && !dueDate) {
		parser.fail('dueDate', 'Eine wiederkehrende Aufgabe braucht ein Fälligkeitsdatum.');
	}
	const note = parser.optionalText('note', 2000);
	const serviceProvider = parser.raw('serviceProviderId');
	if (serviceProvider && !/^[\w-]{1,64}$/.test(serviceProvider)) {
		parser.fail('serviceProviderId', 'Bitte wähle einen gültigen Eintrag aus.');
	}
	const serviceProviderId = serviceProvider || null;

	const link = parser.taggedId('link', ['property', 'lease']);
	const propertyId = link?.kind === 'property' ? link.id : null;
	const leaseId = link?.kind === 'lease' ? link.id : null;

	return parser.resultWithValues(() => ({
		title,
		category,
		dueDate,
		repeatMonths,
		propertyId,
		leaseId,
		serviceProviderId,
		note
	}));
}
