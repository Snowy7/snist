import type { ApiKeySummary, CreatedApiKey, MediaAsset, MeResponse, PlanSummary, PlanVersion } from "@snist/contracts";
import {
  ArrowSquareOutIcon,
  CaretDownIcon,
  CheckIcon,
  CircleIcon,
  CopyIcon,
  FilmStripIcon,
  ImageIcon,
  KeyIcon,
  SignOutIcon,
  TrashIcon,
  XIcon,
} from "@phosphor-icons/react";
import { useCallback, useEffect, useState } from "react";
import { api, ApiRequestError } from "./api";
import { authClient } from "./auth";

type Route = "home" | "dashboard" | "cli-auth";

export function App() {
  const [route, setRoute] = useState<Route>(() => routeFromPath(location.pathname));
  const [me, setMe] = useState<MeResponse | null>(null);
  const [authChecked, setAuthChecked] = useState(false);

  const checkAuth = useCallback(async () => {
    try {
      setMe(await api.me());
    } catch (error) {
      if (!(error instanceof ApiRequestError) || error.status !== 401) console.error(error);
      setMe(null);
    } finally {
      setAuthChecked(true);
    }
  }, []);

  useEffect(() => void checkAuth(), [checkAuth]);
  useEffect(() => {
    const onPopState = () => setRoute(routeFromPath(location.pathname));
    addEventListener("popstate", onPopState);
    return () => removeEventListener("popstate", onPopState);
  }, []);

  const navigate = (path: string) => {
    history.pushState({}, "", path);
    setRoute(routeFromPath(path));
    scrollTo({ top: 0, behavior: "smooth" });
  };

  return (
    <div className="site-shell">
      <Header me={me} navigate={navigate} />
      <main>
        {route === "home" && <Home />}
        {route === "dashboard" && (
          authChecked
            ? <Dashboard me={me} onSessionChanged={checkAuth} />
            : <Loading label="Checking your session…" />
        )}
        {route === "cli-auth" && (
          authChecked
            ? <CliAuthorization me={me} onSessionChanged={checkAuth} />
            : <Loading label="Preparing CLI authorization…" />
        )}
      </main>
      <Footer />
    </div>
  );
}

function Header({ me, navigate }: { me: MeResponse | null; navigate: (path: string) => void }) {
  return (
    <header className="topbar">
      <button className="brand" onClick={() => navigate("/")} aria-label="Snist home">
        <span className="brand-mark">S</span>
        <span>snist</span>
      </button>
      <nav aria-label="Primary navigation">
        <a href="/#quickstart">Docs</a>
        <button className="nav-action" onClick={() => navigate("/dashboard")}>
          {me ? "Dashboard" : "Sign in"}
        </button>
      </nav>
    </header>
  );
}

function Home() {
  const command = "pnpm dlx @snowy7/snist upload ./plan.html";
  const [copied, setCopied] = useState(false);

  const copyCommand = () => {
    void navigator.clipboard.writeText(command);
    setCopied(true);
    setTimeout(() => setCopied(false), 1400);
  };

  return (
    <section className="hero" id="quickstart">
      <p className="kicker">Publish / version / share</p>
      <h1>A quiet home<br />for every plan.</h1>
      <p className="hero-copy">
        Upload HTML, get a stable subdomain, and immutable versions you can share with confidence.
      </p>
      <div className="command-row">
        <span className="command-prompt">$</span>
        <code>{command}</code>
        <button onClick={copyCommand} aria-label="Copy upload command" title="Copy command">
          {copied ? <CheckIcon size={18} /> : <CopyIcon size={18} />}
        </button>
      </div>
      <a className="published-link" href="https://a39951c8f81b3342.snist.dev" target="_blank" rel="noreferrer">
        <CircleIcon size={8} weight="fill" />
        <span>Published</span>
        <code>https://a39951c8f81b3342.snist.dev</code>
      </a>
    </section>
  );
}

