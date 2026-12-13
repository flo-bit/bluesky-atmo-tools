<script lang="ts">
	import { Button, Input, Label, Select } from '@atmo-dev/kit';
	import {
		parsePreferredSocialClient,
		socialClients,
		type PreferredSocialClient
	} from '@atmo-dev/kit/social';
	import { atmo, saveClient } from './social-client';

	let { client = $bindable() }: { client: PreferredSocialClient } = $props();
	let choice: string = $derived(
		client.client === 'custom' && client.customUrl === atmo ? 'atmo' : client.client
	);
	let url = $derived(
		client.client === 'custom' && client.customUrl !== atmo ? client.customUrl : ''
	);
	let error = $state('');

	function choose(id: string) {
		const next = parsePreferredSocialClient(
			id === 'atmo' ? { client: 'custom', customUrl: atmo } : { client: id, customUrl: url }
		);
		if (!next) {
			error = 'Enter a web address without a query or fragment.';
			return;
		}
		client = next;
		error = saveClient(next) ? '' : 'This choice only applies until you reload.';
	}
</script>

<div class="grid w-full max-w-sm gap-2">
	<Label for="social-client">Preferred social app</Label>
	<Select
		id="social-client"
		bind:value={choice}
		onchange={(e) => {
			const id = e.currentTarget.value;
			error = '';
			if (id !== 'custom') choose(id);
		}}
	>
		{#each socialClients as app (app.id)}
			<option value={app.id}>{app.label}</option>
		{/each}
		<option value="atmo">atmo.social</option>
		<option value="custom">Custom</option>
	</Select>
	{#if choice === 'custom'}
		<form
			class="flex gap-2"
			onsubmit={(e) => {
				e.preventDefault();
				choose('custom');
			}}
		>
			<Input
				aria-label="Client URL"
				type="url"
				placeholder="https://your-client.example"
				required
				maxlength={2048}
				bind:value={url}
			/>
			<Button type="submit" size="sm">Save</Button>
		</form>
	{/if}
	{#if error}<p role="alert" class="text-sm">{error}</p>{/if}
</div>
