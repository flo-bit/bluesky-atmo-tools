<script lang="ts">
	import { tick } from 'svelte';
	import { Icon } from '@atmo-dev/kit';
	import {
		AtSign,
		Layers,
		Calendar,
		Check,
		History,
		Image,
		Languages,
		Link,
		MessageCircleOff,
		Reply,
		Search,
		Heart,
		Repeat2,
		MessageCircle,
		Hash,
		Quote,
		Minus,
		User,
		Users,
		Video,
		X,
		type IconNode
	} from '@sketchyicons/svelte';
	import DayCalendar from './DayCalendar.svelte';
	import In from './In.svelte';
	import {
		options,
		queryParts,
		replaceToken,
		toggle,
		tokenAt,
		typedValue,
		type IconKey,
		type Row
	} from './search-box';
	import type { Library } from './library.svelte';
	import { parse } from './query';
	const icons: Record<IconKey, IconNode> = {
		acted: Calendar,
		before: Calendar,
		likes: Heart,
		reposts: Repeat2,
		replies: MessageCircle,
		tag: Hash,
		url: Link,
		'has:link': Link,
		'has:image': Image,
		'has:quote': Quote,
		phrase: Quote,
		exclude: Minus,
		from: User,
		mentions: AtSign,
		since: Calendar,
		until: Calendar,
		lang: Languages,
		domain: Link,
		'from:me': User,
		'from:following': Users,
		'has:media': Image,
		'has:video': Video,
		'is:reply': Reply,
		'-is:reply': MessageCircleOff
	};
	let {
		library,
		effective,
		text,
		include,
		preference,
		input = $bindable(),
		change,
		submit,
		recents,
		forget
	}: {
		library: Library;
		effective: string;
		text: string;
		include: boolean;
		preference: (v: boolean) => void;
		input?: HTMLInputElement;
		change: (text: string, commit?: boolean, undoOrRedo?: boolean) => void;
		submit: (text: string) => void;
		recents: string[];
		forget: (query: string) => void;
	} = $props();
	const id = $props.id();
	let caret = $state(0),
		active = $state(-1),
		open = $state(false),
		composing = $state(false);
	let root: HTMLDivElement,
		mirror: HTMLDivElement,
		list = $state<HTMLDivElement>();
	let where = $state(false);
	let more = $state(false);
	let browse = $state(false);
	let picking = $state<{ start: number; end: number; token: string; prefix: string }>();
	const at = $derived(
		browse && text.trim()
			? { token: '', start: text.length, end: text.length }
			: tokenAt(text, Math.min(caret, text.length))
	);
	const typed = $derived(typedValue(at.token));
	const parts = $derived(queryParts(text));
	const plainName = $derived(!typed && text === at.token && /^[\p{L}\p{N}.-]{2,}$/u.test(text));
	const looking = $derived(
		open && !where && !picking && !composing
			? plainName
				? { field: 'from' as const, value: text }
				: typed?.field && typed.field !== 'lang'
					? typed
					: undefined
			: undefined
	);
	$effect(() => {
		if (looking?.field) {
			const { value, field } = looking;
			const context = effective;
			if (plainName) {
				const timer = setTimeout(() => library.suggest(value, field, context), 120);
				return () => {
					clearTimeout(timer);
					library.suggest(null);
				};
			}
			library.suggest(value, field, context);
			return () => library.suggest(null);
		}
	});
	const rows = $derived(
		open && !where && !picking && !composing
			? options(text, at.token, recents, looking ? library.suggestions : [], more)
			: []
	);
	const current = $derived(
		active >= 0 && active < rows.length
			? active
			: typed && rows.length && rows[0].kind !== 'toggle' && !parse(at.token).filters.length
				? 0
				: -1
	);
	// Mobile keyboards may shrink the visual viewport without changing dvh.
	$effect(() => {
		if (!open || !visualViewport) return;
		const viewport = visualViewport;
		function resize() {
			root.style.setProperty(
				'--below',
				`${Math.max(80, viewport.height + viewport.offsetTop - root.getBoundingClientRect().bottom - 14)}px`
			);
		}
		resize();
		viewport.addEventListener('resize', resize);
		viewport.addEventListener('scroll', resize);
		return () => {
			viewport.removeEventListener('resize', resize);
			viewport.removeEventListener('scroll', resize);
		};
	});
	function follow() {
		if (input && mirror) mirror.scrollLeft = input.scrollLeft;
	}
	$effect(() => {
		void text;
		void tick().then(follow);
	});
	$effect(() => {
		const option = list?.querySelector<HTMLElement>(`#${CSS.escape(`${id}-${active}`)}`);
		if (!list || !option) return;
		const top = option.offsetTop - 6,
			bottom = option.offsetTop + option.offsetHeight + 6 - list.clientHeight;
		if (list.scrollTop > top) list.scrollTop = top;
		else if (list.scrollTop < bottom) list.scrollTop = bottom;
	});
	async function openCollections() {
		open = true;
		active = -1;
		picking = undefined;
		where = true;
		await tick();
		root.querySelector<HTMLElement>('.picker input')?.focus({ preventScroll: true });
	}
	function finishCollections() {
		// Leave a separator so typing the remembered word doesn't mutate the last operator.
		const last = tokenAt(text, text.length).token;
		const value = last && parse(last).filters.length ? text + ' ' : text;
		void set({ text: value, caret: value.length });
	}
	function close() {
		more = browse = false;
		where = false;
		open = false;
		active = -1;
		picking = undefined;
	}
	function note(show = true, full = false) {
		more = false;
		browse = full;
		where = false;
		caret = input?.selectionStart ?? text.length;
		active = -1;
		open = show;
		picking = undefined;
		follow();
	}
	async function set(next: { text: string; caret: number }, keepOpen = false) {
		close();
		change(next.text, !keepOpen);
		await tick();
		input?.focus({ preventScroll: true });
		input?.setSelectionRange(next.caret, next.caret);
		// setSelectionRange doesn't always reveal a programmatically inserted
		// token (particularly on mobile). Measure only after explicit choices.
		if (input && input.scrollWidth > input.clientWidth) {
			let remaining = next.caret;
			for (const span of mirror.children) {
				const node = span.firstChild;
				if (!node) continue;
				if (remaining > node.textContent!.length) {
					remaining -= node.textContent!.length;
					continue;
				}
				const range = document.createRange();
				range.setStart(node, remaining);
				range.collapse(true);
				const left = range.getBoundingClientRect().left - mirror.getBoundingClientRect().left;
				if (left < 0 || left >= input.clientWidth - 4)
					input.scrollLeft += left - input.clientWidth * 0.8;
				break;
			}
		}
		note(keepOpen);
	}
	function run(query: string) {
		close();
		submit(query.trim());
		input?.blur();
	}
	async function choose(row: Row, keyboard = false) {
		if (row.kind === 'more') {
			more = !more;
			active = -1;
			if (list) list.scrollTop = 0;
			return;
		}
		if (row.kind === 'scope') return openCollections();
		if (row.kind === 'recent') {
			run(row.insert);
			return;
		}
		if (row.kind === 'date') {
			picking = { ...at, prefix: row.insert };
			active = -1;
			if (keyboard) {
				await tick();
				root.querySelector<HTMLElement>('[data-calendar-day][data-today]')?.focus();
			}
			return;
		}
		if (row.kind === 'toggle') {
			const partial = at.token && at.token.toLowerCase() !== row.insert;
			const next = toggle(
				partial ? text.slice(0, at.start) + text.slice(at.end) : text,
				row.insert
			);
			await set({ text: next, caret: next.length });
			return;
		}
		const pending = row.kind === 'filter';
		const separator = browse && text && !/\s$/.test(text) ? ' ' : '';
		const next = replaceToken(text, at, separator + row.insert, pending);
		if (row.icon === 'phrase') next.caret--;
		await set(next, pending);
	}
	function picked(day: string) {
		if (picking) void set(replaceToken(text, picking, picking.prefix + day));
	}
	function key(e: KeyboardEvent) {
		if (e.isComposing || composing) return;
		if (e.key === 'Escape' && (open || picking)) {
			e.preventDefault();
			input?.focus();
			close();
			return;
		}
		if (picking || where) return;
		if (e.key === 'ArrowDown' && !rows.length) {
			e.preventDefault();
			note(true, true);
			return;
		}
		if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && rows.length) {
			e.preventDefault();
			active =
				e.key === 'ArrowDown'
					? (current + 1) % rows.length
					: current > 0
						? current - 1
						: rows.length - 1;
		} else if (e.key === 'Enter') {
			e.preventDefault();
			if (rows[current]) void choose(rows[current], true);
			else run(text);
		} else if (e.key === 'Tab' && !e.shiftKey) {
			const row = rows[current] ?? (at.token ? rows.find((r) => r.kind !== 'recent') : undefined);
			if (
				row &&
				row.kind !== 'recent' &&
				!(row.kind === 'toggle' && row.on && active < 0) &&
				!(plainName && row.kind === 'value' && active < 0)
			) {
				e.preventDefault();
				void choose(row, true);
			}
		} else if (e.key === 'Delete' && active >= 0 && rows[active]?.kind === 'recent') {
			e.preventDefault();
			forget(rows[active].label);
			active = -1;
		}
	}
	function outside(e: Event) {
		if (e.target instanceof Node && !root.contains(e.target)) close();
	}
