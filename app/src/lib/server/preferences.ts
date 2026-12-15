import { eq } from 'drizzle-orm';
import type { AmountInput } from '../money.ts';
import { hideableNavSections } from '../navigation.ts';
import type { Database } from './db/index.ts';
import { users, type Theme } from './db/schema.ts';

// Display preferences of each user; they change only how the app looks to that user.

/** Whether the user sees the small maps in the property list; true for an unknown user. */
export async function showsPropertyMaps(db: Database, userId: string): Promise<boolean> {
	const [user] = await db
		.select({ showPropertyMaps: users.showPropertyMaps })
		.from(users)
		.where(eq(users.id, userId));
	return user?.showPropertyMaps ?? true;
}

export async function setShowPropertyMaps(
	db: Database,
	userId: string,
	show: boolean
): Promise<void> {
	await db.update(users).set({ showPropertyMaps: show }).where(eq(users.id, userId));
}

/** Whether the user sees the chat assistant; true for an unknown user. */
export async function showsAssistant(db: Database, userId: string): Promise<boolean> {
	const [user] = await db
		.select({ showAssistant: users.showAssistant })
		.from(users)
		.where(eq(users.id, userId));
	return user?.showAssistant ?? true;
}

export async function setShowAssistant(db: Database, userId: string, show: boolean): Promise<void> {
	await db.update(users).set({ showAssistant: show }).where(eq(users.id, userId));
}

export async function setTheme(db: Database, userId: string, theme: Theme): Promise<void> {
	await db.update(users).set({ theme }).where(eq(users.id, userId));
}

export async function setAmountInput(
	db: Database,
	userId: string,
	amountInput: AmountInput
): Promise<void> {
	await db.update(users).set({ amountInput }).where(eq(users.id, userId));
}

/** The sidebar sections the user hid; none for an unknown user. */
export async function hiddenNavSections(db: Database, userId: string): Promise<string[]> {
	const [user] = await db
		.select({ hidden: users.hiddenNavSections })
		.from(users)
		.where(eq(users.id, userId));
	// Only sections that may still be hidden: one made essential later shows again.
	return hideableNavSections(user?.hidden ?? []);
}

/** Hides the given sidebar sections and shows all others; paths of no optional section are ignored. */
export async function setHiddenNavSections(
	db: Database,
	userId: string,
	hidden: readonly unknown[]
): Promise<void> {
	await db
		.update(users)
		.set({ hiddenNavSections: hideableNavSections(hidden) })
		.where(eq(users.id, userId));
}
