# @snowy7/snist

Publish versioned HTML plans to [snist.dev](https://snist.dev).

```sh
pnpm dlx @snowy7/snist auth login
pnpm dlx @snowy7/snist upload ./plan.html
```

Every plan receives a stable public URL at `https://<plan-id>.snist.dev`.
Publishing again advances that URL while preserving every numbered version.

## Pull request media

Upload an image or video and get paste-ready Markdown:

```sh
pnpm dlx @snowy7/snist media upload ./screenshot.png
pnpm dlx @snowy7/snist media upload ./demo.mp4 --alt "Checkout flow"
```

Images render inline in GitHub pull requests. Videos receive an inline poster
card linked to a hosted player because GitHub does not embed external video
URLs. Uploaded media URLs are public and immutable.

## Authentication

Authorize interactively with a short-lived device code:

```sh
pnpm dlx @snowy7/snist auth login
```

Or store an API key created in the dashboard:

```sh
pnpm dlx @snowy7/snist auth set snist_sk_...
```

Check or remove the local credential with `auth status` and `auth logout`.
Credentials are stored in `~/.config/snist/config.json` with mode `0600`.

## Publishing

Create a plan, or update the plan already mapped to this file:

```sh
pnpm dlx @snowy7/snist upload ./plan.html
```

Publish a new version of a specific plan:

```sh
pnpm dlx @snowy7/snist upload ./plan.html --plan <plan-id>
```

Useful options:

```text
--description <text>  Label shown in the dashboard
--new                 Create a new plan instead of using the local mapping
--plan <plan-id>      Publish a new version of a specific plan
--json                Print machine-readable output
```

List plans owned by the authenticated account:

```sh
pnpm dlx @snowy7/snist list
```

Requires Node.js 20 or newer.
