<script lang="ts">
	import { collections, labels, scope, sourceChoices } from './scope';
	import { parse, tokens } from './query';
	import { providers, providerNames } from './bookmarks';
	import type { Source } from './db';
	let {
		q,
		change,
		include,
		preference,
		close
	}: {
		q: string;
		change: (q: string, commit: boolean) => void;
		include: boolean;
		preference: (v: boolean) => void;
		close: () => void;
	} = $props();
	const selection = $derived(scope(parse(q).filters));
	function update(values: Source[], services: string[] = []) {
		const rest = Array.from(tokens(q), (m) => m[0]).filter(
			(t) => !['in', 'provider'].includes(parse(t).filters[0]?.field)
		);
		change(
			[...values.map((s) => 'in:' + s), ...services.map((s) => 'provider:' + s), ...rest].join(' '),
			true
		);
	}
	const choices = $derived(sourceChoices(selection.explicit, selection.providers));
	function toggle(s: Source) {
		const next = choices.toggle(s);
		update(next.sources, next.providers);
	}
</script>

<div class="picker">
	<div class="line">
		<button onclick={() => update([])}>All {include ? 'collections' : 'public'}</button>
		<button onclick={close}>Done</button>
	</div>
	{#each collections as s (s)}
		<div class="line">
			<label>
				<input
					type="checkbox"
					checked={choices.checked.includes(s)}
					onchange={() => toggle(s)}
				/>{labels[s]}
			</label>
			{#if s === 'bookmarks'}<small>Private</small>{/if}
		</div>
	{/each}
	{#if selection.private || (include && !selection.explicit.length)}
		<details open={!!selection.providers.length}>
			<summary>Bookmarked on…</summary>
			{#each providers as p (p)}<label>
					<input
						type="checkbox"
						checked={selection.providers.includes(p)}
						onchange={() =>
							update(
								selection.explicit,
								selection.providers.includes(p)
									? selection.providers.filter((v) => v !== p)
									: [...selection.providers, p]
							)}
					/>{providerNames[p]}
				</label>{/each}
		</details>
	{/if}
	<label class="preference">
		<input
			type="checkbox"
			checked={include}
			onchange={(e) => preference(e.currentTarget.checked)}
		/>Include bookmarks by default
	</label>
</div>

<style>
	.picker {
		font-size: 0.9rem;
		padding: 0 0.65rem;
	}
	.line,
	label {
		display: flex;
		align-items: center;
		gap: 0.55rem;
		justify-content: space-between;
	}
	label {
		flex: 1;
		cursor: pointer;
		min-height: 42px;
		justify-content: start;
	}
	input {
		accent-color: var(--blue);
		width: 1rem;
		height: 1rem;
		flex: none;
	}
	button {
		color: var(--blue);
		min-height: 40px;
		font-weight: 600;
	}
	small {
		font-size: 0.82rem;
		color: var(--muted);
	}
	details,
	.preference {
		border-top: 1px solid var(--line);
		padding: 0.4rem 0;
	}
	summary {
		cursor: pointer;
		padding: 0.4rem 0;
	}
</style>