function Dashboard({ me, onSessionChanged }: { me: MeResponse | null; onSessionChanged: () => Promise<void> }) {
  if (!me) {
    return (
      <AuthPage
        title="Welcome to Snist."
        description="Sign in to manage your plans, versions, and API keys."
        onSignedIn={onSessionChanged}
      />
    );
  }
  return <DashboardContent me={me} onSessionChanged={onSessionChanged} />;
}

function AuthPage({
  title,
  description,
  onSignedIn,
}: {
  title: string;
  description: string;
  onSignedIn: () => Promise<void>;
}) {
  const [mode, setMode] = useState<"sign-in" | "sign-up">("sign-in");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const switchMode = (nextMode: "sign-in" | "sign-up") => {
    setMode(nextMode);
    setError(null);
  };

  return (
    <section className="auth-page">
      <div className="auth-intro">
        <p className="kicker">Private account / public plans</p>
        <h1>{title}</h1>
        <p>{description}</p>
      </div>
      <div className="auth-panel">
        <div className="auth-tabs" role="tablist" aria-label="Account access">
          <button className={mode === "sign-in" ? "active" : ""} onClick={() => switchMode("sign-in")}>Sign in</button>
          <button className={mode === "sign-up" ? "active" : ""} onClick={() => switchMode("sign-up")}>Create account</button>
        </div>
        <form onSubmit={(event) => {
          event.preventDefault();
          setBusy(true);
          setError(null);
          void submitAccountForm({ email: email.trim(), mode, name: name.trim(), password })
            .then(async (result) => {
              if (result) {
                setError(result);
                return;
              }
              await onSignedIn();
            })
            .catch((reason: unknown) => setError(messageFromError(reason)))
            .finally(() => setBusy(false));
        }}>
          {mode === "sign-up" && (
            <label>
              <span>Name</span>
              <input value={name} onChange={(event) => setName(event.target.value)} autoComplete="name" required />
            </label>
          )}
          <label>
            <span>Email</span>
            <input type="email" value={email} onChange={(event) => setEmail(event.target.value)} autoComplete="email" required />
          </label>
          <label>
            <span>Password</span>
            <input
              type="password"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              autoComplete={mode === "sign-up" ? "new-password" : "current-password"}
              minLength={10}
              required
            />
          </label>
          {mode === "sign-up" && <p className="field-hint">Use at least 10 characters.</p>}
          {error && <p className="form-error" role="alert">{error}</p>}
          <button className="primary-button" disabled={busy}>
            {busy ? "One moment…" : mode === "sign-in" ? "Sign in" : "Create account"}
          </button>
        </form>
      </div>
    </section>
  );
}

async function submitAccountForm(input: {
  email: string;
  mode: "sign-in" | "sign-up";
  name: string;
  password: string;
}): Promise<string | null> {
  if (input.mode === "sign-up") {
    const result = await authClient.signUp.email({
      email: input.email,
      name: input.name,
      password: input.password,
    });
    return result.error?.message ?? null;
  }

  const result = await authClient.signIn.email({ email: input.email, password: input.password });
  return result.error?.message ?? null;
}

