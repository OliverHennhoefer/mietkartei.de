<script lang="ts" module>
	export type IconName =
		| 'building'
		| 'people'
		| 'file'
		| 'wallet'
		| 'card'
		| 'bank'
		| 'receipt'
		| 'folder'
		| 'settings'
		| 'help'
		| 'logout'
		| 'menu'
		| 'close'
		| 'plus'
		| 'pencil'
		| 'minus'
		| 'link'
		| 'lock'
		| 'undo'
		| 'clock'
		| 'move-horizontal'
		| 'list'
		| 'search'
		| 'arrow-left'
		| 'arrow-right'
		| 'check'
		| 'alert'
		| 'info'
		| 'user'
		| 'trend'
		| 'history'
		| 'download'
		| 'key'
		| 'calendar'
		| 'bell'
		| 'coins'
		| 'pie'
		| 'bars'
		| 'percent'
		| 'gauge'
		| 'chevron-right'
		| 'chevrons'
		| 'map'
		| 'eye'
		| 'eye-off'
		| 'wrench'
		| 'message'
		| 'mail'
		| 'send'
		| 'robot'
		| 'update'
		| 'paperclip'
		| 'mic'
		| 'trash'
		| 'stop';
</script>

<script lang="ts">
	let { name, size = 18 }: { name: IconName; size?: number } = $props();

	const paths: Record<IconName, string> = {
		building:
			'M4 21V5a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v16M17 9h2a1 1 0 0 1 1 1v11M2 21h20M8 7h1m3 0h1M8 11h1m3 0h1M8 15h1m3 0h1M9 21v-3h3v3',
		people:
			'M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2m20 0v-2a4 4 0 0 0-3-3.87M13 3.13a4 4 0 0 1 0 7.75M13 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0',
		file: 'M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8ZM14 2v6h6M8 13h8m-8 4h5',
		wallet:
			'M20 8V5a2 2 0 0 0-2-2H6a3 3 0 0 0 0 6h14a1 1 0 0 1 1 1v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6m18 7h-5v4h5',
		card: 'M4 5h16a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2ZM2 10h20M6 15h4',
		bank: 'm3 9 9-6 9 6ZM3 21h18M5 12v6m7-6v6m7-6v6',
		receipt: 'M4 3v18l4-2 4 2 4-2 4 2V3l-4 2-4-2-4 2ZM8 9h8m-8 4h8m-8 4h4',
		folder: 'M3 7V5a2 2 0 0 1 2-2h5l2 3h7a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2ZM3 9h18',
		settings:
			'M20 7h-9m-4 0H4m16 10h-3m-4 0H4M11 7a2 2 0 1 1-4 0 2 2 0 0 1 4 0M17 17a2 2 0 1 1-4 0 2 2 0 0 1 4 0',
		help: 'M9.1 9a3 3 0 0 1 5.8 1c0 2-3 3-3 3m.1 4h.01M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0',
		logout: 'M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4m7 14 5-5-5-5m5 5H9',
		menu: 'M4 6h16M4 12h16M4 18h16',
		close: 'm6 6 12 12M6 18 18 6',
		plus: 'M12 5v14M5 12h14',
		pencil:
			'M3 21l1.2-5L16.8 3.4a2 2 0 0 1 2.8 0l1 1a2 2 0 0 1 0 2.8L8 19.8 3 21ZM14.5 5.7l3.8 3.8',
		minus: 'M5 12h14',
		link: 'M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7.1-7.1l-1.7 1.7M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7.1 7.1l1.7-1.7',
		lock: 'M5 10h14v11H5zM8 10V7a4 4 0 1 1 8 0v3M12 14v3',
		undo: 'M3 10l5-5m-5 5 5 5M3 10h11a5 5 0 0 1 0 10h-3',
		clock: 'M21.5 12a9.5 9.5 0 1 1-19 0 9.5 9.5 0 0 1 19 0M12 6v6l4 2',
		'move-horizontal': 'M2 12h20m-5-5 5 5-5 5M7 7l-5 5 5 5',
		list: 'M8 5h13M8 12h13M8 19h13M3 5h1M3 12h1M3 19h1',
		search: 'm21 21-4.35-4.35M19 11a8 8 0 1 1-16 0 8 8 0 0 1 16 0',
		'arrow-left': 'M19 12H5m5-5-5 5 5 5',
		'arrow-right': 'M5 12h14m-5-5 5 5-5 5',
		check: 'm5 12 4 4L19 6',
		'chevron-right': 'm9 6 6 6-6 6',
		chevrons: 'm7 15 5 5 5-5M7 9l5-5 5 5',
		eye: 'M2.06 12.35a1 1 0 0 1 0-.7 10.75 10.75 0 0 1 19.88 0 1 1 0 0 1 0 .7 10.75 10.75 0 0 1-19.88 0M15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0',
		'eye-off':
			'M10.73 5.08a10.74 10.74 0 0 1 11.21 6.57 1 1 0 0 1 0 .7 10.75 10.75 0 0 1-1.45 2.49M14.08 14.16a3 3 0 0 1-4.24-4.24M17.48 17.5A10.75 10.75 0 0 1 2.06 12.35a1 1 0 0 1 0-.7 10.75 10.75 0 0 1 4.45-5.14M2 2l20 20',
		map: 'M9 4 3 6v14l6-2 6 2 6-2V4l-6 2-6-2Zm0 0v14m6-12v14',
		wrench:
			'M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94Z',
		alert: 'm12 3 10 18H2ZM12 9v4m0 4h.01',
		info: 'M12 11v6m0-10h.01M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0',
		coins:
			'M12 8c4.4 0 8-1.3 8-3s-3.6-3-8-3-8 1.3-8 3 3.6 3 8 3ZM4 5v6c0 1.7 3.6 3 8 3s8-1.3 8-3V5M4 11v6c0 1.7 3.6 3 8 3s8-1.3 8-3v-6',
		pie: 'M21 12a9 9 0 1 1-9-9v9ZM15 3.5A9 9 0 0 1 20.5 9H15Z',
		bars: 'M3 21h18M6 17v-6m6 6V5m6 12V9',
		percent:
			'M19 5 5 19M6.5 9a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5Zm11 11a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5Z',
		gauge: 'M12 14l4-4M3.34 19a10 10 0 1 1 17.32 0',
		user: 'M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2M16 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0',
		trend: 'm22 7-8.5 8.5-5-5L2 17M16 7h6v6',
		history: 'M3 12a9 9 0 1 0 3-6.7L3 8M3 3v5h5M12 7v5l4 2',
		download: 'M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4M7 10l5 5 5-5M12 15V3',
		key: 'm15.5 7.5 3 3L22 7l-3-3m2-2-9.6 9.6M7.5 21a5.5 5.5 0 1 0 0-11 5.5 5.5 0 0 0 0 11Z',
		calendar:
			'M5 4h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2ZM16 2v4M8 2v4M3 10h18',
		bell: 'M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9M13.73 21a2 2 0 0 1-3.46 0',
		message: 'M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2Z',
		mail: 'M4 6h16v12H4zM4 7l8 6 8-6',
		send: 'M22 2 11 13M22 2l-7 20-4-9-9-4Z',
		robot:
			'M7 7h10a3 3 0 0 1 3 3v8a3 3 0 0 1-3 3H7a3 3 0 0 1-3-3v-8a3 3 0 0 1 3-3ZM12 7V4.6M13.2 3.4a1.2 1.2 0 1 1-2.4 0 1.2 1.2 0 0 1 2.4 0M9 12.5v2M15 12.5v2M10 17.5h4M2 12.5v3M22 12.5v3',
		update: 'M21 12a9 9 0 1 1-3.2-6.9M21 3v6h-6M12 16V8m-3 3 3-3 3 3',
		paperclip:
			'M21.44 11.05l-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48',
		mic: 'M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3ZM19 10v2a7 7 0 0 1-14 0v-2M12 19v3M8 22h8',
		trash:
			'M3 6h18M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6M10 11v6M14 11v6',
		stop: 'M6 6h12v12H6z'
	};
</script>

<svg
	class="icon"
	width={size}
	height={size}
	viewBox="0 0 24 24"
	fill="none"
	stroke="currentColor"
	stroke-width="1.6"
	stroke-linecap="round"
	stroke-linejoin="round"
	aria-hidden="true"
>
	<path d={paths[name]} />
</svg>
