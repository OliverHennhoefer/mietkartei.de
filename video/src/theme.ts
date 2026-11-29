// The palette and type of the app (app/src/app.css) and the website (website/styles.css).
export const color = {
	paper: '#ffffff',
	ink: '#202020',
	muted: '#6b6b6b',
	faint: '#a3a3a3',
	line: '#e8e8e8',
	sidebar: '#f7f7f7',
	subtle: '#fafafa',
	hover: '#f0f0f0',
	navTile: '#ebebeb',
	danger: '#b4332a',
	dangerSubtle: '#fbf1f0',
	dangerBorder: '#ecc9c5',
	success: '#2f7a4b',
	successSubtle: '#f0f7f2',
	chartExpense: '#8c8c8c',
	highlight: '#F5FF00',
	night: '#121212',
	nightLine: '#2c2c2c',
	nightMuted: '#8d8d8d'
} as const;

export const fontFamily = 'Geist, sans-serif';

export const VIDEO = { width: 1920, height: 1080, fps: 60 } as const;

/** Box shadow of a raised panel: almost flat, as in the app, with a soft contact shadow for depth. */
export const shadow = {
	card: '0 1px 2px rgb(0 0 0 / 4%)',
	raised: '0 1px 2px rgb(0 0 0 / 5%), 0 18px 48px -12px rgb(0 0 0 / 14%)',
	lifted: '0 1px 2px rgb(0 0 0 / 6%), 0 32px 80px -16px rgb(0 0 0 / 22%)',
	nav: '0 0 0 1px rgb(0 0 0 / 5%), 0 4px 14px rgb(0 0 0 / 7%)'
} as const;