function DashboardContent({ me, onSessionChanged }: { me: MeResponse; onSessionChanged: () => Promise<void> }) {
  const [tab, setTab] = useState<"plans" | "media" | "keys">("plans");
  const [plans, setPlans] = useState<PlanSummary[]>([]);
  const [media, setMedia] = useState<MediaAsset[]>([]);
  const [keys, setKeys] = useState<ApiKeySummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [newKey, setNewKey] = useState<CreatedApiKey | null>(null);
  const [keyName, setKeyName] = useState("");

  const refresh = useCallback(async () => {
    setError(null);
    try {
      const [nextPlans, nextMedia, nextKeys] = await Promise.all([api.plans(), api.media(), api.apiKeys()]);
      setPlans(nextPlans);
      setMedia(nextMedia);
      setKeys(nextKeys);
    } catch (reason) {
      setError(messageFromError(reason));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => void refresh(), [refresh]);

  const signOut = async () => {
    await authClient.signOut();
    await onSessionChanged();
  };

  return (
    <section className="dashboard-page">
      <div className="dashboard-heading">
        <div>
          <p className="kicker">Workspace / {me.account.name}</p>
          <h1>Your workspace</h1>
          <p>{me.account.email}</p>
        </div>
        <button className="quiet-button" onClick={() => void signOut()}><SignOutIcon size={16} /> Sign out</button>
      </div>

      <div className="dashboard-tabs" role="tablist" aria-label="Workspace sections">
        <button
          className={tab === "plans" ? "active" : ""}
          onClick={() => setTab("plans")}
          role="tab"
          aria-selected={tab === "plans"}
        >Plans <span>{plans.length}</span></button>
        <button
          className={tab === "media" ? "active" : ""}
          onClick={() => setTab("media")}
          role="tab"
          aria-selected={tab === "media"}
        >Media <span>{media.length}</span></button>
        <button
          className={tab === "keys" ? "active" : ""}
          onClick={() => setTab("keys")}
          role="tab"
          aria-selected={tab === "keys"}
        >API keys <span>{keys.length}</span></button>
      </div>

      {error && <div className="error-notice">{error}</div>}
      {tab === "plans" && (
        loading ? <Loading label="Loading your plans…" /> : (
          plans.length === 0
            ? <EmptyPlans />
            : <div className="plan-list">{plans.map((plan) => <PlanRow key={plan.id} plan={plan} />)}</div>
        )
      )}

      {tab === "media" && (
        <section className="media-section">
          <div className="section-heading">
            <div>
              <p className="kicker">PR evidence</p>
              <h2>Media</h2>
              <p>Images and recordings uploaded for pull requests.</p>
            </div>
            <code className="media-command">pnpm dlx @snowy7/snist media upload ./screenshot.png</code>
          </div>
          {loading ? <Loading label="Loading your media…" /> : (
            media.length === 0
              ? <EmptyMedia />
              : <div className="media-grid">{media.map((asset) => (
                <MediaCard
                  key={asset.id}
                  asset={asset}
                  onDeleted={() => setMedia((current) => current.filter((item) => item.id !== asset.id))}
                  onError={setError}
                />
              ))}</div>
          )}
        </section>
      )}

      {tab === "keys" && (
        <section className="keys-section">
          <div className="section-heading">
            <div>
              <p className="kicker">Credentials</p>
              <h2>API keys</h2>
              <p>Create separate keys for each machine or integration.</p>
            </div>
            <form className="key-form" onSubmit={(event) => {
              event.preventDefault();
              if (!keyName.trim()) return;
              void api.createApiKey(keyName.trim()).then((created) => {
                setNewKey(created);
                setKeyName("");
                void refresh();
              }).catch((reason: unknown) => setError(messageFromError(reason)));
            }}>
              <input aria-label="New API key name" value={keyName} onChange={(event) => setKeyName(event.target.value)} placeholder="Laptop, CI, agent…" />
              <button className="primary-button"><KeyIcon size={16} /> Create key</button>
            </form>
          </div>
          {newKey && <NewKeyNotice created={newKey} onClose={() => setNewKey(null)} />}
          <div className="key-list">
            {loading && <Loading label="Loading your API keys…" />}
            {!loading && keys.length === 0 && <p className="empty-row">No API keys yet.</p>}
            {!loading && keys.map((key) => (
              <div className="key-row" key={key.id}>
                <div>
                  <strong>{key.name}</strong>
                  <code>snist_sk_{key.prefix}_••••••••</code>
                </div>
                <span>{key.lastUsedAt ? `Used ${formatDate(key.lastUsedAt)}` : `Created ${formatDate(key.createdAt)}`}</span>
                <button className="danger-button" onClick={() => {
                  if (confirm(`Revoke “${key.name}”? This cannot be undone.`)) {
                    void api.revokeApiKey(key.id).then(refresh).catch((reason: unknown) => setError(messageFromError(reason)));
                  }
                }}><TrashIcon size={15} /> Revoke</button>
              </div>
            ))}
          </div>
        </section>
      )}
    </section>
  );
}

function PlanRow({ plan }: { plan: PlanSummary }) {
  const [versions, setVersions] = useState<PlanVersion[] | null>(null);
  const [open, setOpen] = useState(false);

  const toggle = () => {
    setOpen((value) => !value);
    if (!versions) void api.versions(plan.id).then(setVersions);
  };

  return (
    <article className="plan-row">
      <div className="plan-main">
        <button className="plan-title" onClick={toggle} aria-expanded={open}>
          <CaretDownIcon className={open ? "rotated" : ""} size={17} />
          <span>
            <strong>{plan.description ?? "Untitled plan"}</strong>
            <code>{plan.id}.snist.dev</code>
          </span>
        </button>
        <div className="plan-meta"><span>v{plan.latestVersion}</span><span>{formatDate(plan.updatedAt)}</span></div>
        <a className="open-link" href={plan.publicUrl} target="_blank" rel="noreferrer">Open <ArrowSquareOutIcon size={15} /></a>
      </div>
      {open && (
        <div className="version-list">
          {!versions ? <p>Loading versions…</p> : versions.map((version) => (
            <a key={version.version} href={version.publicUrl} target="_blank" rel="noreferrer">
              <span><strong>Version {version.version}</strong><small>{version.git?.subject ?? version.git?.commit?.slice(0, 8) ?? "Published plan"}</small></span>
              <span>{formatBytes(version.byteSize)} · {formatDate(version.createdAt)}</span>
            </a>
          ))}
        </div>
      )}
    </article>
  );
}

function MediaCard({
  asset,
  onDeleted,
  onError,
}: {
  asset: MediaAsset;
  onDeleted: () => void;
  onError: (message: string) => void;
}) {
  const [copied, setCopied] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const previewUrl = asset.kind === "video" ? asset.posterUrl ?? asset.rawUrl : asset.rawUrl;
  const KindIcon = asset.kind === "video" ? FilmStripIcon : ImageIcon;

  const copyMarkdown = () => {
    void navigator.clipboard.writeText(mediaMarkdown(asset)).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1400);
    }).catch((reason: unknown) => onError(messageFromError(reason)));
  };

  const deleteAsset = () => {
    if (!confirm(`Delete “${asset.fileName}”? Existing PR embeds will stop working. This cannot be undone.`)) return;
    setDeleting(true);
    void api.deleteMedia(asset.id)
      .then(onDeleted)
      .catch((reason: unknown) => {
        onError(messageFromError(reason));
        setDeleting(false);
      });
  };

  return (
    <article className="media-card">
      <a
        className="media-preview"
        href={asset.publicUrl}
        target="_blank"
        rel="noreferrer"
        aria-label={`Open ${asset.fileName}`}
      >
        <img src={previewUrl} alt="" loading="lazy" />
        <span><KindIcon size={14} /> {asset.kind}</span>
      </a>
      <div className="media-details">
        <div>
          <strong title={asset.fileName}>{asset.fileName}</strong>
          <span>{formatBytes(asset.byteSize)} · {formatDate(asset.createdAt)}</span>
        </div>
        <div className="media-actions">
          <button className="quiet-button" onClick={copyMarkdown}>
            {copied ? <CheckIcon size={14} /> : <CopyIcon size={14} />}
            {copied ? "Copied" : "Copy Markdown"}
          </button>
          <a className="open-link" href={asset.publicUrl} target="_blank" rel="noreferrer">
            Open <ArrowSquareOutIcon size={14} />
          </a>
          <button className="danger-button" onClick={deleteAsset} disabled={deleting}>
            <TrashIcon size={14} /> {deleting ? "Deleting…" : "Delete"}
          </button>
        </div>
      </div>
    </article>
  );
}

