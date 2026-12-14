# bluesky.atmo.tools

Search your own Bluesky history: posts you liked, bookmarked, wrote or reposted, and replies to your posts.

Everything runs in your browser. After you sign in, the app downloads your history into a local database and searches it there, with filters like `from:`, `has:image` or `in:bookmarks`. Nothing is uploaded to a server.

Live at [bluesky.atmo.tools](https://bluesky.atmo.tools).

```sh
pnpm install
pnpm dev --port 5189   # open http://127.0.0.1:5189/
```

More: [search syntax](docs/search.md), [development](docs/development.md), [internals](docs/internals.md).
