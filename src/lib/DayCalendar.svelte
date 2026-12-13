<script lang="ts">
	import { Calendar } from 'bits-ui';
	import { Icon } from '@atmo-dev/kit';
	import { ChevronLeft, ChevronRight, ChevronsLeft, ChevronsRight } from '@sketchyicons/svelte';

	// A month to pick a past day from, styled as the kit's date picker. It never takes
	// focus by pointer, so it can sit in a list that belongs to a text field.
	let { onpick }: { onpick: (day: string) => void } = $props();

	type Day = { year: number; month: number; day: number };
	const now = new Date();
	const today = { year: now.getFullYear(), month: now.getMonth() + 1, day: now.getDate() };
	const number = (day: Day) => day.year * 10000 + day.month * 100 + day.day;
	const pad = (value: number) => String(value).padStart(2, '0');

	let shown = $state<NonNullable<Calendar.RootProps['placeholder']>>();
	const nav =
		'inline-flex size-8 cursor-pointer items-center justify-center rounded-lg text-base-500 hover:bg-base-200 disabled:pointer-events-none disabled:opacity-40 dark:text-base-400 dark:hover:bg-base-700';
</script>

<Calendar.Root
	type="single"
	bind:placeholder={shown}
	fixedWeeks
	weekdayFormat="short"
	calendarLabel="Date"
	isDateDisabled={(day) => number(day) > number(today)}
	onValueChange={(day) => {
		if (day) onpick(`${day.year}-${pad(day.month)}-${pad(day.day)}`);
	}}
	class="mx-auto w-full max-w-80 p-1.5"
>
	{#snippet children({ months, weekdays })}
		<Calendar.Header class="flex items-center gap-1">
			<button
				type="button"
				tabindex="-1"
				aria-label="Previous year"
				class={nav}
				onclick={() => (shown = shown?.subtract({ years: 1 }))}
			>
				<Icon img={ChevronsLeft} size={18} />
			</button>
			<Calendar.PrevButton tabindex={-1} class={nav}>
				<Icon img={ChevronLeft} size={18} />
			</Calendar.PrevButton>
			<Calendar.Heading class="min-w-0 flex-1 truncate text-center text-sm font-medium" />
			<Calendar.NextButton tabindex={-1} class={nav}>
				<Icon img={ChevronRight} size={18} />
			</Calendar.NextButton>
			<button
				type="button"
				tabindex="-1"
				aria-label="Next year"
				class={nav}
				disabled={!shown || shown.year >= today.year}
				onclick={() => (shown = shown?.add({ years: 1 }))}
			>
				<Icon img={ChevronsRight} size={18} />
			</button>
		</Calendar.Header>
		{#each months as month (month.value.month)}
			<Calendar.Grid class="mt-2 w-full">
				<Calendar.GridHead>
					<Calendar.GridRow class="flex w-full">
						{#each weekdays as weekday, index (index)}
							<Calendar.HeadCell class="flex-1 text-center text-xs font-medium muted">
								{weekday}
							</Calendar.HeadCell>
						{/each}
					</Calendar.GridRow>
				</Calendar.GridHead>
				<Calendar.GridBody>
					{#each month.weeks as week, index (index)}
						<Calendar.GridRow class="flex w-full">
							{#each week as day (day.toString())}
								<Calendar.Cell date={day} month={month.value} class="flex-1 p-0.5">
									<Calendar.Day tabindex={-1} class="block w-full cursor-pointer">
										{#snippet children({ disabled, day: text })}
											<span
												class="relative mx-auto flex size-9 items-center justify-center rounded-lg text-sm {disabled ||
												day.month !== month.value.month
													? 'text-base-300 dark:text-base-600'
													: 'text-base-700 hover:bg-base-200 dark:text-base-300 dark:hover:bg-base-700'} {disabled
													? 'pointer-events-none'
													: ''}"
											>
												{text}
												{#if number(day) === number(today)}
													<span
														class="absolute bottom-1 left-1/2 size-1 -translate-x-1/2 rounded-full bg-accent-500"
													></span>
												{/if}
											</span>
										{/snippet}
									</Calendar.Day>
								</Calendar.Cell>
							{/each}
						</Calendar.GridRow>
					{/each}
				</Calendar.GridBody>
			</Calendar.Grid>
		{/each}
	{/snippet}
</Calendar.Root>