function NewKeyNotice({ created, onClose }: { created: CreatedApiKey; onClose: () => void }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="key-notice">
      <div><strong>Copy this key now.</strong><span>It will not be shown again.</span></div>
      <code>{created.key}</code>
      <button onClick={() => {
        void navigator.clipboard.writeText(created.key);
        setCopied(true);
      }}>{copied ? <CheckIcon size={16} /> : <CopyIcon size={16} />} {copied ? "Copied" : "Copy"}</button>
      <button className="dismiss-button" aria-label="Dismiss" onClick={onClose}><XIcon size={16} /></button>
    </div>
  );
}

function EmptyPlans() {
  return (
    <div className="empty-state">
      <div><p className="kicker">No plans yet</p><h2>Your first publish is one command away.</h2></div>
      <code>pnpm dlx @snowy7/snist upload ./plan.html</code>
    </div>
  );
}

function EmptyMedia() {
  return (
    <div className="empty-state">
      <div><p className="kicker">No media yet</p><h2>Upload visual evidence for your next PR.</h2></div>
      <code>pnpm dlx @snowy7/snist media upload ./screenshot.png --alt "What changed"</code>
    </div>
  );
}

function CliAuthorization({ me, onSessionChanged }: { me: MeResponse | null; onSessionChanged: () => Promise<void> }) {
  const userCode = new URLSearchParams(location.search).get("user_code")?.toUpperCase() ?? "";
  const [approved, setApproved] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!me) {
    return (
      <AuthPage
        title="Connect the CLI."
        description="Sign in first, then approve the code shown in your terminal."
        onSignedIn={onSessionChanged}
      />
    );
  }

  return (
    <section className="device-page">
      <div className="device-panel">
        <p className="kicker">CLI authorization</p>
        {approved ? (
          <><CheckIcon className="success-icon" size={34} /><h1>CLI connected.</h1><p>You can close this tab and return to your terminal.</p></>
        ) : (
          <>
            <h1>Connect this terminal?</h1>
            <p>Only approve if this code matches the one in your terminal.</p>
            <code className="device-code">{userCode || "Missing code"}</code>
            {error && <p className="form-error">{error}</p>}
            <button className="primary-button" disabled={!userCode} onClick={() => {
              void api.approveDevice(userCode).then(() => setApproved(true)).catch((reason: unknown) => setError(messageFromError(reason)));
            }}>Approve CLI</button>
          </>
        )}
      </div>
    </section>
  );
}

