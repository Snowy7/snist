# Snist

Publish versioned static HTML plans from a CLI and share them at stable subdomains.

```sh
pnpm dlx @snowy7/snist upload ./plan.html
```

The service is a Cloudflare Worker backed by D1 and R2. Uploaded plans are public; publishing and management require an API key.

Snist also publishes immutable images and videos for pull request descriptions:

```sh
pnpm dlx @snowy7/snist media upload ./screenshot.png
pnpm dlx @snowy7/snist media upload ./demo.mp4
```

The CLI prints paste-ready Markdown. Images render inline. Because GitHub does
not render externally hosted video URLs inline, video Markdown displays an
immutable poster card linked to a Snist-hosted player.

## Workspace

- `apps/service` — Worker API, plan serving, and React dashboard
- `packages/cli` — the `snist` command-line client

## Production

- Dashboard and API: <https://snist.dev>
- Stable plan URL: `https://<plan-id>.snist.dev`
- Immutable version URL: `https://<plan-id>.snist.dev/v/<version>`

The Cloudflare Worker stores metadata in D1 and the exact uploaded HTML bytes in
R2. Stable URLs are always revalidated; numbered versions are immutable and can
be cached for a year. Plans are public, while uploads and management require an
API key.

Published plans may run inline or HTTPS-hosted JavaScript on their isolated
per-plan subdomain. Only publish HTML and scripts you trust.

## CLI

Run the published CLI without installing it globally:

```sh
pnpm dlx @snowy7/snist auth login
pnpm dlx @snowy7/snist upload ./plan.html
```

For non-interactive environments, create an API key in the dashboard and use:

```sh
pnpm dlx @snowy7/snist auth set snist_sk_...
```

`auth login` uses a short-lived device code. The browser creates an HTTP-only
session, while the CLI receives its own revocable key. Local credentials are
stored in `~/.config/snist/config.json` with mode `0600`.

Publishing an existing plan creates a new version:

```sh
pnpm dlx @snowy7/snist upload ./plan.html --plan <plan-id>
```

The CLI also records available Git branch, commit, subject, remote, and dirty
state metadata with each version.

### PR media

Upload PNG, JPEG, GIF, WebP, MP4, MOV, or WebM media and print a Markdown
snippet ready for a pull request:

```sh
pnpm dlx @snowy7/snist media upload ./checkout.png --alt "Checkout confirmation"
```

Media URLs are public and immutable. Video delivery supports byte ranges; the
generated snippet uses a poster card linked to a minimal video player.

To install the `snist` binary globally instead:

```sh
pnpm add --global @snowy7/snist
snist upload ./plan.html
```

## Publishing the CLI

From `packages/cli`, publish a new version with:

```sh
pnpm build
pnpm publish --dry-run
pnpm publish --access public
```

## Development checks

```sh
pnpm typecheck
pnpm lint
pnpm test
pnpm build
```

Do not commit `.dev.vars` or other credentials. Production secrets are managed with Wrangler.