</script>

<svelte:window onpointerdown={outside} onfocusin={outside} onblur={close} onpopstate={close} />
<div class="searchbox" bind:this={root} role="search">
	<Icon img={Search} size={17} />
	<div class="query-field">
		<input
			bind:this={input}
			value={text}
			placeholder="Search"
			aria-label="Search"
			role="combobox"
			aria-expanded={rows.length > 0 || !!picking || where}
			aria-controls={rows.length || picking || where ? id : undefined}
			aria-haspopup={picking || where ? 'dialog' : 'listbox'}
			aria-activedescendant={current >= 0 ? `${id}-${current}` : undefined}
			aria-autocomplete="list"
			autocomplete="off"
			autocapitalize="none"
			spellcheck="false"
			enterkeyhint="search"
			inputmode="search"
			oninput={(e) => {
				const value = e.currentTarget.value;
				// Native undo can restore a private draft even after clearing the field.
				change(
					value,
					false,
					e instanceof InputEvent &&
						(e.inputType === 'historyUndo' || e.inputType === 'historyRedo')
				);
				note(
					!value.trim() || !!tokenAt(value, e.currentTarget.selectionStart ?? value.length).token
				);
			}}
			oncompositionstart={() => (composing = true)}
			oncompositionend={() => {
				composing = false;
				note();
			}}
			onkeydown={key}
			onkeyup={(e) => {
				if (['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) note();
			}}
			onfocus={() => note(true, true)}
			onclick={() => note(true, true)}
			onscroll={follow}
			onblur={(e) => {
				if (
					!where &&
					!picking &&
					!(e.relatedTarget instanceof Node && root.contains(e.relatedTarget))
				)
					close();
			}}
		/>
		<div bind:this={mirror} class="query-mirror" aria-hidden="true">
			{#each parts as part, i (i)}<span class:operator={part.filter}>{part.text}</span>{/each}
		</div>
	</div>
	{#if text}<button
			class="tool"
			aria-label="Clear search"
			onmousedown={(e) => e.preventDefault()}
			onclick={() => set({ text: '', caret: 0 }, true)}
		>
			<Icon img={X} size={17} />
		</button>{:else}<kbd>/</kbd>{/if}
	{#if where}
		<div
			role="dialog"
			tabindex="-1"
			{id}
			aria-label="Search in"
			class="search-popover rounded-panel"
			onkeydown={(e) => {
				if (e.key === 'Escape') key(e);
			}}
		>
			<In q={text} {change} {include} {preference} close={finishCollections} />
		</div>
	{:else if picking}
		<div
			role="dialog"
			tabindex="-1"
			{id}
			aria-label="Pick a date"
			class="search-popover rounded-panel"
			onmousedown={(e) => e.preventDefault()}
			onkeydown={(e) => {
				if (e.key === 'Escape') key(e);
			}}
		>
			<DayCalendar onpick={picked} />
		</div>
	{:else if rows.length}
		<div
			role="listbox"
			tabindex="-1"
			bind:this={list}
			{id}
			aria-label="Search suggestions"
			class="search-popover grid grid-cols-2 content-start gap-x-1 rounded-panel"
			onmousedown={(e) => e.preventDefault()}
			onpointerleave={() => (active = -1)}
		>
			{#each rows as row, i (i)}
				{@const wide = row.kind !== 'filter' && row.kind !== 'toggle'}
				{#if i && rows[i - 1].kind !== row.kind && row.kind !== 'date' && (!more || i === 1)}<div
						class="separator col-span-2 mx-2 my-1.5 border-t"
						aria-hidden="true"
					></div>{/if}
				<div
					role="presentation"
					class="flex min-w-0 items-center rounded-ui"
					class:col-span-2={wide}
					class:chosen={current === i}
				>
					<button
						type="button"
						role="option"
						id="{id}-{i}"
						aria-selected={row.on ?? false}
						tabindex="-1"
						title={wide ? undefined : row.insert}
						class="flex min-h-9 min-w-0 flex-1 items-center gap-2.5 rounded-ui px-2.5 text-left text-sm"
						onpointermove={(e) => {
							if (e.pointerType === 'mouse') active = i;
						}}
						onclick={() => choose(row)}
					>
						{#if row.kind === 'recent'}<Icon img={History} size={17} class="shrink-0 muted" /><span
								class="min-w-0 truncate"
							>
								{#each queryParts(row.label) as part, j (j)}<span class:operator={part.filter}>
										{part.text}
									</span>{/each}
							</span>
						{:else}
							{#if row.icon || row.kind === 'date' || row.kind === 'scope'}<Icon
									img={row.icon ? icons[row.icon] : row.kind === 'scope' ? Layers : Calendar}
									size={17}
									class="shrink-0 muted"
								/>{/if}
							<span class="min-w-0 flex-1 truncate">{row.label}</span>
							{#if row.on}<Icon img={Check} size={16} class="shrink-0 text-accent-500" />{/if}
							{#if row.kind === 'scope'}<span class="shrink-0 text-sm muted">
									›
								</span>{:else if row.detail}<span class="shrink-0 text-xs muted">
									{row.detail}
								</span>{/if}
						{/if}
					</button>
					{#if row.kind === 'recent'}<button
							type="button"
							tabindex="-1"
							class="forget grid size-9 shrink-0 place-items-center muted"
							aria-label={`Forget ${row.label}`}
							onclick={() => {
								forget(row.label);
								active = -1;
							}}
						>
							<Icon img={X} size={14} />
						</button>{/if}
				</div>
			{/each}
		</div>
	{/if}
</div>
