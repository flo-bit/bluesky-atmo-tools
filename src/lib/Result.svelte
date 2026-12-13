<script lang="ts">
	import {
		Avatar,
		Button,
		Icon,
		Popover,
		PostContent,
		RichText,
		blueskyPostToPostData
	} from '@atmo-dev/kit';
	import { socialPostUrl, type PreferredSocialClient } from '@atmo-dev/kit/social';
	import { clientName } from './social-client';
	import {
		ScanSearch,
		Heart,
		Repeat2,
		MessageCircle,
		ArrowUpRight,
		Bookmark,
		Pencil,
		Reply
	} from '@sketchyicons/svelte';
	import type { SearchPost as Post } from './db';
	import { cover } from './moderation';
	import { labels } from './scope';
	import { providers, providerNames } from './bookmarks';
	let {
		post,
		refine,
		similar,
		signedIn,
		socialClient
	}: {
		post: Post;
		refine: (handle: string) => void;
		similar?: () => void;
		signedIn: boolean;
		socialClient: PreferredSocialClient;
	} = $props();
	const data = $derived(blueskyPostToPostData(post as Parameters<typeof blueskyPostToPostData>[0]));
	const date = $derived(new Date(data.createdAt ?? post.indexedAt));
	const href = $derived(socialPostUrl(post.uri, socialClient) ?? data.href);
	const app = $derived(clientName(socialClient));
	const warning = $derived(cover(post, signedIn));
	let revealed = $state.raw<Post>();
	const covered = $derived(warning && (warning.locked || revealed !== post));
	const icons = {
		likes: Heart,
		bookmarks: Bookmark,
		posts: Pencil,
		reposts: Repeat2,
		replies: Reply
	};
	const matches = $derived(post.matches ?? []);
	const interaction = $derived(
		!('interaction' in post)
			? ''
			: post.interaction === undefined
				? 'Interaction date unknown'
				: `Interacted ${new Date(post.interaction).toISOString().slice(0, 10)}`
	);
	const details = $derived([
		`Matched in ${matches.map((s) => labels[s]).join(', ')}`,
		...providers.flatMap((id) => {
			const time = post.bookmarkOrigins?.[id];
			return time === undefined
				? []
				: [
						`${providerNames[id]} · ${time ? new Date(time).toISOString().slice(0, 16).replace('T', ' ') + ' UTC' : 'Date unknown'}`
					];
		}),
		...(interaction ? [interaction] : [])
	]);
</script>

<article>
	{#if warning?.locked}
		<p class="col-span-2 muted">{warning.reason}</p>
	{:else}
		<button
			class="author"
			onclick={() => refine(data.author.handle)}
			title="Filter by this author"
			aria-label={'Filter by @' + data.author.handle}
		>
			<Avatar name={data.author.name} src={covered ? undefined : data.author.avatar} size={38} />
			<b>{data.author.name}</b> <span>@{data.author.handle}</span>
		</button>
		<a
			class="open"
			{href}
			target="_blank"
			rel="external noopener noreferrer"
			title={`Open on ${app}`}
			aria-label={`Open post by @${data.author.handle} on ${app}`}
		>
			{date.toLocaleDateString('en', { month: 'short', day: 'numeric', year: 'numeric' })}<Icon
				img={ArrowUpRight}
				size={17}
			/>
		</a>
		<div class="body">
			{#if covered && warning}
				<div class="flex flex-wrap gap-2 items-center text-sm muted">
					{warning.reason}<Button size="sm" variant="secondary" onclick={() => (revealed = post)}>
						Show post
					</Button>
				</div>
			{:else}
				<svelte:boundary>
					<!-- Kit's PostContent forwards the preference to quotes, but not inline text. -->
					{#if data.text}<RichText
							text={data.text}
							facets={data.facets}
							{socialClient}
							class="text-sm"
						/>{/if}
					{#if data.embeds?.length}
						<div class={data.text ? 'mt-2.5' : ''}>
							<PostContent post={{ ...data, text: '', href }} {socialClient} embedProviders={[]} />
						</div>
					{/if}
					{#snippet failed()}<p>Preview unavailable. Open this post on {app}.</p>{/snippet}
				</svelte:boundary>
			{/if}
			{#if interaction}<p class="muted text-xs mt-2">{interaction}</p>{/if}
			<div class="metrics">
				<span>
					<Icon img={MessageCircle} size={15} />{data.replyCount ?? 0}<span class="sr-only">
						replies
					</span>
				</span>
				<span>
					<Icon img={Repeat2} size={15} />{data.repostCount ?? 0}<span class="sr-only">
						reposts
					</span>
				</span>
				<span>
					<Icon img={Heart} size={15} />{data.likeCount ?? 0}<span class="sr-only"> likes</span>
				</span>
				{#if similar && !warning}<button
						class="-my-2 -mx-1.5 p-1.5 hover:text-[var(--blue)]"
						title="Find similar posts"
						aria-label="Find similar posts"
						onclick={similar}
					>
						<Icon img={ScanSearch} size={18} />
					</button>{/if}
				{#if matches.length}
					<Popover align="end" side="top" aria-label="Match details" class="text-sm p-3">
						{#snippet trigger({ props })}
							<button
								{...props}
								class="matches"
								aria-label={details.join('. ')}
								title={details.join('\n')}
							>
								<span>
									{#each matches as source (source)}<Icon img={icons[source]} size={15} />{/each}
								</span>
							</button>
						{/snippet}
						{#each details as line, i (line)}<p class:font-semibold={i === 0}>{line}</p>{/each}
					</Popover>
				{/if}
			</div>
		</div>
	{/if}
</article>

<style>
	.matches {
		margin: -10px 0 -10px auto;
		min-width: 42px;
		min-height: 42px;
		display: grid;
		align-items: center;
		justify-items: end;
	}
	.matches span {
		display: flex;
		gap: 0.36rem;
		padding: 0.32rem 0.48rem;
		border-radius: 999px;
		background: var(--soft);
	}
	.matches:hover span,
	.matches[aria-expanded='true'] span {
		background: var(--wash);
		color: var(--blue);
	}
</style>