function Loading({ label }: { label: string }) {
  return <div className="loading"><CircleIcon size={12} weight="fill" /><span>{label}</span></div>;
}

function Footer() {
  return (
    <footer>
      <span>snist</span>
      <p>Plans deserve better than file attachments.</p>
      <nav aria-label="Footer navigation">
        <a href="/healthz">Status</a>
        <a href="https://github.com/snowy7/snist" target="_blank" rel="noreferrer">GitHub</a>
      </nav>
    </footer>
  );
}

function routeFromPath(path: string): Route {
  if (path.startsWith("/cli/auth")) return "cli-auth";
  if (path.startsWith("/dashboard")) return "dashboard";
  return "home";
}

function messageFromError(error: unknown): string {
  return error instanceof Error ? error.message : "Something went wrong.";
}

function formatDate(value: string): string {
  return new Intl.DateTimeFormat(undefined, { dateStyle: "medium" }).format(new Date(value));
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  return `${(bytes / 1024).toFixed(bytes < 10_240 ? 1 : 0)} KB`;
}

function mediaMarkdown(asset: MediaAsset): string {
  const label = asset.fileName
    .replace(/\.[^.]+$/u, "")
    .replaceAll("\\", "\\\\")
    .replaceAll("[", "\\[")
    .replaceAll("]", "\\]") || "PR evidence";
  if (asset.kind === "image") return `![${label}](${asset.rawUrl})`;
  return `[![Watch ${label}](${asset.posterUrl ?? asset.rawUrl})](${asset.publicUrl})`;
}
